import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { feasibility, judgeQuote, rankByLiveCost } from '../../src/modules/providers/live-quote';
import { LiveQuoteService, QUOTE_ERROR_TTL_MS, QUOTE_TTL_MS, QUOTE_TIMEOUT_MS } from '../../src/modules/providers/live-quote.service';
import { SupplyFeasibilityService } from '../../src/modules/providers/supply-feasibility.service';
import { SupplyLine } from '../../src/modules/orders/supply-check';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { FulfilOutcome, SupplierQuote } from '../../src/modules/providers/adapters/provider-adapter.interface';
import { supplierOrderMocks } from './support/supplier-order-mocks';

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ok = (cost: number): SupplierQuote => ({ ok: true, cost, currency: 'USD' });
const no = (reason: Extract<SupplierQuote, { ok: false }>['reason']): SupplierQuote => ({ ok: false, reason });
const delivered = (ref = 'ext-1'): FulfilOutcome => ({ status: 'DELIVERED', providerRef: ref, results: [{ resultType: 'code', value: 'C' }], raw: {} });

// رصيد معروف يكفي (شرط البيع دائمًا: supplier-balance.ts)
const FUNDED = { balance: 1000, balanceCurrency: 'USD', balanceAt: new Date() };

describe('مقارنة الأسعار: المنطق الخالص', () => {
  const guard = { maxUnitCost: 9, saleCeiling: 9.99 };

  it('judgeQuote: ضمن الحدّين، فوقهما، جواب نهائي، أو غير معروف', () => {
    expect(judgeQuote(ok(8), guard)).toBe('fits');
    expect(judgeQuote(ok(9.04), guard)).toBe('fits'); // هامش التقريب 0.5% كما في المحوّلات
    expect(judgeQuote(ok(9.5), guard)).toBe('over'); // فوق التكلفة المتفق عليها
    expect(judgeQuote(ok(10), { maxUnitCost: 10, saleCeiling: 9.99 })).toBe('over'); // فوق ما دفعه الزبون، بلا هامش
    for (const r of ['not_found', 'out_of_stock', 'blocked', 'mapping'] as const) expect(judgeQuote(no(r), guard)).toBe('gone');
    for (const r of ['error', 'timeout', 'unsupported'] as const) expect(judgeQuote(no(r), guard)).toBe('unknown');
  });

  it('rankByLiveCost: الأرخص أولًا، التعادل بالأولوية، غير المعروف بعدها، وما فوق الحد أو نفد في الآخر (لا يُحذف أحد)', () => {
    const r = rankByLiveCost([
      { link: 'A', quote: ok(8), verdict: 'fits' },
      { link: 'B', quote: no('error'), verdict: 'unknown' },
      { link: 'C', quote: ok(7), verdict: 'fits' },
      { link: 'D', quote: ok(12), verdict: 'over' },
      { link: 'E', quote: ok(7), verdict: 'fits' },
      { link: 'F', quote: no('out_of_stock'), verdict: 'gone' },
    ]);
    expect(r).toEqual({ ordered: ['C', 'E', 'A', 'B', 'D', 'F'], ranked: true });
  });

  it('rankByLiveCost: لا سعر مناسب لأحد = الترتيب الأصلي كما هو (المحوّل يحرس عند الشراء)', () => {
    const r = rankByLiveCost([
      { link: 'A', quote: no('timeout'), verdict: 'unknown' },
      { link: 'B', quote: ok(12), verdict: 'over' },
    ]);
    expect(r).toEqual({ ordered: ['A', 'B'], ranked: false });
  });

  it('feasibility: يُرفض فقط حين يجيب الجميع جوابًا نهائيًا', () => {
    expect(feasibility(['over', 'fits'])).toBe('ok');
    expect(feasibility(['over', 'unknown'])).toBe('unknown');
    expect(feasibility(['unknown', 'unknown'])).toBe('unknown');
    expect(feasibility(['over', 'gone'])).toBe('blocked');
    expect(feasibility([])).toBe('unknown');
  });
});

