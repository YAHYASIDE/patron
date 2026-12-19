import { BadRequestException } from '@nestjs/common';
import { DeliveryMode, Prisma } from '@prisma/client';

import {
  DEFERRED_DEFAULTS, admits, deferredDeadline, deferredGateOpen, readDeferred, resetDeferredGate,
} from '../../src/modules/catalog/deferred';
import { NO_SOURCES, availabilityDetails, availabilityOf } from '../../src/modules/catalog/availability';
import { SupplyFeasibilityService } from '../../src/modules/providers/supply-feasibility.service';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { DeferredAwaitingService, chooseSupplier, shortfall } from '../../src/modules/providers/deferred-awaiting.service';

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const fresh = () => new Date();

describe('التسليم المؤجَّل: الإعداد والحدود', () => {
  it('القيم الافتراضية: مفعّل، ساعة، 20 بندًا، 300$', () => {
    expect(readDeferred(undefined)).toEqual({ enabled: true, timeoutMinutes: 60, maxOpenItems: 20, maxOpenValueUsd: 300 });
    expect(DEFERRED_DEFAULTS.timeoutMinutes).toBe(60);
  });

  it('يضبط القيم الفاسدة أو الخارجة عن الحدود', () => {
    expect(readDeferred({ enabled: false, timeoutMinutes: 1, maxOpenItems: -5, maxOpenValueUsd: 'x' }))
      .toEqual({ enabled: false, timeoutMinutes: 10, maxOpenItems: 0, maxOpenValueUsd: 300 });
    expect(readDeferred({ timeoutMinutes: '90' }).timeoutMinutes).toBe(90);
  });

  it('البوابة: مغلقة إن كان مطفأً أو بلغ أحد الحدّين', () => {
    const s = readDeferred({});
    expect(admits(s, { items: 0, valueUsd: 0 })).toBeNull();
    expect(admits({ ...s, enabled: false }, { items: 0, valueUsd: 0 })).toBe('disabled');
    expect(admits(s, { items: 20, valueUsd: 0 })).toBe('cap_items');
    expect(admits(s, { items: 3, valueUsd: 300 })).toBe('cap_value');
  });

  it('قبول طلب جديد: الحدّان شاملان (البند العشرون يُقبل، والقيمة حتى 300 تمامًا)', () => {
    const s = readDeferred({});
    expect(admits(s, { items: 19, valueUsd: 0 }, { items: 1, valueUsd: 5 })).toBeNull();
    expect(admits(s, { items: 20, valueUsd: 0 }, { items: 1, valueUsd: 5 })).toBe('cap_items');
    expect(admits(s, { items: 1, valueUsd: 250 }, { items: 1, valueUsd: 50 })).toBeNull();
    expect(admits(s, { items: 1, valueUsd: 250 }, { items: 1, valueUsd: 50.01 })).toBe('cap_value');
  });

  it('آخر موعد = وقت الدفع + المهلة', () => {
    const paid = new Date('2026-12-19T10:00:00Z');
    expect(deferredDeadline(paid, { timeoutMinutes: 60 }).toISOString()).toBe('2026-12-19T11:00:00.000Z');
  });

  it('البوابة العامة: من الإعداد والحمل المفتوح، وخطأ القراءة = مغلقة', async () => {
    resetDeferredGate();
    const prisma: any = {
      systemSetting: { findUnique: jest.fn().mockResolvedValue({ value: { maxOpenItems: 2 } }) },
      $queryRaw: jest.fn().mockResolvedValue([{ items: 1, value: D(10) }]),
    };
    await expect(deferredGateOpen(prisma)).resolves.toBe(true);
    // من الذاكرة: لا قراءة ثانية
    await expect(deferredGateOpen(prisma)).resolves.toBe(true);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    resetDeferredGate();
    prisma.$queryRaw.mockResolvedValue([{ items: 2, value: D(10) }]);
    await expect(deferredGateOpen(prisma)).resolves.toBe(false);
    resetDeferredGate();
    prisma.systemSetting.findUnique.mockRejectedValue(new Error('db down'));
    await expect(deferredGateOpen(prisma)).resolves.toBe(false);
    resetDeferredGate();
  });
});

