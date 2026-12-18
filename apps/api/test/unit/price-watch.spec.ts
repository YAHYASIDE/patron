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
  const link = (id: string, cost: string, sell: string, providerCost: string, metadata: object = { guide: 1 }, isActive = true, prices: object[] = []) => ({
    id: `link-${id}`, providerSku: id, providerCost: new Prisma.Decimal(providerCost),
    product: {
      id: `p-${id}`, sku: `SKU-${id}`, nameAr: `منتج ${id}`, sellPrice: new Prisma.Decimal(sell), costPrice: new Prisma.Decimal(cost),
      currency: 'USD', discountPercent: null, metadata, isActive, prices,
    },
  });
  const locked = { priceLocked: { at: '2026-12-18T00:00:00Z', by: 'owner' } };

  beforeEach(() => {
    prisma = {
      systemSetting: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
      provider: { findMany: jest.fn().mockResolvedValue([{ id: 'prov-1', code: 'gamesdrop' }]) },
      currency: { findMany: jest.fn().mockResolvedValue([{ code: 'MRU', roundingStep: new Prisma.Decimal(1), decimals: 2 }]) },
      productProvider: {
        findMany: jest.fn().mockResolvedValue([
          link('1', '10', '11', '10.3'), // السعر نفسه
          link('2', '10', '11', '10.3', { guide: 1 }, true, [{ id: 'mru-2', currencyCode: 'MRU', sellPrice: new Prisma.Decimal(440) }]), // ارتفع 20%
          link('3', '10', '11', '10.3', locked), // مجمّد وبلغت التكلفة سعر البيع
          link('4', '10', '11', '10.3'), // انخفض
          link('5', '10', '11', '10.3'), // نفد
          link('6', '10.6', '11', '10.3', { autoFrozen: { at: 'x' } }, false), // أخفته القاعدة القديمة
          link('7', '11.5', '11', '10.3', { ...locked, lockedStop: { at: 'x' } }, false), // مجمّد وموقوف ونزلت التكلفة
        ]),
        update: jest.fn(),
      },
      product: { update: jest.fn() },
      productPrice: { update: jest.fn() },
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
    expect(res).toMatchObject({ checked: 7, raised: 2, restored: 1, dropped: 1, stopped: 1, resumed: 1, unavailable: 1, errors: 0 });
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

  it('never hides a product because its price rose, unless the owner locked its price', async () => {
    await service.run('schedule');
    for (const [arg] of prisma.product.update.mock.calls) if (arg.where.id !== 'p-3') expect(arg.data.isActive).not.toBe(false);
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
    expect(await service.run('manual', 'owner')).toMatchObject({ checked: 7 });
  });
});
