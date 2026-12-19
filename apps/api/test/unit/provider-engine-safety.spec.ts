import { Logger } from '@nestjs/common';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { FulfilOutcome } from '../../src/modules/providers/adapters/provider-adapter.interface';
import { supplierOrderMocks } from './support/supplier-order-mocks';

/**
 * حماية المال بعد قبول الطلب (مراجعة الدفع، PR #80): خصم فوق الحد يوقف الربط وينبّه المالك، رفض المفتاح أو
 * المحفظة يعلّم المورّد متعثّرًا وينبّه، وحالة عالقة عند المورّد تنبّه الموظف مرة واحدة.
 */
describe('ProviderEngine: حماية ما بعد الشراء', () => {
  let prisma: any;
  let registry: any;
  let staff: any;
  let engine: ProviderEngine;
  let primary: any;
  let secondary: any;
  let notices: Set<string>;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    primary = { code: 'bulkepin', fulfil: jest.fn(), checkStatus: jest.fn() };
    secondary = { code: 'gamesdrop', fulfil: jest.fn() };
    notices = new Set();
    prisma = {
      orderItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'item-1', orderId: 'o-1', productId: 'p1', productNameAr: 'ببجي 60 شدة', quantity: 1, attemptCount: 1, inputs: [],
          unitPrice: '10.0000', order: { fxRate: '1', orderNumber: 'PTN-1', id: 'o-1' },
        }),
        findUnique: jest.fn().mockResolvedValue({ orderId: 'o-1', order: { orderNumber: 'PTN-1' } }),
        update: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(1),
      },
      providerCall: { create: jest.fn().mockResolvedValue({}), findFirst: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0) },
      provider: { update: jest.fn().mockResolvedValue({}) },
      productProvider: {
        findMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue({ id: 'link-1', providerCost: '8' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
      product: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      staffNotification: { findUnique: jest.fn(({ where }: any) => Promise.resolve(notices.has(where.dedupeKey) ? { id: 'n' } : null)) },
      orderResult: { createMany: jest.fn().mockResolvedValue({}) },
      order: { findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'PROCESSING' }) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn((fn: (client: unknown) => unknown) => fn(prisma)),
    };
    // نية الشراء قبل الإرسال (الأمر 002)
    supplierOrderMocks(prisma);
    registry = {
      candidatesFor: jest.fn().mockResolvedValue([
        { providerId: 'prov-1', providerSku: 'topups:a:b', providerCost: '8', priority: 0 },
        { providerId: 'prov-2', providerSku: '101', providerCost: '8.2', priority: 1 },
      ]),
      credentialsFor: jest.fn((id: string) => Promise.resolve(id === 'prov-1'
        ? { adapter: primary, creds: {}, code: 'bulkepin' }
        : { adapter: secondary, creds: {}, code: 'gamesdrop' })),
    };
    staff = {
      notify: jest.fn((n: { dedupeKey: string }) => { notices.add(n.dedupeKey); return Promise.resolve({}); }),
      resolve: jest.fn().mockResolvedValue(0),
    };
    const crypto = { sha256: (v: string) => `h(${v})`, encrypt: (v: string) => `enc(${v})`, decrypt: (v: string) => v };
    const metrics = {
      providerCalls: { inc: jest.fn() },
      providerDuration: { startTimer: jest.fn(() => jest.fn()) },
      providerFailovers: { inc: jest.fn() },
      fulfilmentAttempts: { inc: jest.fn() },
    };
    const tracing = { withSpan: (_n: string, _a: unknown, fn: (span: any) => Promise<unknown>) => fn({ setAttribute: jest.fn() }), traceId: () => undefined };
    engine = new ProviderEngine(prisma, registry, crypto as any, metrics as any, tracing as any, undefined, undefined, staff);
  });

  afterEach(() => jest.restoreAllMocks());

  const aboveCap = (): FulfilOutcome => ({
    status: 'DELIVERED', providerRef: 'ord_1', results: [{ resultType: 'receipt', value: 'Bulk Epin #ord_1' }],
    raw: { order_id: 'ord_1', unitPrice: 9.5, priceAboveCap: true, cap: 8 },
  });

  it('خصم فوق الحد: يُسلَّم الطلب، ويُطفأ الربط ويُخفى المنتج (لا تسليم يدوي)، مع السبب والتدقيق وتنبيه عاجل', async () => {
    primary.fulfil.mockResolvedValue(aboveCap());
    const res = await engine.fulfilItem('item-1');

    expect(res.status).toBe('DELIVERED');
    expect(prisma.orderResult.createMany).toHaveBeenCalled();
    expect(prisma.productProvider.updateMany).toHaveBeenCalledWith({ where: { productId: 'p1', providerId: 'prov-1' }, data: { isActive: false } });
    expect(prisma.product.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.product.updateMany).toHaveBeenCalledWith({ where: { id: 'p1', isActive: true }, data: { isActive: false } });
    // السبب في metadata المنتج تحت مفتاح المورّد
    const sqlArgs = prisma.$executeRaw.mock.calls[0].slice(1);
    expect(sqlArgs).toContain('supplierCapStop');
    expect(sqlArgs).toContain('prov-1');
    expect(JSON.parse(sqlArgs.find((a: unknown) => typeof a === 'string' && a.startsWith('{')))).toMatchObject({ orderNumber: 'PTN-1', unitPrice: 9.5, cap: 8, hidProduct: true });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'providers.link_stopped_above_cap' }) });
    const today = new Date().toISOString().slice(0, 10);
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
      type: 'supplier.cap_breach', priority: 'URGENT', dedupeKey: `supplier.cap_breach:p1:${today}`,
      title: expect.stringContaining('PTN-1'), body: expect.stringMatching(/9\.5.*8/s),
    }));
    expect(secondary.fulfil).not.toHaveBeenCalled();
  });

  it('ربط آخر نشط للمنتج: يبقى ظاهرًا ويُسلَّم تلقائيًا عبره، والعلامة بلا hidProduct', async () => {
    prisma.productProvider.count.mockResolvedValue(1);
    primary.fulfil.mockResolvedValue(aboveCap());
    await engine.fulfilItem('item-1');
    expect(prisma.productProvider.updateMany).toHaveBeenCalled();
    expect(prisma.product.updateMany).not.toHaveBeenCalled();
    const mark = prisma.$executeRaw.mock.calls[0].slice(1).find((a: unknown) => typeof a === 'string' && a.startsWith('{'));
    expect(JSON.parse(mark)).not.toHaveProperty('hidProduct');
  });

  it('نتيجة عادية لا توقف أي ربط ولا تنبّه', async () => {
    primary.fulfil.mockResolvedValue({ ...aboveCap(), raw: { order_id: 'ord_1', unitPrice: 7 } });
    await engine.fulfilItem('item-1');
    expect(prisma.productProvider.updateMany).not.toHaveBeenCalled();
    expect(staff.notify).not.toHaveBeenCalled();
  });

  it('مفتاح مرفوض أو محفظة موقوفة: المورّد متعثّر وتنبيه عاجل، والشراء ينتقل إلى المورّد التالي', async () => {
    for (const errorCode of ['unauthorized', 'wallet_blocked']) {
      prisma.provider.update.mockClear();
      staff.notify.mockClear();
      primary.fulfil.mockResolvedValue({ status: 'FAILED', errorCode, errorMessage: 'x', retryable: true, raw: { code: errorCode, accountRefusal: true } });
      secondary.fulfil.mockResolvedValue({ status: 'DELIVERED', providerRef: 'gd-1', results: [{ resultType: 'code', value: 'C' }], raw: {} });
      const res = await engine.fulfilItem('item-1');
      expect(res).toMatchObject({ status: 'DELIVERED', providerId: 'prov-2' });
      expect(prisma.provider.update).toHaveBeenCalledWith({ where: { id: 'prov-1' }, data: { isHealthy: false } });
      expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
        type: 'supplier.account', priority: 'URGENT', dedupeKey: 'supplier.account:prov-1', title: expect.stringContaining('bulkepin'),
      }));
    }
  });

  it('رفض 401/403 بلا علامة accountRefusal (Reloadly أو GamesDrop لمنتج واحد) لا يوقف المورّد ولا ينبّه', async () => {
    for (const errorCode of ['http_403', 'http_401', 'forbidden', 'unauthorized']) {
      primary.fulfil.mockResolvedValue({ status: 'FAILED', errorCode, errorMessage: 'Reloadly 403 on /topups', retryable: true, raw: { errorCode: 'FORBIDDEN' } });
      secondary.fulfil.mockResolvedValue({ status: 'DELIVERED', providerRef: 'gd-1', results: [{ resultType: 'code', value: 'C' }], raw: {} });
      await engine.fulfilItem('item-1');
    }
    expect(prisma.provider.update).not.toHaveBeenCalled();
    expect(staff.notify).not.toHaveBeenCalled();
  });

  it('حالة عالقة (needsStaff): تنبيه واحد للبند مهما تكرر الاستعلام', async () => {
    const stuck: FulfilOutcome = { status: 'PENDING', providerRef: 'ord_1', raw: { order_id: 'ord_1', needsStaff: 'اكتمل بلا رموز' } };
    primary.fulfil.mockResolvedValue(stuck);
    await engine.fulfilItem('item-1');
    prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
      id: 'item-1', status: 'PROCESSING', fulfilledByProviderId: 'prov-1', inputs: [],
      providerCalls: [{ responseBody: { order_id: 'ord_1' } }], order: { fxRate: '1' },
    });
    primary.checkStatus.mockResolvedValue(stuck);
    // الطلب المفتوح عند المورّد بمرجعه
    prisma.providerCall.findFirst.mockResolvedValue({
      id: 'call-1', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: null,
      responseBody: { order_id: 'ord_1' }, createdAt: new Date(), checks: 0, notFoundCount: 0, openOrder: true,
    });
    await engine.pollItem('item-1');
    await engine.pollItem('item-1');

    const stuckNotices = staff.notify.mock.calls.filter(([n]: any[]) => n.type === 'supplier.stuck');
    expect(stuckNotices).toHaveLength(1);
    expect(stuckNotices[0][0]).toMatchObject({ priority: 'HIGH', dedupeKey: 'supplier.stuck:item-1', body: 'اكتمل بلا رموز', link: '/orders/o-1' });
  });
});