describe('LiveQuoteService', () => {
  let clock: number;
  let adapter: { code: string; quotesLivePrice: boolean; quote: jest.Mock };
  let registry: any;
  let service: LiveQuoteService;
  const link = (over: Partial<any> = {}) => ({ providerId: 'p1', providerSku: '101', providerCost: '9', provider: { code: 'gamesdrop' }, ...over });

  beforeEach(() => {
    clock = 1_000_000;
    adapter = { code: 'gamesdrop', quotesLivePrice: true, quote: jest.fn().mockResolvedValue(ok(5)) };
    registry = {
      getAdapter: jest.fn(() => adapter),
      credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: { baseUrl: 'x', apiKey: 'k', timeoutMs: 15_000 }, code: 'gamesdrop' }),
    };
    service = new LiveQuoteService(registry);
    jest.spyOn(service as any, 'now').mockImplementation(() => clock);
  });

  it('يحفظ السعر دقيقة: سؤال ثانٍ خلالها لا يصل المورّد، وبعدها يُسأل من جديد', async () => {
    await expect(service.quote(link())).resolves.toEqual(ok(5));
    clock += QUOTE_TTL_MS - 1;
    await service.quote(link());
    expect(adapter.quote).toHaveBeenCalledTimes(1);
    clock += 2;
    await service.quote(link());
    expect(adapter.quote).toHaveBeenCalledTimes(2);
  });

  it('مهلة المورّد قصيرة: لا تتجاوز QUOTE_TIMEOUT_MS مهما كانت مهلة الشراء', async () => {
    await service.quote(link());
    expect(adapter.quote.mock.calls[0][1].timeoutMs).toBe(QUOTE_TIMEOUT_MS);
  });

  it('الخطأ يُحفظ مدة أقصر، والكتالوج المختلف أو المورّد المختلف مفتاح مستقل', async () => {
    adapter.quote.mockResolvedValueOnce(no('error'));
    await service.quote(link());
    clock += QUOTE_ERROR_TTL_MS + 1;
    await expect(service.quote(link())).resolves.toEqual(ok(5));
    await service.quote(link({ providerSku: '102' }));
    await service.quote(link({ providerId: 'p2' }));
    expect(adapter.quote).toHaveBeenCalledTimes(4);
  });

  it('أسئلة متزامنة عن العرض نفسه تنتظر سؤالًا واحدًا', async () => {
    let release!: (q: SupplierQuote) => void;
    adapter.quote.mockReturnValueOnce(new Promise((r) => (release = r)));
    const a = service.quote(link());
    const b = service.quote(link());
    await new Promise((r) => setImmediate(r));
    release(ok(4));
    await expect(Promise.all([a, b])).resolves.toEqual([ok(4), ok(4)]);
    expect(adapter.quote).toHaveBeenCalledTimes(1);
  });

  it('استثناء من المحوّل أو من بيانات الدخول يعود error ولا يُرمى', async () => {
    registry.credentialsFor.mockRejectedValueOnce(new Error('decrypt failed'));
    await expect(service.quote(link())).resolves.toEqual(no('error'));
  });

  it('مورّد بسعر ثابت (بلا تسعير لحظي): سعره التكلفة المتفق عليها، بلا أي طلب', async () => {
    const fixed = { code: 'fazercards', fulfil: jest.fn() };
    registry.getAdapter.mockReturnValue(fixed);
    await expect(service.quote(link({ provider: { code: 'fazercards', ...FUNDED }, providerCost: '7.5' }))).resolves.toEqual(ok(7.5));
    expect(registry.credentialsFor).not.toHaveBeenCalled();
  });

  it('maxAgeMs: جواب محفوظ أقدم من الحد يُعاد السؤال عنه، والأحدث يُستعمل', async () => {
    await service.quote(link());
    clock += 5_000;
    await service.quote(link(), { maxAgeMs: 10_000 });
    expect(adapter.quote).toHaveBeenCalledTimes(1);
    clock += 6_000;
    await service.quote(link(), { maxAgeMs: 10_000 });
    expect(adapter.quote).toHaveBeenCalledTimes(2);
  });

  it('الكمية تصل المحوّل، ولكل كمية جوابها المحفوظ', async () => {
    await service.quote(link(), { quantity: 3 });
    await service.quote(link());
    await service.quote(link(), { quantity: 3 });
    expect(adapter.quote).toHaveBeenCalledTimes(2);
    expect(adapter.quote.mock.calls[0][2]).toBe(3);
    expect(adapter.quote.mock.calls[1][2]).toBe(1);
  });

  it('quoteMany: بالتوازي بحد أقصى 4، وبترتيب الروابط', async () => {
    let inFlight = 0;
    let peak = 0;
    adapter.quote.mockImplementation(async (sku: string) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return ok(Number(sku));
    });
    const links = Array.from({ length: 9 }, (_, i) => link({ providerSku: String(i + 1) }));
    const quotes = await service.quoteMany(links);
    expect(quotes.map((q) => (q.ok ? q.cost : null))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(peak).toBeLessThanOrEqual(4);
  });
});