describe('التوفّر: فوري / مؤجَّل / غير متوفر', () => {
  const auto = (over: Partial<any> = {}) => ({ id: 'a', delivery: DeliveryMode.AUTO_PROVIDER, stockQty: null, ...over });

  it('مورّد مموّل = فوري', () => {
    expect(availabilityOf(auto(), { ...NO_SOURCES, routes: 1, linkedRoutes: 2 }, false)).toEqual({ available: true, deferred: false });
  });

  it('رابط بلا مورّد مموّل = مؤجَّل ما دامت البوابة مفتوحة، وإلا غير متوفر', () => {
    const s = { ...NO_SOURCES, routes: 0, linkedRoutes: 1 };
    expect(availabilityOf(auto(), s, true)).toEqual({ available: true, deferred: true });
    expect(availabilityOf(auto(), s, false)).toEqual({ available: false, deferred: false });
  });

  it('لا رابط، أو منتج مخفي أو محذوف، أو منتج يدوي/من المخزون: لا يتحوّل إلى مؤجَّل', () => {
    expect(availabilityOf(auto(), NO_SOURCES, true).available).toBe(false);
    expect(availabilityOf(auto({ isActive: false }), { ...NO_SOURCES, linkedRoutes: 1 }, true).available).toBe(false);
    expect(availabilityOf(auto({ deletedAt: new Date() }), { ...NO_SOURCES, linkedRoutes: 1 }, true).available).toBe(false);
    expect(availabilityOf(auto({ delivery: DeliveryMode.CODE_POOL }), { ...NO_SOURCES, linkedRoutes: 1 }, true).available).toBe(false);
    expect(availabilityOf(auto({ delivery: DeliveryMode.MANUAL }), { ...NO_SOURCES, linkedRoutes: 1 }, true).available).toBe(false);
  });

  it('صفحة منتجات: يُقرأ رصيد كل رابط مرة واحدة، والبوابة فقط إن وُجد منتج غير مموّل', async () => {
    resetDeferredGate();
    const now = fresh();
    const prisma: any = {
      productProvider: {
        findMany: jest.fn().mockResolvedValue([
          { productId: 'rich', providerCost: D(5), provider: { code: 'bulkepin', balance: D(100), balanceCurrency: 'USD', balanceAt: now } },
          { productId: 'poor', providerCost: D(5), provider: { code: 'bulkepin', balance: D(1), balanceCurrency: 'USD', balanceAt: now } },
        ]),
      },
      systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ items: 0, value: D(0) }]),
    };
    const map = await availabilityDetails(prisma, [auto({ id: 'rich' }), auto({ id: 'poor' }), auto({ id: 'none' })]);
    expect(Object.fromEntries(map)).toEqual({
      rich: { available: true, deferred: false },
      poor: { available: true, deferred: true, deferredMinutes: 60 },
      none: { available: false, deferred: false },
    });
    resetDeferredGate();
    prisma.systemSetting.findUnique.mockClear();
    await availabilityDetails(prisma, [auto({ id: 'rich' })]);
    expect(prisma.systemSetting.findUnique).not.toHaveBeenCalled();
    resetDeferredGate();
  });
});

