import { Prisma } from '@prisma/client';

import { readSettings, watchDecision } from '../../src/modules/providers/price-watch';
import { PriceWatchService, PRICE_WATCH_LAST_KEY } from '../../src/modules/providers/price-watch.service';
import { GamesDropAdapter } from '../../src/modules/providers/adapters/gamesdrop.adapter';

describe('الفحص اليومي لأسعار المورّد: القرار', () => {
  const ctx = { rates: new Map([['USD', 1]]), steps: new Map<string, number>(), minMarginPercent: 5 };
  const base = {
    sellPrice: 11, discountPercent: null, fixed: [], lastCost: 10, providerCost: 10.3, locked: false, lockedStop: false, oldFreeze: false, currency: 'USD',
  };
  const ok = (price: number, currency = 'USD') => ({ ok: true as const, price, currency });

  it('same price: nothing to do', () => {
    expect(watchDecision(base, ok(10), ctx)).toMatchObject({ action: 'ok', cost: 10, rose: false, marginPercent: 10, newProviderCost: null });
  });

  it('rounding noise is not a rise', () => {
    expect(watchDecision(base, ok(10.004), ctx)).toMatchObject({ action: 'ok', rose: false });
  });

  it('a rise raises the selling price to keep the margin, never freezes', () => {
    expect(watchDecision(base, ok(10.6), ctx)).toMatchObject({ action: 'raise', rose: true, sellPrice: 11.66, deactivate: false });
    expect(watchDecision(base, ok(12), ctx)).toMatchObject({ action: 'raise', sellPrice: 13.2, deactivate: false });
  });

  it('locked: a cost at the selling price stops the product', () => {
    expect(watchDecision({ ...base, locked: true }, ok(11), ctx)).toMatchObject({ action: 'stop', deactivate: true });
  });

  it('unavailable offers and other currencies are skipped', () => {
    expect(watchDecision(base, { ok: false, reason: 'out_of_stock' }, ctx)).toEqual({ action: 'skip', reason: 'out_of_stock' });
    expect(watchDecision(base, ok(10, 'EUR'), ctx)).toEqual({ action: 'skip', reason: 'currency' });
    expect(watchDecision({ ...base, currency: 'MRU' }, ok(10), ctx)).toEqual({ action: 'skip', reason: 'currency' });
  });

  it('settings fall back to on with a 5% minimum', () => {
    expect(readSettings(null)).toEqual({ enabled: true, minMarginPercent: 5 });
    expect(readSettings({ enabled: false, minMarginPercent: 8 })).toEqual({ enabled: false, minMarginPercent: 8 });
    expect(readSettings({ minMarginPercent: -1 })).toEqual({ enabled: true, minMarginPercent: 5 });
  });
});