describe('ProviderEngine + مقارنة الأسعار اللحظية', () => {
  let prisma: any;
  let registry: any;
  let live: any;
  let engine: ProviderEngine;
  let gd: any;
  let rl: any;

  const candidates = [
    { providerId: 'prov-gd', providerSku: '101', providerCost: '9', priority: 0, provider: { code: 'gamesdrop' } },
    { providerId: 'prov-rl', providerSku: '651:100', providerCost: '9', priority: 1, provider: { code: 'reloadly', ...FUNDED } },
  ];

  beforeEach(() => {
    gd = { code: 'gamesdrop', quotesLivePrice: true, fulfil: jest.fn().mockResolvedValue(delivered('gd-1')), quote: jest.fn() };
    rl = { code: 'reloadly', quotesLivePrice: true, fulfil: jest.fn().mockResolvedValue(delivered('rl-1')), quote: jest.fn() };
    prisma = {
      orderItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice: '10', order: { fxRate: '1' },
        }),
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
    const adapters: Record<string, any> = { gamesdrop: gd, reloadly: rl };
    registry = {
      candidatesFor: jest.fn().mockResolvedValue(candidates),
      getAdapter: jest.fn((code: string) => adapters[code]),
      credentialsFor: jest.fn((id: string) => {
        const a = id === 'prov-gd' ? gd : rl;
        return Promise.resolve({ adapter: a, creds: { timeoutMs: 15_000 }, code: a.code });
      }),
    };
    live = new LiveQuoteService(registry);
    const metrics = {
      providerCalls: { inc: jest.fn() },
      providerDuration: { startTimer: jest.fn(() => jest.fn()) },
      providerFailovers: { inc: jest.fn() },
      fulfilmentAttempts: { inc: jest.fn() },
    };
    const tracing = { withSpan: (_n: string, _a: unknown, fn: (s: any) => Promise<unknown>) => fn({ setAttribute: jest.fn() }) };
    const crypto = { sha256: (v: string) => `h(${v})`, encrypt: (v: string) => v, decrypt: (v: string) => v };
    supplierOrderMocks(prisma);
    engine = new ProviderEngine(prisma, registry, crypto as any, metrics as any, tracing as any, live);
  });

  const submitted = () => prisma.providerCall.create.mock.calls.map(([a]: any) => a.data);

  it('يشتري من الأرخص الآن ولو كانت أولويته أدنى، ويحفظ المقارنة مع الشراء', async () => {
    gd.quote.mockResolvedValue(ok(8.4));
    rl.quote.mockResolvedValue(ok(7.9));
    const r = await engine.fulfilItem('item-1');
    expect(r).toMatchObject({ status: 'DELIVERED', providerId: 'prov-rl' });
    expect(gd.fulfil).not.toHaveBeenCalled();
    const [call] = submitted();
    expect(call.requestBody.liveQuotes).toEqual({
      ranked: true,
      chosen: 'prov-rl',
      quotes: [
        { providerId: 'prov-gd', code: 'gamesdrop', cost: 8.4, verdict: 'fits' },
        { providerId: 'prov-rl', code: 'reloadly', cost: 7.9, verdict: 'fits' },
      ],
    });
    // المفتاح نفسه لكل بند ومورّد كما قبل
    expect(call.idempotencyKey).toBe('h(item-1:prov-rl)');
  });

  it('التعادل في السعر يحفظ الأولوية', async () => {
    gd.quote.mockResolvedValue(ok(8));
    rl.quote.mockResolvedValue(ok(8));
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ providerId: 'prov-gd' });
  });

  it('يؤخّر المورّد الأرخص إن تجاوز ما دفعه الزبون، ويشتري ممن يناسب أولًا', async () => {
    gd.quote.mockResolvedValue(ok(10.5)); // فوق 9.99
    rl.quote.mockResolvedValue(ok(8.9));
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ providerId: 'prov-rl' });
    expect(gd.fulfil).not.toHaveBeenCalled();
  });

  it('فشل السؤال عند الجميع: الترتيب الأصلي (الأولوية) كما قبل، والمحوّل يحرس السعر', async () => {
    gd.quote.mockResolvedValue(no('timeout'));
    rl.quote.mockResolvedValue(no('error'));
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ providerId: 'prov-gd' });
    expect(submitted()[0].requestBody.liveQuotes.ranked).toBe(false);
    // الحدّان يصلان المحوّل كما قبل
    expect(gd.fulfil.mock.calls[0][0]).toMatchObject({ maxUnitCost: 9, saleCeiling: 9.99 });
  });

  it('لا انتقال إلى مورّد آخر بعد شراء غير مؤكد عند الأرخص', async () => {
    rl.quote.mockResolvedValue(ok(7));
    gd.quote.mockResolvedValue(ok(8));
    rl.fulfil.mockRejectedValue(new Error('socket hang up'));
    const r = await engine.fulfilItem('item-1');
    expect(r.status).toBe('PROCESSING');
    expect(r.providerId).toBe('prov-rl');
    expect(gd.fulfil).not.toHaveBeenCalled();
  });

  it('فشل قابل لإعادة المحاولة عند الأرخص ينتقل إلى التالي في الترتيب', async () => {
    rl.quote.mockResolvedValue(ok(7));
    gd.quote.mockResolvedValue(ok(8));
    rl.fulfil.mockResolvedValue({ status: 'FAILED', errorCode: 'out_of_stock', errorMessage: 'x', retryable: true, raw: {} });
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ status: 'DELIVERED', providerId: 'prov-gd' });
  });

  it('من سعره المحفوظ فوق الحد يبقى في آخر الترتيب: إن فشل الأرخص يُجرَّب (المحوّل يحرس السعر)', async () => {
    gd.quote.mockResolvedValue(ok(10.5)); // محفوظ منذ دقيقة: فوق 9.99
    rl.quote.mockResolvedValue(ok(7));
    rl.fulfil.mockResolvedValue({ status: 'FAILED', errorCode: 'out_of_stock', errorMessage: 'x', retryable: true, raw: {} });
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ status: 'DELIVERED', providerId: 'prov-gd' });
    expect(rl.fulfil.mock.invocationCallOrder[0]).toBeLessThan(gd.fulfil.mock.invocationCallOrder[0]);
  });

  it('يسأل المورّدين بكمية البند', async () => {
    prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
      id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 2, attemptCount: 1, inputs: [], unitPrice: '10', order: { fxRate: '1' },
    });
    gd.quote.mockResolvedValue(ok(8));
    rl.quote.mockResolvedValue(ok(8));
    await engine.fulfilItem('item-1');
    expect(gd.quote.mock.calls[0][2]).toBe(2);
  });

  it('مورّد واحد: لا سؤال إضافي (المحوّل يفحص السعر عند الشراء)', async () => {
    registry.candidatesFor.mockResolvedValue([candidates[0]]);
    await engine.fulfilItem('item-1');
    expect(gd.quote).not.toHaveBeenCalled();
    expect(submitted()[0].requestBody.liveQuotes).toBeUndefined();
  });

  it('طلب مفتوح عند مورّد: يُسأل هو وحده بالمفتاح نفسه، بلا مقارنة ولا شراء جديد', async () => {
    prisma.providerCall.findFirst.mockResolvedValue({
      id: 'call-open', providerId: 'prov-gd', endpoint: 'fulfil', success: true, idempotencyKey: 'k-open', requestBody: {},
      responseBody: null, createdAt: new Date(Date.now() - 30 * 60_000), checks: 0, notFoundCount: 0, openOrder: true, tracked: true,
    });
    prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
      id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice: '10', order: { fxRate: '1' }, status: 'PROCESSING',
    });
    prisma.productProvider.findFirst = jest.fn().mockResolvedValue({ ...candidates[0], isActive: true, provider: { isActive: true } });
    rl.quote.mockResolvedValue(ok(1));
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ status: 'DELIVERED' });
    expect(gd.quote).not.toHaveBeenCalled();
    expect(rl.quote).not.toHaveBeenCalled();
    expect(rl.fulfil).not.toHaveBeenCalled();
    expect(gd.fulfil.mock.calls[0][0].idempotencyKey).toBe('k-open');
    // لا نية شراء ثانية
    expect(prisma.providerCall.create.mock.calls.every((c: any[]) => c[0].data.endpoint !== 'fulfil' || !c[0].data.openOrder)).toBe(true);
  });
});