describe('SupplyFeasibilityService مع التسليم المؤجَّل', () => {
  const now = fresh();
  const poorLinks = [
    { providerId: 'prov-be', providerSku: 'a', providerCost: '9', provider: { code: 'bulkepin', balance: 0, balanceCurrency: 'USD', balanceAt: now } },
    { providerId: 'prov-fz', providerSku: 'b', providerCost: '9.5', provider: { code: 'fazercards', balance: null, balanceCurrency: null, balanceAt: null } },
  ];
  const ok = (cost: number) => ({ ok: true, cost, currency: 'USD', checkedAt: Date.now() });
  const line = (over: Partial<any> = {}) => ({
    productId: 'p1', productNameAr: 'بطاقة', delivery: 'AUTO_PROVIDER' as DeliveryMode, quantity: 1, unitPrice: D(10), ...over,
  });
  let registry: any;
  let live: any;
  let settings: any;
  let service: SupplyFeasibilityService;

  beforeEach(() => {
    registry = { candidatesFor: jest.fn().mockResolvedValue(poorLinks) };
    live = { quoteMany: jest.fn().mockResolvedValue([ok(8), ok(9)]) };
    settings = { admit: jest.fn().mockResolvedValue(null) };
    service = new SupplyFeasibilityService(registry, live, { notify: jest.fn() } as any, settings);
  });

  it('لا رصيد يكفي: لا رفض، بل السطر «مؤجَّل»، ويُفحص السعر على كل الروابط (قراءة فقط)', async () => {
    const verdict = await service.assertFeasible([line({ delivery: 'MANUAL' }), line()], { fxRate: D(1) });
    expect(verdict).toEqual({ deferred: [false, true] });
    expect(live.quoteMany.mock.calls[0][0].map((l: any) => l.providerId)).toEqual(['prov-be', 'prov-fz']);
    expect(settings.admit).toHaveBeenCalledWith({ items: 1, valueUsd: 10 });
  });

  it('القيمة بالدولار بسعر صرف العرض وكمية السطر', async () => {
    await service.assertFeasible([line({ quantity: 2, unitPrice: D(400) })], { fxRate: D(40) });
    expect(settings.admit).toHaveBeenCalledWith({ items: 1, valueUsd: 20 });
  });

  it('سعر المورّد أعلى من سعر البيع يبقى رفضًا ولو كان مؤجَّلًا (لا بيع بخسارة)', async () => {
    live.quoteMany.mockResolvedValue([ok(12), ok(13)]);
    const err = await service.assertFeasible([line()], { fxRate: D(1) }).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ error: 'NO_SUPPLIER_AT_PRICE' });
  });

  it('بلوغ الحد: رفض واضح بالعربية (deferred_cap)', async () => {
    settings.admit.mockResolvedValue('cap_items');
    const err = await service.assertFeasible([line()], { fxRate: D(1) }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      error: 'PRODUCT_UNAVAILABLE', reason: 'deferred_cap', productId: 'p1',
      message: 'هذا المنتج غير متوفر حاليًا: طلبات كثيرة تنتظر التجهيز، جرّب بعد قليل',
    });
    expect(live.quoteMany).not.toHaveBeenCalled();
  });

  it('الإعداد مطفأ: السلوك السابق («غير متوفر حاليًا»، supplier_balance)', async () => {
    settings.admit.mockResolvedValue('disabled');
    const err = await service.assertFeasible([line()], { fxRate: D(1) }).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ error: 'PRODUCT_UNAVAILABLE', reason: 'supplier_balance', message: 'هذا المنتج غير متوفر حاليًا' });
  });

  it('منتج مموّل: لا تأجيل ولا سؤال عن الحدود', async () => {
    registry.candidatesFor.mockResolvedValue([{ ...poorLinks[0], provider: { ...poorLinks[0].provider, balance: 100 } }]);
    await expect(service.assertFeasible([line()], { fxRate: D(1) })).resolves.toBeUndefined();
    expect(settings.admit).not.toHaveBeenCalled();
  });
});

