import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { FulfilOutcome } from '../../src/modules/providers/adapters/provider-adapter.interface';
import { supplierOrderMocks } from './support/supplier-order-mocks';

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
    supplierOrderMocks(prisma);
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
        { providerId: 'rl', providerSku: '173:100', providerCost: '8', priority: 0, provider: { balance: '3', lastHealthCheckAt: recent, extraConfig: { currency: 'USD' } } },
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

  it('keeps half the balance free: a cost above 50% of it is refused even if the balance alone would cover it', async () => {
    reloadly.getBalance.mockResolvedValue({ balance: 12, currency: 'USD' }); // 8 > 6

    await engine.fulfilItem('item-1');

    expect(reloadly.fulfil).not.toHaveBeenCalled();
    expect(lastError()).toContain('50% of the balance 12');
  });

  it('two items bought at the same moment can never spend more than the balance between them', async () => {
    const itemOf = (id: string) => ({
      id, orderId: `o-${id}`, productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice: '10.0000', order: { fxRate: '1' },
    });
    prisma.orderItem.findUniqueOrThrow.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve(itemOf(where.id)));
    // الرصيد 10 يُقرأ نفسه للبندين (لم يُخصم الأول بعد عند قراءة الثاني)
    reloadly.getBalance.mockResolvedValue({ balance: 10, currency: 'USD' });

    // كل بند بتكلفة 5 = نصف الرصيد: يُشتريان معًا ومجموعهما 10 لا يتجاوز الرصيد
    registry.candidatesFor.mockResolvedValue([
      { providerId: 'rl', providerSku: '173:100', providerCost: '5', priority: 0, provider: { balance: '10', lastHealthCheckAt: recent } },
    ]);
    await Promise.all([engine.fulfilItem('item-a'), engine.fulfilItem('item-b')]);
    expect(reloadly.fulfil).toHaveBeenCalledTimes(2);
    const spent = reloadly.fulfil.mock.calls.length * 5;
    expect(spent).toBeLessThanOrEqual(10);

    // تكلفة 6 لكل بند: كل واحد وحده يغطيه الرصيد (6 ≤ 10) لكن معًا 12 > 10، فلا يُشترى أيٌّ منهما
    reloadly.fulfil.mockClear();
    registry.candidatesFor.mockResolvedValue([
      { providerId: 'rl', providerSku: '173:100', providerCost: '6', priority: 0, provider: { balance: '10', lastHealthCheckAt: recent } },
    ]);
    const results = await Promise.all([engine.fulfilItem('item-c'), engine.fulfilItem('item-d')]);
    expect(reloadly.fulfil).not.toHaveBeenCalled();
    expect(results.map((r) => r.status)).toEqual(['FAILED', 'FAILED']);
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

    await engine.fulfilItem('item-1'); // 8 > 50% of the stored 3

    expect(reloadly.fulfil).not.toHaveBeenCalled();
    expect(lastError()).toContain('stored balance 3');
  });

  it('the stored balance counts only when recent (30 minutes) and recorded in dollars', async () => {
    reloadly.getBalance.mockRejectedValue(new Error('timeout'));
    const old = new Date(Date.now() - 31 * 60_000);
    registry.candidatesFor.mockResolvedValue([
      { providerId: 'rl', providerSku: '173:100', providerCost: '8', priority: 0, provider: { balance: '900', lastHealthCheckAt: old, extraConfig: { currency: 'USD' } } },
    ]);
    await engine.fulfilItem('item-1');
    expect(reloadly.fulfil).not.toHaveBeenCalled();
    expect(lastError()).toContain('balance unknown');

    registry.candidatesFor.mockResolvedValue([
      { providerId: 'rl', providerSku: '173:100', providerCost: '8', priority: 0, provider: { balance: '900', lastHealthCheckAt: recent, extraConfig: null } },
    ]);
    await engine.fulfilItem('item-1');
    expect(reloadly.fulfil).not.toHaveBeenCalled();
    expect(lastError()).toContain('currency unknown');

    registry.candidatesFor.mockResolvedValue([
      { providerId: 'rl', providerSku: '173:100', providerCost: '8', priority: 0, provider: { balance: '900', lastHealthCheckAt: recent, extraConfig: { currency: 'USD' } } },
    ]);
    await engine.fulfilItem('item-1');
    expect(reloadly.fulfil).toHaveBeenCalledTimes(1);
  });

  it('after trial mode is switched off, an order for a product it had opened is still guarded', async () => {
    trial.enabled.mockResolvedValue(false);
    prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
      id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice: '10.0000', order: { fxRate: '1' },
      product: { isActive: false, metadata: { airtimeHeld: { reason: 'cost_above_balance' } } },
    });
    reloadly.getBalance.mockResolvedValue({ balance: 5, currency: 'USD' });

    await engine.fulfilItem('item-1');

    expect(reloadly.fulfil).not.toHaveBeenCalled();
    expect(lastError()).toContain('balance_guard');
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

  it('with trial mode off nothing changes for a visible product: no balance read before buying', async () => {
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
