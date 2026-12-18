import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { FulfilOutcome } from '../../src/modules/providers/adapters/provider-adapter.interface';

const delivered = (ref = 'ext-1'): FulfilOutcome => ({
  status: 'DELIVERED', providerRef: ref, results: [{ resultType: 'code', value: 'ABC-123' }], raw: {},
});

/**
 * وضع التجربة يُظهر منتجات حجبها رصيد المورّد (رصيد الهاتف للدول). الحماية تنتقل إلى لحظة الشراء:
 * لا يُرسل طلب شراء تتجاوز أقصى تكلفته رصيد المورّد، فيذهب البند إلى المورّد التالي أو للمعالجة اليدوية.
 */
describe('ProviderEngine — trial mode balance guard', () => {
  let prisma: any;
  let registry: any;
  let engine: ProviderEngine;
  let reloadly: any;
  let backup: any;
  let trial: { enabled: jest.Mock };
  const recent = new Date();

  const build = (withTrial = true) => {
    const metrics = {
      providerCalls: { inc: jest.fn() },
      providerDuration: { startTimer: jest.fn(() => jest.fn()) },
      providerFailovers: { inc: jest.fn() },
      fulfilmentAttempts: { inc: jest.fn() },
    };
    const tracing = {
      withSpan: (_n: string, _a: unknown, fn: (span: any) => Promise<unknown>) =>
        fn({ setAttribute: jest.fn(), recordException: jest.fn(), setStatus: jest.fn() }),
      traceId: () => undefined,
    };
    const crypto = { sha256: (v: string) => `h(${v})`, encrypt: (v: string) => `enc(${v})`, decrypt: (v: string) => v };
    engine = new ProviderEngine(prisma, registry, crypto as any, metrics as any, tracing as any, undefined, withTrial ? (trial as any) : undefined);
  };

  beforeEach(() => {
    reloadly = { code: 'reloadly', fulfil: jest.fn().mockResolvedValue(delivered()), getBalance: jest.fn() };
    backup = { code: 'gamesdrop', fulfil: jest.fn().mockResolvedValue(delivered('gd-1')), getBalance: jest.fn().mockResolvedValue({ balance: 500, currency: 'USD' }) };
    prisma = {
      orderItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice: '10.0000', order: { fxRate: '1' },
        }),
        update: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn().mockResolvedValue({ orderId: 'o-1' }),
        findFirst: jest.fn().mockResolvedValue({ orderId: 'o-1', status: 'FAILED' }),
        count: jest.fn().mockResolvedValue(1),
      },
      providerCall: { create: jest.fn().mockResolvedValue({}), findFirst: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0) },
      provider: { update: jest.fn().mockResolvedValue({}) },
      productProvider: { findMany: jest.fn(), findFirst: jest.fn() },
      orderResult: { createMany: jest.fn().mockResolvedValue({}) },
      order: { findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'PROCESSING' }) },
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn((fn: (client: unknown) => unknown) => fn(prisma)),
    };
    registry = {
      candidatesFor: jest.fn().mockResolvedValue([
        { providerId: 'rl', providerSku: '173:100', providerCost: '8', priority: 0, provider: { balance: '3', lastHealthCheckAt: recent } },
      ]),
      credentialsFor: jest.fn((id: string) =>
        Promise.resolve(id === 'rl' ? { adapter: reloadly, creds: {}, code: 'reloadly' } : { adapter: backup, creds: {}, code: 'gamesdrop' })),
    };
    trial = { enabled: jest.fn().mockResolvedValue(true) };
    build();
  });

  const lastError = () => prisma.orderItem.updateMany.mock.calls.at(-1)[0].data.lastError as string;

  it('never sends a purchase whose cost is above the supplier balance read now: the item fails for manual handling', async () => {
    reloadly.getBalance.mockResolvedValue({ balance: 5, currency: 'USD' });

    const result = await engine.fulfilItem('item-1');

    expect(reloadly.fulfil).not.toHaveBeenCalled();
    expect(prisma.providerCall.create).not.toHaveBeenCalled();
    expect(result.status).toBe('FAILED');
    expect(lastError()).toContain('balance_guard');
  });

  it('buys normally when the balance covers the cost', async () => {
    reloadly.getBalance.mockResolvedValue({ balance: 50, currency: 'USD' });

    const result = await engine.fulfilItem('item-1');

    expect(reloadly.fulfil).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('DELIVERED');
  });

  it('counts the whole line (quantity × cost) against the balance', async () => {
    prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
      id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 3, attemptCount: 1, inputs: [], unitPrice: '10.0000', order: { fxRate: '1' },
    });
    reloadly.getBalance.mockResolvedValue({ balance: 20, currency: 'USD' }); // 3 × 8 = 24 > 20

    await engine.fulfilItem('item-1');

    expect(reloadly.fulfil).not.toHaveBeenCalled();
  });

  it('an unreadable balance falls back to the stored one, and refuses when that is short too', async () => {
    reloadly.getBalance.mockRejectedValue(new Error('timeout'));

    await engine.fulfilItem('item-1'); // stored 3 < 8

    expect(reloadly.fulfil).not.toHaveBeenCalled();
    expect(lastError()).toContain('stored balance 3');
  });

  it('an unknown balance (no live read, no recent health check) buys nothing', async () => {
    reloadly.getBalance.mockRejectedValue(new Error('down'));
    registry.candidatesFor.mockResolvedValue([
      { providerId: 'rl', providerSku: '173:100', providerCost: '8', priority: 0, provider: { balance: '900', lastHealthCheckAt: null } },
    ]);

    await engine.fulfilItem('item-1');

    expect(reloadly.fulfil).not.toHaveBeenCalled();
    expect(lastError()).toContain('balance unknown');
  });

  it('a balance in another currency is not compared to a dollar cost: nothing is bought', async () => {
    reloadly.getBalance.mockResolvedValue({ balance: 900, currency: 'EUR' });

    await engine.fulfilItem('item-1');

    expect(reloadly.fulfil).not.toHaveBeenCalled();
  });

  it('moves on to the next supplier when the first one is short', async () => {
    reloadly.getBalance.mockResolvedValue({ balance: 1, currency: 'USD' });
    registry.candidatesFor.mockResolvedValue([
      { providerId: 'rl', providerSku: '173:100', providerCost: '8', priority: 0, provider: { balance: '1', lastHealthCheckAt: recent } },
      { providerId: 'gd', providerSku: '555', providerCost: '8.5', priority: 1, provider: { balance: '500', lastHealthCheckAt: recent } },
    ]);

    const result = await engine.fulfilItem('item-1');

    expect(reloadly.fulfil).not.toHaveBeenCalled();
    expect(backup.fulfil).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 'DELIVERED', providerId: 'gd' });
  });

  it('with trial mode off nothing changes: no balance read before buying', async () => {
    trial.enabled.mockResolvedValue(false);

    await engine.fulfilItem('item-1');

    expect(reloadly.getBalance).not.toHaveBeenCalled();
    expect(reloadly.fulfil).toHaveBeenCalledTimes(1);
  });

  it('without the trial service (older wiring) the engine behaves as before', async () => {
    build(false);

    await engine.fulfilItem('item-1');

    expect(reloadly.getBalance).not.toHaveBeenCalled();
    expect(reloadly.fulfil).toHaveBeenCalledTimes(1);
  });
});