describe('ProviderEngine: بند بلا مورّد مموّل ينتظر الرصيد', () => {
  let prisma: any;
  let registry: any;
  let settings: any;
  let awaiting: any;
  let engine: ProviderEngine;
  let adapter: any;
  const paidAt = new Date('2026-12-19T10:00:00Z');
  const item = (over: Partial<any> = {}) => ({
    id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 1, status: 'PENDING', deferred: true,
    awaitingBalanceAt: null, deferredDeadline: null, deferredRefundId: null,
    order: { paidAt, status: 'PAID', payments: [{ gateway: 'WALLET' }] }, ...over,
  });
  const poor = () => [{ providerId: 'prov-be', providerSku: 'a', providerCost: '9', priority: 0, provider: { code: 'bulkepin', balance: 1, balanceCurrency: 'USD', balanceAt: fresh() } }];

  beforeEach(() => {
    adapter = { fulfil: jest.fn(), quote: jest.fn() };
    prisma = {
      orderItem: {
        findUnique: jest.fn().mockResolvedValue(item()),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn(),
      },
      providerCall: { findFirst: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0) },
      order: { findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'PAID' }) },
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn((fn: (c: unknown) => unknown) => fn(prisma)),
    };
    registry = {
      candidatesFor: jest.fn().mockResolvedValue(poor()),
      credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {}, code: 'bulkepin' }),
    };
    settings = { settings: jest.fn().mockResolvedValue(readDeferred({})) };
    awaiting = { notifyOwner: jest.fn().mockResolvedValue(undefined) };
    const metrics = { fulfilmentAttempts: { inc: jest.fn() }, providerCalls: { inc: jest.fn() }, providerDuration: { startTimer: () => jest.fn() }, providerFailovers: { inc: jest.fn() } };
    engine = new ProviderEngine(prisma, registry, {} as any, metrics as any, {} as any, undefined, undefined, undefined, undefined, settings, awaiting);
  });

  it('لا يُسأل ولا يُشترى من أي مورّد؛ يُعلَّم بانتظار الرصيد بموعد = الدفع + 60 دقيقة، ويُنبَّه المالك', async () => {
    await expect(engine.fulfilItem('item-1')).resolves.toEqual({ status: 'PENDING', error: 'awaiting_balance' });
    expect(adapter.fulfil).not.toHaveBeenCalled();
    expect(registry.credentialsFor).not.toHaveBeenCalled();
    const call = prisma.orderItem.updateMany.mock.calls[0][0];
    expect(call.where).toMatchObject({ id: 'item-1', status: 'PENDING', deferredRefundId: null });
    expect(call.data.deferredDeadline.toISOString()).toBe('2026-12-19T11:00:00.000Z');
    expect(call.data.awaitingBalanceAt).toBeInstanceOf(Date);
    expect(awaiting.notifyOwner).toHaveBeenCalledWith('item-1');
  });

  it('دُفع ببطاقة (STRIPE): لا انتظار للرصيد ولا استرجاع آلي إلى المحفظة؛ السلوك القديم (فشل للموظف)', async () => {
    prisma.orderItem.findUnique.mockResolvedValue(item({ order: { paidAt, status: 'PAID', payments: [{ gateway: 'STRIPE' }] } }));
    const spy = jest.spyOn(engine as any, 'claim').mockResolvedValue(null);
    await engine.fulfilItem('item-1');
    expect(spy).toHaveBeenCalled();
    expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
    expect(awaiting.notifyOwner).not.toHaveBeenCalled();
  });

  it('التحويل اليدوي ينتظر الرصيد كالمحفظة', async () => {
    prisma.orderItem.findUnique.mockResolvedValue(item({ order: { paidAt, status: 'PAID', payments: [{ gateway: 'MANUAL' }] } }));
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ error: 'awaiting_balance' });
  });

  it('بند ينتظر أصلًا: الموعد لا يتغيّر، ولا إشعار ثانٍ', async () => {
    const since = new Date('2026-12-19T10:01:00Z');
    const deadline = new Date('2026-12-19T11:00:00Z');
    prisma.orderItem.findUnique.mockResolvedValue(item({ awaitingBalanceAt: since, deferredDeadline: deadline }));
    await engine.fulfilItem('item-1');
    expect(prisma.orderItem.updateMany.mock.calls[0][0].data).toMatchObject({ awaitingBalanceAt: since, deferredDeadline: deadline });
    expect(awaiting.notifyOwner).not.toHaveBeenCalled();
  });

  it('بند فشل سابقًا (FAILED) أو مورّد فرضه الموظف: السلوك السابق، بلا تعليم', async () => {
    prisma.orderItem.findUnique.mockResolvedValue(item({ status: 'FAILED' }));
    const spy = jest.spyOn(engine as any, 'claim').mockResolvedValue(null);
    await engine.fulfilItem('item-1');
    await engine.fulfilItem('item-1', 'prov-be');
    expect(spy).toHaveBeenCalledTimes(2);
    expect(awaiting.notifyOwner).not.toHaveBeenCalled();
  });

  it('الإعداد مطفأ: بند لم يُبع مؤجَّلًا يسلك السلوك السابق؛ والمبيع مؤجَّلًا ينتظر دائمًا', async () => {
    settings.settings.mockResolvedValue(readDeferred({ enabled: false }));
    prisma.orderItem.findUnique.mockResolvedValue(item({ deferred: false }));
    const spy = jest.spyOn(engine as any, 'claim').mockResolvedValue(null);
    await engine.fulfilItem('item-1');
    expect(spy).toHaveBeenCalledTimes(1);
    prisma.orderItem.findUnique.mockResolvedValue(item({ deferred: true }));
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ error: 'awaiting_balance' });
  });

  it('مورّد مموّل الآن: لا تعليم، يمضي إلى الشراء العادي', async () => {
    registry.candidatesFor.mockResolvedValue([{ ...poor()[0], provider: { ...poor()[0].provider, balance: 50 } }]);
    const spy = jest.spyOn(engine as any, 'claim').mockResolvedValue(null);
    await engine.fulfilItem('item-1');
    expect(spy).toHaveBeenCalled();
    expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
  });

  it('طلب مفتوح عند مورّد: لا تعليم (يُسأل المورّد نفسه كالمعتاد)', async () => {
    prisma.providerCall.findFirst.mockResolvedValue({ providerId: 'prov-be', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: {} });
    const spy = jest.spyOn(engine as any, 'claim').mockResolvedValue(null);
    await engine.fulfilItem('item-1');
    expect(spy).toHaveBeenCalled();
  });

  it('حجز الشراء يستثني البند الذي بدأ استرجاعه التلقائي', async () => {
    registry.candidatesFor.mockResolvedValue([{ ...poor()[0], provider: { ...poor()[0].provider, balance: 50 } }]);
    prisma.orderItem.findUnique.mockResolvedValueOnce(item()).mockResolvedValueOnce({ orderId: 'o-1' });
    prisma.orderItem.updateMany.mockResolvedValue({ count: 0 });
    await expect(engine.fulfilItem('item-1')).resolves.toEqual({ status: 'PROCESSING' });
    expect(prisma.orderItem.updateMany.mock.calls[0][0].where).toMatchObject({ deferredRefundId: null });
  });
});

