import { createHash } from 'crypto';
import { Logger } from '@nestjs/common';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { BulkEpinAdapter } from '../../src/modules/providers/adapters/bulkepin.adapter';
import { FulfilOutcome } from '../../src/modules/providers/adapters/provider-adapter.interface';
import { callUpdates, supplierOrderMocks } from './support/supplier-order-mocks';

/**
 * منتج مربوط بـ Bulk Epin أولًا ثم GamesDrop: رفض Bulk Epin (سعره فوق الحد، حقل ناقص، 422) لا يوقف السلسلة،
 * فيشتري GamesDrop. محوّل Bulk Epin الحقيقي، والشبكة مزيّفة.
 */

type Resp = { ok: boolean; status: number; text: () => Promise<string> };
const resp = (body: unknown, status = 200): Resp => ({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });

function mockApi(routes: Record<string, Resp[]>) {
  const fn = jest.fn((url: string, init?: { method?: string }) => {
    const key = `${init?.method ?? 'POST'} ${new URL(url).pathname.replace('/api/public/v1', '')}`;
    const queue = routes[key];
    if (!queue) throw new Error(`unexpected call ${key}`);
    return Promise.resolve(queue.length > 1 ? queue.shift()! : queue[0]);
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}
const calls = (fn: jest.Mock, key: string) =>
  fn.mock.calls.filter(([u, o]) => `${(o as { method?: string })?.method ?? 'POST'} ${new URL(u as string).pathname.replace('/api/public/v1', '')}` === key);

const fields = [{ key: 'player_id', label: 'Player ID', type: 'text', required: true }];
const offers = { ok: true, kind: 'topups', fields, ui: { fields }, offers: [{ offer_id: 'uc60', name: '60 UC', price_usd: 0.88, ui: { fields } }] };
const quote = (unit: number) => ({ ok: true, quote: { kind: 'topups', quantity: 1, total_usd: unit, unit_price_usd: unit, balance: 50, can_pay: true } });
const delivered = (ref: string): FulfilOutcome => ({ status: 'DELIVERED', providerRef: ref, results: [{ resultType: 'message', value: 'ok' }], raw: {} });

// رصيد معروف يكفي (شرط البيع دائمًا: supplier-balance.ts)
const FUNDED = { balance: 1000, balanceCurrency: 'USD', balanceAt: new Date() };

describe('ProviderEngine: Bulk Epin first, GamesDrop as the backup', () => {
  let prisma: any;
  let gd: any;
  let engine: ProviderEngine;
  let inputs: Array<{ fieldKey: string; value: string; isSensitive: boolean }>;

  const candidates = [
    { providerId: 'prov-be', providerSku: 'topups:pubg_mobile_auto:uc60', providerCost: '0.91', priority: 0, provider: { code: 'bulkepin', ...FUNDED } },
    { providerId: 'prov-gd', providerSku: '371', providerCost: '0.95', priority: 1, provider: { code: 'gamesdrop' } },
  ];

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    inputs = [{ fieldKey: 'player_id', value: '5123456789', isSensitive: false }];
    gd = { code: 'gamesdrop', quotesLivePrice: true, fulfil: jest.fn().mockResolvedValue(delivered('gd-1')) };
    const be = new BulkEpinAdapter();
    prisma = {
      orderItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn(() => Promise.resolve({
          id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs, unitPrice: '1.2', order: { fxRate: '1' },
        })),
        findUnique: jest.fn().mockResolvedValue({ orderId: 'o-1' }),
      },
      providerCall: { create: jest.fn().mockResolvedValue({}), findFirst: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0) },
      provider: { update: jest.fn().mockResolvedValue({}) },
      productProvider: { findMany: jest.fn() },
      orderResult: { createMany: jest.fn().mockResolvedValue({}) },
      order: { findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'PROCESSING' }) },
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn((fn: (c: unknown) => unknown) => fn(prisma)),
    };
    // نية شراء قبل كل إرسال (الأمر 002): سطر provider_calls لكل مورّد يُغلق بنتيجته
    supplierOrderMocks(prisma);
    const registry = {
      candidatesFor: jest.fn().mockResolvedValue(candidates),
      credentialsFor: jest.fn((id: string) => Promise.resolve(id === 'prov-gd'
        ? { adapter: gd, creds: { timeoutMs: 5000 }, code: 'gamesdrop' }
        : { adapter: be, creds: { baseUrl: 'https://bulkepin.test/api/public/v1', apiKey: 'k', timeoutMs: 5000 }, code: 'bulkepin' })),
    };
    const metrics = {
      providerCalls: { inc: jest.fn() }, providerDuration: { startTimer: jest.fn(() => jest.fn()) },
      providerFailovers: { inc: jest.fn() }, fulfilmentAttempts: { inc: jest.fn() },
    };
    const tracing = { withSpan: (_n: string, _a: unknown, fn: (s: any) => Promise<unknown>) => fn({ setAttribute: jest.fn() }) };
    const crypto = { sha256: (v: string) => createHash('sha256').update(v).digest('hex'), encrypt: (v: string) => v, decrypt: (v: string) => v };
    // بلا مقارنة لحظية: ترتيب الأولوية وحده (Bulk Epin أولًا)
    engine = new ProviderEngine(prisma, registry as any, crypto as any, metrics as any, tracing as any);
  });
  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
    jest.restoreAllMocks();
  });

  it('Bulk Epin price above the agreed cost (price_above_cost) → GamesDrop delivers', async () => {
    const fn = mockApi({ 'GET /offers': [resp(offers)], 'POST /quote': [resp(quote(1.1))] });
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ status: 'DELIVERED', providerId: 'prov-gd' });
    expect(calls(fn, 'POST /orders')).toHaveLength(0);
    expect(gd.fulfil).toHaveBeenCalledTimes(1);
    // نيتا شراء: Bulk Epin أولًا ثم GamesDrop، ورفض Bulk Epin يغلق نيته رفضًا صريحًا (لم يُشترَ شيء)
    const [beCall, gdCall] = prisma.providerCall.create.mock.calls.map(([a]: any) => a.data);
    expect(beCall).toMatchObject({ providerId: 'prov-be', openOrder: true });
    expect(gdCall).toMatchObject({ providerId: 'prov-gd', openOrder: true });
    expect(callUpdates(prisma)).toContainEqual(expect.objectContaining({
      where: { id: 'call-1' }, data: expect.objectContaining({ openOrder: false, success: false, errorCode: 'price_above_cost' }),
    }));
    expect(callUpdates(prisma)).toContainEqual(expect.objectContaining({
      where: { id: 'call-2' }, data: expect.objectContaining({ openOrder: false, success: true }),
    }));
  });

  it('a recipient field our product does not have at Bulk Epin → GamesDrop delivers', async () => {
    inputs = [{ fieldKey: 'nickname', value: 'x', isSensitive: false }];
    mockApi({ 'GET /offers': [resp(offers)] });
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ status: 'DELIVERED', providerId: 'prov-gd' });
  });

  it('Bulk Epin 422 (nothing charged) → GamesDrop is tried', async () => {
    mockApi({
      'GET /offers': [resp(offers)],
      'POST /quote': [resp(quote(0.88))],
      'POST /orders': [resp({ ok: false, code: 'invalid_request', error: 'x' }, 422)],
    });
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ status: 'DELIVERED', providerId: 'prov-gd' });
  });

  // بعد #83 صار كل رفض موثّق قابلًا للانتقال؛ أمّا ما قد يكون أنشأ الطلب فلا ينتقل أبدًا إلى GamesDrop
  it.each([
    ['5xx on POST /orders', () => Promise.resolve(resp({ ok: false }, 502))],
    ['409 on POST /orders', () => Promise.resolve(resp({ ok: false, code: 'conflict' }, 409))],
    ['connection dropped after sending', () => Promise.reject(new Error('socket hang up'))],
  ])('Bulk Epin %s → unconfirmed at Bulk Epin, GamesDrop is never tried', async (_name, orders) => {
    const fn = mockApi({ 'GET /offers': [resp(offers)], 'POST /quote': [resp(quote(0.88))] });
    fn.mockImplementation(((url: string, init?: { method?: string }) => {
      const key = `${init?.method ?? 'POST'} ${new URL(url).pathname.replace('/api/public/v1', '')}`;
      if (key === 'POST /orders') return orders();
      return Promise.resolve(key === 'GET /offers' ? resp(offers) : resp(quote(0.88)));
    }) as never);
    const res = await engine.fulfilItem('item-1');
    expect(res).toMatchObject({ status: 'PROCESSING', providerId: 'prov-be' });
    expect(res.providerRef).toMatch(/^unconfirmed:/);
    expect(gd.fulfil).not.toHaveBeenCalled();
    // النية تبقى مفتوحة (لا إغلاق رفضًا) فيحسمها المسوّي عند Bulk Epin بالمفتاح نفسه
    expect(callUpdates(prisma).some((u: any) => u.data.openOrder === false)).toBe(false);
  });
});