describe('SupplyFeasibilityService (قبل قبول الطلب)', () => {
  let registry: any;
  let live: any;
  let staff: any;
  let service: SupplyFeasibilityService;
  const links = [
    { providerId: 'prov-gd', providerSku: '101', providerCost: '9', provider: { code: 'gamesdrop' } },
    { providerId: 'prov-rl', providerSku: '651:100', providerCost: '9', provider: { code: 'reloadly', ...FUNDED } },
  ];
  const line = (over: Partial<any> = {}): SupplyLine => ({
    productId: 'p1', productNameAr: 'بطاقة', delivery: 'AUTO_PROVIDER', quantity: 1, unitPrice: D(10), ...over,
  });
  const ctx = (over: Partial<any> = {}) => ({ fxRate: D(1), ...over });

  beforeEach(() => {
    registry = { candidatesFor: jest.fn().mockResolvedValue(links) };
    live = { quoteMany: jest.fn() };
    staff = { notify: jest.fn().mockResolvedValue(null) };
    service = new SupplyFeasibilityService(registry, live, staff);
  });

  it('يقبل حين يبيعه مورّد واحد على الأقل بأقل من سعر البيع', async () => {
    live.quoteMany.mockResolvedValue([ok(12), ok(8)]);
    await expect(service.assertFeasible([line()], ctx())).resolves.toBeUndefined();
    expect(staff.notify).not.toHaveBeenCalled();
  });

  it('رصيد المورّد شرط دائمًا: لا مورّد مموّل للكمية = «غير متوفر حاليًا» قبل أي سؤال سعر', async () => {
    const now = new Date();
    registry.candidatesFor.mockResolvedValue([
      { providerId: 'prov-be', providerSku: 'topups:a:b', providerCost: '9', provider: { code: 'bulkepin', balance: 0, balanceCurrency: 'USD', balanceAt: now } },
      { providerId: 'prov-fz', providerSku: 'tu:a:b', providerCost: '9', provider: { code: 'fazercards', balance: 0, balanceCurrency: null, balanceAt: null } },
    ]);
    const err = await service.assertFeasible([line()], ctx()).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ error: 'PRODUCT_UNAVAILABLE', message: 'هذا المنتج غير متوفر حاليًا', productId: 'p1', reason: 'supplier_balance' });
    expect(live.quoteMany).not.toHaveBeenCalled();
  });

  it('يفحص حد نصف الرصيد قبل الدفع في وضع التجربة', async () => {
    registry.candidatesFor.mockResolvedValue([{ providerId: 'prov-gd', providerSku: '101',
      providerCost: '8.69', provider: { code: 'gamesdrop', balance: 12.1, balanceCurrency: 'USD', balanceAt: new Date() } }]);
    const error = await service.assertFeasible([line({ trialBalance: true })], ctx()).catch(e => e);
    expect(error.getResponse()).toMatchObject({ error: 'PRODUCT_UNAVAILABLE', reason: 'supplier_balance' });
    expect(live.quoteMany).not.toHaveBeenCalled();
  });

  it('فحص الرصيد يسبق مهلة الأسعار: سطر غير مموّل يُرفض ولو علق سؤال سعر سطر آخر', async () => {
    const now = new Date();
    registry.candidatesFor.mockImplementation((id: string) => Promise.resolve(id === 'poor'
      ? [{ providerId: 'prov-be', providerSku: 'topups:a:b', providerCost: '9', provider: { code: 'bulkepin', balance: 0, balanceCurrency: 'USD', balanceAt: now } }]
      : links));
    live.quoteMany.mockReturnValue(new Promise(() => undefined)); // لا جواب أبدًا
    const err = await service.assertFeasible([line({ productId: 'ok' }), line({ productId: 'poor' })], ctx()).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ error: 'PRODUCT_UNAVAILABLE', productId: 'poor' });
    expect(live.quoteMany).not.toHaveBeenCalled();
  });

  it('يُحكم بالمموّلين وحدهم: رصيد يكفي قطعة لا يكفي ثلاثًا، ومورّد مموّل واحد يكفي', async () => {
    const now = new Date();
    const poor = { providerId: 'prov-be', providerSku: 'topups:a:b', providerCost: '9', provider: { code: 'bulkepin', balance: 20, balanceCurrency: 'USD', balanceAt: now } };
    const rich = { providerId: 'prov-fz', providerSku: 'tu:a:b', providerCost: '9.1', provider: { code: 'fazercards', balance: 500, balanceCurrency: 'USD', balanceAt: now } };
    registry.candidatesFor.mockResolvedValue([poor, rich]);
    live.quoteMany.mockResolvedValue([ok(9)]);
    await expect(service.assertFeasible([line({ quantity: 3, unitPrice: D(11) })], ctx())).resolves.toBeUndefined();
    // سُئل المموّل وحده
    expect(live.quoteMany.mock.calls[0][0].map((l: any) => l.providerId)).toEqual(['prov-fz']);
  });

  it('يرفض بجواب نهائي من الجميع، برسالة عربية، ويُعلم المالك مرة واحدة', async () => {
    live.quoteMany.mockResolvedValue([ok(12), no('out_of_stock')]);
    const err = await service.assertFeasible([line()], ctx()).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      error: 'NO_SUPPLIER_AT_PRICE', message: 'هذا المنتج غير متوفر الآن بهذا السعر، جرّب لاحقًا', productId: 'p1', productNameAr: 'بطاقة',
    });
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
      type: 'supplier.no_seller',
      title: 'منتج بطاقة: لا يوجد مورّد يبيعه بأقل من سعر البيع الآن',
      dedupeKey: expect.stringMatching(/^supplier\.no_seller:p1:\d{4}-\d{2}-\d{2}$/),
    }));
    // طلب ثانٍ مرفوض بعده مباشرة لا يكرر الإشعار
    await service.assertFeasible([line()], ctx()).catch(() => undefined);
    expect(staff.notify).toHaveBeenCalledTimes(1);
  });

  it('لا يرفض إن لم يُجب مورّد (مهلة أو خطأ) ولو كان الآخر أغلى', async () => {
    live.quoteMany.mockResolvedValue([ok(12), no('timeout')]);
    await expect(service.assertFeasible([line()], ctx())).resolves.toBeUndefined();
    live.quoteMany.mockResolvedValue([no('error'), no('error')]);
    await expect(service.assertFeasible([line()], ctx())).resolves.toBeUndefined();
  });

  it('يسأل بكمية السطر، ويعيد السؤال بأجوبة حديثة (≤ 10 ث) قبل أي رفض', async () => {
    live.quoteMany.mockResolvedValueOnce([ok(12), no('out_of_stock')]).mockResolvedValueOnce([ok(12), ok(8)]);
    await expect(service.assertFeasible([line({ quantity: 3 })], ctx())).resolves.toBeUndefined();
    expect(live.quoteMany.mock.calls[0][1]).toEqual({ quantity: 3 });
    expect(live.quoteMany.mock.calls[1][1]).toEqual({ quantity: 3, maxAgeMs: 10_000 });
    expect(staff.notify).not.toHaveBeenCalled();
  });

  it('جواب مقبول لا يُعاد السؤال عنه', async () => {
    live.quoteMany.mockResolvedValue([ok(8), ok(12)]);
    await service.assertFeasible([line()], ctx());
    expect(live.quoteMany).toHaveBeenCalledTimes(1);
  });

  it('ربط غير صالح يُذكر للمالك بسببه', async () => {
    live.quoteMany.mockResolvedValue([no('mapping'), ok(12)]);
    await expect(service.assertFeasible([line()], ctx())).rejects.toBeInstanceOf(BadRequestException);
    expect(staff.notify.mock.calls[0][0].body).toContain('ربط المنتج بالمورّد غير صالح');
  });

  it('عملة العرض تُحوّل بسعر الصرف: 400 أوقية بسعر 40 = 10 دولارات', async () => {
    live.quoteMany.mockResolvedValue([ok(8.9), ok(11)]);
    await expect(service.assertFeasible([line({ unitPrice: D(400) })], ctx({ fxRate: D(40), subtotal: D(400) }))).resolves.toBeUndefined();
    await expect(service.assertFeasible([line({ unitPrice: D(350) })], ctx({ fxRate: D(40), subtotal: D(350) }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('المنتج اليدوي أو من المخزون لا يُسأل عنه أي مورّد', async () => {
    await service.assertFeasible([line({ delivery: 'MANUAL' }), line({ delivery: 'CODE_POOL' })], ctx());
    expect(registry.candidatesFor).not.toHaveBeenCalled();
    expect(live.quoteMany).not.toHaveBeenCalled();
  });

  it('مورّد بطيء جدًا: بعد المهلة الكلية يُقبل الطلب كما قبل', async () => {
    jest.useFakeTimers();
    try {
      live.quoteMany.mockReturnValue(new Promise(() => undefined));
      const p = service.assertFeasible([line()], ctx());
      await jest.advanceTimersByTimeAsync(7_001);
      await expect(p).resolves.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('SupplyFeasibilityService: عطل غير متوقع', () => {
  it('خطأ في قراءة المورّدين لا يمنع الطلب', async () => {
    const registry = { candidatesFor: jest.fn().mockRejectedValue(new Error('db down')) };
    const service = new SupplyFeasibilityService(registry as any, { quoteMany: jest.fn() } as any, { notify: jest.fn() } as any);
    await expect(service.assertFeasible(
      [{ productId: 'p1', productNameAr: 'x', delivery: 'AUTO_PROVIDER', quantity: 1, unitPrice: D(10) }],
      { fxRate: D(1) },
    )).resolves.toBeUndefined();
  });
});