describe('بانتظار الرصيد: المبلغ الناقص والإشعار', () => {
  it('الناقص = مجموع حدود الشراء − الرصيد، مقرّبًا لأعلى إلى دولار كامل', () => {
    expect(shortfall(45, 5)).toBe(40);
    expect(shortfall(45.2, 5)).toBe(41);
    expect(shortfall(10, 20)).toBe(0);
    expect(shortfall(9.5, null)).toBe(10);
    expect(shortfall(40, 0)).toBe(40);
  });

  it('المورّد المختار: الأرخص، ثم الأعلى أولوية', () => {
    expect(chooseSupplier([{ providerCost: '9', priority: 0, id: 'a' }, { providerCost: '8.5', priority: 2, id: 'b' }])?.id).toBe('b');
    expect(chooseSupplier([{ providerCost: '9', priority: 1, id: 'a' }, { providerCost: '9', priority: 0, id: 'b' }])?.id).toBe('b');
    expect(chooseSupplier([])).toBeNull();
  });

  const setup = () => {
    const now = new Date('2026-12-19T10:08:00Z');
    const order = { orderNumber: 'PT-1', fxRate: D(1), fxMarkup: null, wholesaleMinMarginPercent: null };
    const prisma: any = {
      orderItem: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'i1', orderId: 'o1', productId: 'p1', productNameAr: 'أ', quantity: 2, unitPrice: D(12), lineTotal: D(24), deferredDeadline: new Date('2026-12-19T11:00:00Z'), awaitingBalanceAt: now, order },
          { id: 'i2', orderId: 'o2', productId: 'p2', productNameAr: 'ب', quantity: 1, unitPrice: D(21), lineTotal: D(21), deferredDeadline: new Date('2026-12-19T11:30:00Z'), awaitingBalanceAt: now, order },
        ]),
      },
      productProvider: {
        findMany: jest.fn().mockResolvedValue([
          { productId: 'p1', providerId: 'be', providerCost: D(10), priority: 0, provider: { id: 'be', code: 'bulkepin', name: 'Bulk Epin', balance: D(5), balanceCurrency: 'USD', balanceAt: now } },
          { productId: 'p1', providerId: 'fz', providerCost: D(11), priority: 1, provider: { id: 'fz', code: 'fazercards', name: 'FazerCards', balance: D(0), balanceCurrency: 'USD', balanceAt: now } },
          { productId: 'p2', providerId: 'be', providerCost: D(20), priority: 0, provider: { id: 'be', code: 'bulkepin', name: 'Bulk Epin', balance: D(5), balanceCurrency: 'USD', balanceAt: now } },
        ]),
      },
      staffNotification: { findMany: jest.fn().mockResolvedValue([]) },
      refund: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
    return { now, prisma, staff, service: new DeferredAwaitingService(prisma, staff as any) };
  };

  it('يجمّع البنود على الأرخص ويحسب المطلوب: 2×10 + 20 − 5 = 35$، وقيمة البيع 45$', async () => {
    const { now, service } = setup();
    const [b] = await service.batches(now.getTime());
    expect(b).toMatchObject({ providerId: 'be', code: 'bulkepin', balanceUsd: 5, needUsd: 40, saleUsd: 45, shortUsd: 35 });
    expect(b.items.map((i) => i.id)).toEqual(['i1', 'i2']);
    expect(b.items.every((i) => !i.fundedNow)).toBe(true);
  });

  it('«قابل للتسليم» تراكميًا: رصيد يكفي بندًا واحدًا لا يجعل البندين قابلين', async () => {
    const { now, prisma, service } = setup();
    // رصيد Bulk Epin 25: يكفي i1 (2×10=20) ولا يبقى ما يكفي i2 (20)
    for (const l of await prisma.productProvider.findMany()) if (l.providerId === 'be') l.provider.balance = D(25);
    const items = (await service.batches(now.getTime())).flatMap((b) => b.items);
    expect(items.map((i) => [i.id, i.fundedNow])).toEqual([['i1', true], ['i2', false]]);
  });

  it('استرجاع يدوي غير مربوط بالبند في الطلب: البند للموظف (لا تسليم ولا مبلغ ناقص)', async () => {
    const { now, prisma, service } = setup();
    prisma.refund.findMany.mockResolvedValue([{ id: 'r1', orderId: 'o2' }]);
    const [b] = await service.batches(now.getTime());
    const i2 = b.items.find((i) => i.id === 'i2')!;
    expect(i2).toMatchObject({ staffRefund: true, fundedNow: false, needUsd: 0 });
    expect(b.needUsd).toBe(20);
  });

  it('إشعار عاجل واحد بمفتاح المورّد، بالمبلغ والدقائق المتبقية', async () => {
    const { now, staff, service } = setup();
    await service.notifyOwner('i1', now.getTime());
    expect(staff.notify).toHaveBeenCalledTimes(1);
    expect(staff.notify.mock.calls[0][0]).toMatchObject({
      type: 'deferred.awaiting_balance',
      priority: 'URGENT',
      dedupeKey: 'deferred.awaiting_balance:be',
      title: 'طلبات بانتظار الرصيد: 45$ — اشحن Bulk Epin بـ 35$ على الأقل خلال 52 دقيقة',
    });
    // بند في دفعة أخرى لا يعيد إشعار هذه
    await service.notifyOwner('other', now.getTime());
    expect(staff.notify).toHaveBeenCalledTimes(1);
  });

  it('يغلق إشعار المورّد الذي لم تبقَ له بنود تنتظر شحنًا', async () => {
    const { prisma, staff, service } = setup();
    prisma.staffNotification.findMany.mockResolvedValue([{ dedupeKey: 'deferred.awaiting_balance:be' }, { dedupeKey: 'deferred.awaiting_balance:gone' }]);
    await service.resolveCleared([{ providerId: 'be', shortUsd: 35 } as any]);
    expect(staff.resolve).toHaveBeenCalledTimes(1);
    expect(staff.resolve).toHaveBeenCalledWith('deferred.awaiting_balance:gone');
  });
});