describe('PriceWatchService', () => {
  let prisma: any;
  let registry: any;
  let setup: any;
  let staff: any;
  let service: PriceWatchService;
  const adapter = Object.create(GamesDropAdapter.prototype);
  const link = (id: string, cost: string, sell: string, providerCost: string, metadata: object = { guide: 1 }, isActive = true, prices: object[] = []): any => ({
    id: `link-${id}`, providerSku: id, providerCost: new Prisma.Decimal(providerCost),
    product: {
      id: `p-${id}`, sku: `SKU-${id}`, nameAr: `منتج ${id}`, sellPrice: new Prisma.Decimal(sell), costPrice: new Prisma.Decimal(cost),
      currency: 'USD', discountPercent: null, metadata, isActive, prices,
    },
  });
  const locked = { priceLocked: { at: '2026-12-18T00:00:00Z', by: 'owner' } };

  /** يغيّر الاختبار الصف «الحالي» ليحاكي تعديل المالك أثناء الفحص. */
  let edits: Record<string, any>;
  let rows: any[];
  const current = (id: string) => {
    const l = rows.find((r) => r.product.id === id);
    return l ? { ...l.product, ...(edits[id] ?? {}) } : null;
  };

  beforeEach(() => {
    edits = {};
    rows = [
      link('1', '10', '11', '10.3'), // السعر نفسه
      link('2', '10', '11', '10.3', { guide: 1 }, true, [{ id: 'mru-2', currencyCode: 'MRU', sellPrice: new Prisma.Decimal(440) }]), // ارتفع 20%
      link('3', '10', '11', '10.3', locked), // مجمّد وبلغت التكلفة سعر البيع
      link('4', '10', '11', '10.3'), // انخفض
      link('5', '10', '11', '10.3'), // نفد
      link('6', '10.6', '11', '10.3', { autoFrozen: { at: 'x' } }, false), // أخفته القاعدة القديمة
      link('7', '11.5', '11', '10.3', { ...locked, lockedStop: { at: 'x' } }, false), // مجمّد وموقوف ونزلت التكلفة
      link('8', '10', '11', '10.3'), // قفز سعره 4 أضعاف
    ];
    prisma = {
      systemSetting: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
      provider: { findMany: jest.fn().mockResolvedValue([{ id: 'prov-1', code: 'gamesdrop' }]) },
      currency: { findMany: jest.fn().mockResolvedValue([{ code: 'MRU', roundingStep: new Prisma.Decimal(1), decimals: 2 }]) },
      productProvider: { findMany: jest.fn(() => Promise.resolve(rows)), update: jest.fn() },
      product: { update: jest.fn() },
      productPrice: {
        update: jest.fn(),
        // الأسعار الثابتة الحالية داخل المعاملة: كما قُرئت ما لم يغيّرها الاختبار
        findMany: jest.fn(({ where }: any) => Promise.resolve(current(where.productId).prices)),
      },
      // الصف الحالي داخل المعاملة (SELECT … FOR UPDATE)
      $queryRaw: jest.fn((_s: unknown, id: string) => {
        const row = current(id);
        return Promise.resolve(row ? [{ sellPrice: row.sellPrice, costPrice: row.costPrice, metadata: row.metadata, isActive: row.isActive, deletedAt: row.deletedAt ?? null }] : []);
      }),
      auditLog: { create: jest.fn() },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    registry = { credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {}, code: 'gamesdrop' }) };
    const prices: Record<string, unknown> = {
      '1': { ok: true, price: 10, currency: 'USD' },
      '2': { ok: true, price: 12, currency: 'USD' },
      '3': { ok: true, price: 11, currency: 'USD' },
      '4': { ok: true, price: 9, currency: 'USD' },
      '5': { ok: false, reason: 'out_of_stock' },
      '6': { ok: true, price: 10.6, currency: 'USD' },
      '7': { ok: true, price: 10, currency: 'USD' },
      '8': { ok: true, price: 40, currency: 'USD' },
    };
    setup = {
      usdRates: jest.fn().mockResolvedValue(new Map([['USD', 1], ['MRU', 40]])),
      quoteWithRetry: jest.fn((_a: unknown, _c: unknown, sku: string) => Promise.resolve({ offer: prices[sku], detail: null })),
    };
    staff = { notify: jest.fn(), resolve: jest.fn() };
    service = new PriceWatchService(prisma, registry, setup, staff);
  });

  const productUpdate = (id: string) => prisma.product.update.mock.calls.find(([a]: any[]) => a.where.id === id)?.[0];

  it('checks automatic-purchase products that are shown or were stopped by a price rule, never those the owner hid', async () => {
    const res = await service.run('schedule');
    const where = prisma.productProvider.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ isActive: true, product: { deletedAt: null, delivery: 'AUTO_PROVIDER' } });
    expect(where.product.OR).toEqual([
      { isActive: true },
      { metadata: { path: ['autoFrozen'], not: Prisma.AnyNull } },
      { metadata: { path: ['lockedStop'], not: Prisma.AnyNull } },
    ]);
    expect(res).toMatchObject({ checked: 8, raised: 2, restored: 1, dropped: 1, stopped: 1, resumed: 1, jumped: 1, unavailable: 1, stale: 0, errors: 0 });
  });

  it('a rise raises the dollar price and the ouguiya price by the same factor, and tells the owner', async () => {
    await service.run('schedule');
    expect(productUpdate('p-2')).toEqual({ where: { id: 'p-2' }, data: { costPrice: 12, sellPrice: 13.2 } });
    expect(prisma.productPrice.update).toHaveBeenCalledWith({ where: { id: 'mru-2' }, data: { sellPrice: 528 } });
    expect(prisma.productProvider.update).toHaveBeenCalledWith({ where: { id: 'link-2' }, data: { providerCost: 12.36 } });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'product.price_followed', entityId: 'p-2' }) });
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
      type: 'supplier.price_raised', priority: 'NORMAL', dedupeKey: expect.stringMatching(/^supplier\.price_raised:p-2:\d{4}-\d{2}-\d{2}$/),
      body: 'ارتفع سعر المورّد لـ منتج 2 فرُفع سعر البيع من 11.00$ إلى 13.20$ (الأوقية: 440 ← 528). عدّله من صفحة المنتج إن أردت.',
    }));
  });

  it('never hides a product because its price rose, unless the owner locked its price or the jump is too big', async () => {
    await service.run('schedule');
    for (const [arg] of prisma.product.update.mock.calls) if (!['p-3', 'p-8'].includes(arg.where.id)) expect(arg.data.isActive).not.toBe(false);
  });

  it('a jump of more than 3× is not raised: the product stops with an urgent alert and waits for the owner', async () => {
    await service.run('schedule');
    const u = productUpdate('p-8');
    expect(u.data).toMatchObject({ costPrice: 40, isActive: false, metadata: { guide: 1, priceJumpStop: expect.objectContaining({ cost: 40, lastCost: 10 }) } });
    expect(u.data.sellPrice).toBeUndefined();
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.price_jump', priority: 'URGENT', dedupeKey: 'supplier.price_jump:p-8' }));
  });

  it('a product changed during the run is not overwritten: price edit, lock, deletion or fixed price change', async () => {
    edits['p-2'] = { sellPrice: new Prisma.Decimal(9) }; // المالك خفّض السعر بنفسه
    edits['p-6'] = { metadata: { autoFrozen: { at: 'x' }, priceLocked: { at: 'now', by: 'owner' } } }; // جمّده
    edits['p-4'] = { deletedAt: new Date() }; // حذفه
    edits['p-7'] = { prices: [{ id: 'x', currencyCode: 'MRU', sellPrice: new Prisma.Decimal(500) }] }; // أضاف سعرًا ثابتًا
    const res = await service.run('schedule');
    expect(res).toMatchObject({ stale: 4 });
    for (const id of ['p-2', 'p-4', 'p-6', 'p-7']) expect(productUpdate(id)).toBeUndefined();
    expect(prisma.productPrice.update).not.toHaveBeenCalled();
    expect(staff.notify).not.toHaveBeenCalledWith(expect.objectContaining({ entityId: 'p-2' }));
  });

  it('metadata is merged from the row as it is now, not from the snapshot', async () => {
    // علامة جديدة كتبها نظام آخر بعد القراءة الأولى تبقى
    edits['p-3'] = { metadata: { ...locked, note: 'added later' } };
    await service.run('schedule');
    expect(productUpdate('p-3').data.metadata).toMatchObject({ ...locked, note: 'added later', lockedStop: expect.any(Object) });
  });

  it('an exchange-rate drop says so in the notice', async () => {
    rows = [link('9', '10', '11', '10.3', { guide: 1 }, true, [{ id: 'mru-9', currencyCode: 'MRU', sellPrice: new Prisma.Decimal(400) }])];
    setup.usdRates.mockResolvedValue(new Map([['USD', 1], ['MRU', 41]]));
    setup.quoteWithRetry.mockResolvedValue({ offer: { ok: true, price: 10, currency: 'USD' }, detail: null });
    await service.run('schedule');
    expect(prisma.productPrice.update).toHaveBeenCalledWith({ where: { id: 'mru-9' }, data: { sellPrice: 451 } });
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
      type: 'supplier.price_raised', body: expect.stringContaining('بسبب سعر الصرف'),
    }));
  });

  it('locked: the cost reached the selling price, so it stops selling with an urgent alert, price untouched', async () => {
    await service.run('schedule');
    const u = productUpdate('p-3');
    expect(u.data).toMatchObject({ isActive: false, metadata: { ...locked, lockedStop: expect.objectContaining({ cost: 11, sellUsd: 11 }) } });
    expect(u.data.sellPrice).toBeUndefined();
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.locked_stop', priority: 'URGENT', dedupeKey: 'supplier.locked_stop:p-3' }));
  });

  it('locked and stopped: resumes when the cost drops under the selling price', async () => {
    await service.run('schedule');
    expect(productUpdate('p-7')).toEqual({ where: { id: 'p-7' }, data: { costPrice: 10, isActive: true, metadata: locked } });
    expect(staff.resolve).toHaveBeenCalledWith('supplier.locked_stop:p-7');
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.locked_resume', priority: 'NORMAL' }));
  });

  it('a drop changes no selling price: one summary notice for the run', async () => {
    await service.run('schedule');
    expect(productUpdate('p-4')).toEqual({ where: { id: 'p-4' }, data: { costPrice: 9 } });
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.price_dropped', dedupeKey: expect.stringMatching(/^supplier\.price_dropped:\d{4}/) }));
  });

  it('a product hidden by the old rule comes back with a raised price, and one summary notice is sent', async () => {
    await service.run('schedule');
    expect(productUpdate('p-6')).toEqual({ where: { id: 'p-6' }, data: { sellPrice: 11.66, isActive: true, metadata: {} } });
    expect(staff.resolve).toHaveBeenCalledWith('supplier.product_frozen:p-6');
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.price_rule_migrated', data: { count: 1, skus: ['SKU-6'] } }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'providers.price_follow.migrate' }) });
    // لا رسالة «رُفع السعر» منفصلة للمعاد: الملخّص يكفي
    expect(staff.notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.price_raised', entityId: 'p-6' }));
  });

  it('keeps the last run for the dashboard', async () => {
    await service.run('manual', 'owner');
    expect(prisma.systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { key: PRICE_WATCH_LAST_KEY },
      create: expect.objectContaining({ value: expect.objectContaining({ trigger: 'manual', raised: 2, stopped: 1 }) }),
    }));
  });

  it('the schedule does nothing while the owner has switched the watch off; a manual run still checks', async () => {
    prisma.systemSetting.findUnique.mockResolvedValue({ value: { enabled: false, minMarginPercent: 5 } });
    expect(await service.run('schedule')).toEqual({ skipped: 'disabled' });
    expect(setup.quoteWithRetry).not.toHaveBeenCalled();
    expect(await service.run('manual', 'owner')).toMatchObject({ checked: 8 });
  });
});

describe('PriceWatchService: منتج له أكثر من مورّد يتبع أرخصهم', () => {
  const adapter = Object.create(GamesDropAdapter.prototype);
  const locked = { priceLocked: { at: '2026-12-18T00:00:00Z', by: 'owner' } };
  const other = (sku: string, cap: string) => ({
    id: `other-${sku}`, providerId: 'prov-2', providerSku: sku, providerCost: new Prisma.Decimal(cap), provider: { code: 'fazercards' },
  });
  const row = (metadata: object, providers: object[]) => ({
    id: 'link-gd', providerSku: 'gd', providerCost: new Prisma.Decimal('10.3'),
    product: {
      id: 'p-m', sku: 'SKU-M', nameAr: 'منتج متعدد', sellPrice: new Prisma.Decimal('11'), costPrice: new Prisma.Decimal('10'),
      currency: 'USD', discountPercent: null, metadata, isActive: true, prices: [], providers,
    },
  });
  let prisma: any;
  let staff: any;
  let liveQuotes: any;
  let rows: any[];
  const run = async (gd: number, others: Record<string, unknown>) => {
    liveQuotes = { quote: jest.fn((l: { providerSku: string }) => Promise.resolve(others[l.providerSku])) };
    const setup = {
      usdRates: jest.fn().mockResolvedValue(new Map([['USD', 1], ['MRU', 40]])),
      quoteWithRetry: jest.fn().mockResolvedValue({ offer: { ok: true, price: gd, currency: 'USD' }, detail: null }),
    };
    const registry = { credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {}, code: 'gamesdrop' }) };
    const service = new PriceWatchService(prisma, registry as any, setup as any, staff, liveQuotes);
    (service as any).otherQuoteGapMs = 0;
    return service.run('schedule');
  };

  beforeEach(() => {
    staff = { notify: jest.fn(), resolve: jest.fn() };
    prisma = {
      systemSetting: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
      provider: { findMany: jest.fn().mockResolvedValue([{ id: 'prov-1', code: 'gamesdrop' }]) },
      currency: { findMany: jest.fn().mockResolvedValue([]) },
      productProvider: { findMany: jest.fn(() => Promise.resolve(rows)), update: jest.fn() },
      product: { update: jest.fn() },
      productPrice: { update: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn(() => {
        const p = rows[0].product;
        return Promise.resolve([{ sellPrice: p.sellPrice, costPrice: p.costPrice, metadata: p.metadata, isActive: p.isActive, deletedAt: null }]);
      }),
      auditLog: { create: jest.fn() },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
  });

  it('reads only the other active links of active suppliers', async () => {
    rows = [row({}, [])];
    await run(10, {});
    const select = prisma.productProvider.findMany.mock.calls[0][0].select.product.select.providers;
    expect(select.where).toEqual({ isActive: true, providerId: { not: 'prov-1' }, provider: { isActive: true } });
  });

  it('GamesDrop rose but another active link is still at the old cost: no raise, no stop; the GamesDrop limit still follows its own price', async () => {
    rows = [row({}, [other('fz', '10')])];
    const res = await run(10.5, { fz: { ok: true, cost: 10, currency: 'USD' } });
    expect(res).toMatchObject({ raised: 0, stopped: 0, jumped: 0, limitRaised: 1 });
    expect(prisma.product.update).not.toHaveBeenCalled();
    expect(prisma.productProvider.update).toHaveBeenCalledWith({ where: { id: 'link-gd' }, data: { providerCost: 10.82 } });
    expect(staff.notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.price_raised' }));
  });

  it('all links rose: the price is raised following the cheapest of them', async () => {
    rows = [row({}, [other('fz', '12')])];
    const res = await run(12, { fz: { ok: true, cost: 11.5, currency: 'USD' } });
    expect(res).toMatchObject({ raised: 1 });
    expect(prisma.product.update).toHaveBeenCalledWith({ where: { id: 'p-m' }, data: { costPrice: 11.5, sellPrice: 12.65 } });
    expect(prisma.productProvider.update).toHaveBeenCalledWith({ where: { id: 'link-gd' }, data: { providerCost: 12.36 } });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'product.price_followed',
        after: expect.objectContaining({ cost: 11.5, via: { code: 'fazercards', linkId: 'other-fz', cost: 11.5, ownCost: 12 } }),
      }),
    });
  });

  it('no usable other link (none, gone, or above its own limit): the old behaviour, following GamesDrop', async () => {
    for (const [providers, quotes] of [
      [[], {}],
      [[other('fz', '10')], { fz: { ok: false, reason: 'out_of_stock' } }],
      [[other('fz', '10')], { fz: { ok: true, cost: 11, currency: 'USD' } }], // فوق حدّه: المحرّك لن يشتري منه
    ] as Array<[object[], Record<string, unknown>]>) {
      prisma.product.update.mockClear();
      rows = [row({}, providers)];
      await run(12, quotes);
      expect(prisma.product.update).toHaveBeenCalledWith({ where: { id: 'p-m' }, data: { costPrice: 12, sellPrice: 13.2 } });
    }
  });

  it('another link did not answer (timeout, error): no raise and no stop, the product is left for the next run', async () => {
    for (const q of [{ ok: false, reason: 'timeout' }, { ok: false, reason: 'error' }, { ok: false, reason: 'unsupported' }]) {
      prisma.product.update.mockClear();
      for (const [meta, gd] of [[{}, 12], [{}, 40], [locked, 11]] as Array<[object, number]>) {
        rows = [row(meta, [other('fz', '10')])];
        const res = await run(gd, { fz: q });
        expect(res).toMatchObject({ uncertain: 1, raised: 0, stopped: 0, jumped: 0 });
      }
      expect(prisma.product.update).not.toHaveBeenCalled();
      expect(prisma.productProvider.update).not.toHaveBeenCalled();
    }
  });

  it('a 429 (thrown) from the other supplier: skipped, nothing written', async () => {
    rows = [row({}, [other('fz', '10')])];
    liveQuotes = null;
    const res = await (async () => {
      const setup = {
        usdRates: jest.fn().mockResolvedValue(new Map([['USD', 1]])),
        quoteWithRetry: jest.fn().mockResolvedValue({ offer: { ok: true, price: 12, currency: 'USD' }, detail: null }),
      };
      const registry = { credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {}, code: 'gamesdrop' }) };
      const quotes = { quote: jest.fn().mockRejectedValue(Object.assign(new Error('rate_limited'), { status: 429 })) };
      const service = new PriceWatchService(prisma, registry as any, setup as any, staff, quotes as any);
      (service as any).otherQuoteGapMs = 0;
      return service.run('schedule');
    })();
    expect(res).toMatchObject({ uncertain: 1, raised: 0 });
    expect(prisma.product.update).not.toHaveBeenCalled();
    expect(staff.notify).not.toHaveBeenCalled();
  });

  it('sequence: the cheaper link becomes the stored cost, then it times out: GamesDrop is not taken as a rise', async () => {
    rows = [row({}, [other('fz', '10')])];
    // التشغيل يحفظ ما يكتبه في الصف كما تفعل القاعدة
    prisma.product.update.mockImplementation(({ data }: any) => {
      Object.assign(rows[0].product, data.costPrice !== undefined ? { costPrice: new Prisma.Decimal(data.costPrice) } : {});
    });
    await run(11, { fz: { ok: true, cost: 9.5, currency: 'USD' } });
    expect(rows[0].product.costPrice.toNumber()).toBe(9.5);
    prisma.product.update.mockClear();
    const res = await run(11, { fz: { ok: false, reason: 'timeout' } });
    expect(res).toMatchObject({ uncertain: 1, raised: 0, stopped: 0 });
    expect(prisma.product.update).not.toHaveBeenCalled();
    // ثم أجاب: لا رفع ما دام أرخص
    const again = await run(11, { fz: { ok: true, cost: 9.5, currency: 'USD' } });
    expect(again).toMatchObject({ uncertain: 0, raised: 0 });
  });

  it('other link quotes go one at a time per supplier, spaced apart', async () => {
    rows = [row({}, [other('fz', '10')]), { ...row({}, [other('fz2', '10')]), id: 'link-gd2', providerSku: 'gd2' }];
    rows[1].product = { ...rows[1].product, id: 'p-m2', sku: 'SKU-M2' };
    const times: number[] = [];
    let open = 0;
    let maxOpen = 0;
    const quotes = {
      quote: jest.fn(async () => {
        open++; maxOpen = Math.max(maxOpen, open); times.push(Date.now());
        await new Promise((r) => setTimeout(r, 5));
        open--;
        return { ok: true, cost: 10, currency: 'USD' };
      }),
    };
    const setup = {
      usdRates: jest.fn().mockResolvedValue(new Map([['USD', 1]])),
      quoteWithRetry: jest.fn().mockResolvedValue({ offer: { ok: true, price: 10, currency: 'USD' }, detail: null }),
    };
    const registry = { credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {}, code: 'gamesdrop' }) };
    const service = new PriceWatchService(prisma, registry as any, setup as any, staff, quotes as any);
    (service as any).otherQuoteGapMs = 60;
    await service.run('schedule');
    expect(quotes.quote).toHaveBeenCalledTimes(2);
    expect(maxOpen).toBe(1);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(60);
  });

  it('locked: GamesDrop reached the selling price but another link is cheaper, so the product does not stop', async () => {
    rows = [row(locked, [other('fz', '10')])];
    const res = await run(11, { fz: { ok: true, cost: 10, currency: 'USD' } });
    expect(res).toMatchObject({ stopped: 0, raised: 0 });
    expect(prisma.product.update).not.toHaveBeenCalled();
    expect(staff.notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.locked_stop' }));
  });

  it('locked: every link reached the selling price, so it stops using the cheapest cost', async () => {
    rows = [row(locked, [other('fz', '12')])];
    const res = await run(12, { fz: { ok: true, cost: 11.2, currency: 'USD' } });
    expect(res).toMatchObject({ stopped: 1 });
    expect(prisma.product.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ costPrice: 11.2, isActive: false, metadata: expect.objectContaining({ lockedStop: expect.objectContaining({ cost: 11.2 }) }) }),
    }));
  });
});