describe('DeferredDeliveryService.refundItem: خاسر السباق', () => {
  it('«Refund amount must be positive» (سبقه استرجاع استنفد الطلب) = تخطٍّ، بلا تنبيه «تعذّر»', async () => {
    const { DeferredDeliveryService } = await import('../../src/modules/deferred/deferred-delivery.service');
    const prisma: any = {
      orderItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'i1', orderId: 'o1', lineTotal: D(10), deferredDeadline: new Date(Date.now() - 1000), productNameAr: 'أ',
          order: { total: D(10), subtotal: D(10), currency: 'USD', orderNumber: 'PT-1', items: [{ id: 'i1', status: 'PENDING' }], payments: [{ gateway: 'WALLET' }] },
        }),
      },
    };
    const refunds = { request: jest.fn().mockRejectedValue(new BadRequestException('Refund amount must be positive')) };
    const staff = { notify: jest.fn() };
    const service = new DeferredDeliveryService(prisma, {} as any, refunds as any, {} as any, {} as any, {} as any, {} as any, staff as any);
    await expect(service.refundItem('i1', { actorId: null, force: false })).resolves.toBe('skipped');
    expect(staff.notify).not.toHaveBeenCalled();
    // وعطل حقيقي يبقى خطأً بتنبيه واحد
    refunds.request.mockRejectedValue(new Error('db down'));
    await expect(service.refundItem('i1', { actorId: null, force: false })).resolves.toBe('error');
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'deferred.refund_failed', dedupeKey: 'deferred.refund_failed:i1' }));
  });
});
