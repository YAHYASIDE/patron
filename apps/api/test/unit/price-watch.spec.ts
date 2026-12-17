import { Prisma } from '@prisma/client';

import { readSettings, watchDecision } from '../../src/modules/providers/price-watch';
import { PriceWatchService, PRICE_WATCH_LAST_KEY } from '../../src/modules/providers/price-watch.service';
import { GamesDropAdapter } from '../../src/modules/providers/adapters/gamesdrop.adapter';

describe('الفحص اليومي لأسعار المورّد: القرار', () => {
  const base = { lastCost: 10, maxCost: 10.3, lowestSellUsd: 11, productCurrency: 'USD', minMarginPercent: 5 };
  const ok = (price: number, currency = 'USD') => ({ ok: true as const, price, currency });

  it('same price: nothing to do', () => {
    expect(watchDecision(base, ok(10))).toEqual({ action: 'ok', price: 10, rose: false, marginPercent: 10 });
  });

  it('a small rise within the most we pay: alert only, prices untouched', () => {
    expect(watchDecision(base, ok(10.2))).toMatchObject({ action: 'ok', rose: true });
  });

  it('rounding noise is not a rise', () => {
    expect(watchDecision(base, ok(10.004)).action === 'ok' && watchDecision(base, ok(10.004))).toMatchObject({ rose: false });
  });

  it('a rise past the most we pay with the margin still fine raises only the buying limit', () => {
    expect(watchDecision({ ...base, lowestSellUsd: 12 }, ok(10.6))).toMatchObject({ action: 'raise_limit', rose: true, newMaxCost: 10.92 });
  });

  it('a margin below the owner\'s minimum freezes the product', () => {
    expect(watchDecision(base, ok(10.6))).toMatchObject({ action: 'freeze', rose: true, marginPercent: 3.77 });
  });

  it('a loss freezes too', () => {
    expect(watchDecision(base, ok(12))).toMatchObject({ action: 'freeze' });
  });

  it('unavailable offers and other currencies are skipped', () => {
    expect(watchDecision(base, { ok: false, reason: 'out_of_stock' })).toEqual({ action: 'skip', reason: 'out_of_stock' });
    expect(watchDecision(base, ok(10, 'EUR'))).toEqual({ action: 'skip', reason: 'currency' });
    expect(watchDecision({ ...base, productCurrency: 'MRU' }, ok(10))).toEqual({ action: 'skip', reason: 'currency' });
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
  const link = (id: string, cost: string, sell: string, providerCost: string) => ({
    id: `link-${id}`, providerSku: id, providerCost: new Prisma.Decimal(providerCost),
    product: {
      id: `p-${id}`, sku: `SKU-${id}`, nameAr: `منتج ${id}`, sellPrice: new Prisma.Decimal(sell), costPrice: new Prisma.Decimal(cost),
      currency: 'USD', discountPercent: null, metadata: { guide: 1 }, prices: [],
    },
  });

  beforeEach(() => {
    prisma = {
      systemSetting: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
      provider: { findMany: jest.fn().mockResolvedValue([{ id: 'prov-1', code: 'gamesdrop' }]) },
      productProvider: {
        findMany: jest.fn().mockResolvedValue([
          link('1', '10', '11', '10.3'), // السعر نفسه
          link('2', '10', '11', '10.3'), // زاد قليلًا
          link('3', '10', '11', '10.3'), // ربحه صار أقل من 5%
          link('4', '10', '12', '10.3'), // فوق أقصى تكلفة والربح كافٍ
          link('5', '10', '11', '10.3'), // نفد
        ]),
        update: jest.fn(),
      },
      product: { update: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    registry = { credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {}, code: 'gamesdrop' }) };
    const prices: Record<string, unknown> = {
      '1': { ok: true, price: 10, currency: 'USD' },
      '2': { ok: true, price: 10.2, currency: 'USD' },
      '3': { ok: true, price: 10.6, currency: 'USD' },
      '4': { ok: true, price: 10.6, currency: 'USD' },
      '5': { ok: false, reason: 'out_of_stock' },
    };
    setup = {
      usdRates: jest.fn().mockResolvedValue(new Map([['USD', 1]])),
      quoteWithRetry: jest.fn((_a: unknown, _c: unknown, sku: string) => Promise.resolve({ offer: prices[sku], detail: null })),
    };
    staff = { notify: jest.fn() };
    service = new PriceWatchService(prisma, registry, setup, staff);
  });

  it('checks only products sold by automatic purchase, and never changes a selling price', async () => {
    const res = await service.run('schedule');
    expect(prisma.productProvider.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ isActive: true, product: { deletedAt: null, isActive: true, delivery: 'AUTO_PROVIDER', NOT: { category: { slug: { in: ['pc-keys', 'intl-cards'] } } } } }),
    }));
    expect(res).toMatchObject({ checked: 5, ok: 2, rose: 2, frozen: 1, limitRaised: 1, unavailable: 1, errors: 0 });
    for (const [arg] of prisma.product.update.mock.calls) expect(arg.data.sellPrice).toBeUndefined();
  });

  it('freezes a product whose margin fell below the minimum: hidden, marked, urgent notice', async () => {
    await service.run('schedule');
    expect(prisma.product.update).toHaveBeenCalledWith({
      where: { id: 'p-3' },
      data: {
        isActive: false, costPrice: 10.6,
        metadata: { guide: 1, autoFrozen: expect.objectContaining({ supplierPrice: 10.6, sellUsd: 11, minMarginPercent: 5 }) },
      },
    });
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
      type: 'supplier.product_frozen', priority: 'URGENT', dedupeKey: 'supplier.product_frozen:p-3',
    }));
  });

  it('alerts on a rise and records the new supplier price as the cost', async () => {
    await service.run('schedule');
    expect(prisma.product.update).toHaveBeenCalledWith({ where: { id: 'p-2' }, data: { costPrice: 10.2 } });
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.price_rose', dedupeKey: 'supplier.price_rose:p-2' }));
  });

  it('raises only the buying limit when the margin is still fine', async () => {
    await service.run('schedule');
    expect(prisma.productProvider.update).toHaveBeenCalledWith({ where: { id: 'link-4' }, data: { providerCost: 10.92 } });
  });

  it('keeps the last run for the dashboard', async () => {
    await service.run('manual', 'owner');
    expect(prisma.systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { key: PRICE_WATCH_LAST_KEY },
      create: expect.objectContaining({ value: expect.objectContaining({ trigger: 'manual', frozen: 1 }) }),
    }));
  });

  it('the schedule does nothing while the owner has switched the watch off; a manual run still checks', async () => {
    prisma.systemSetting.findUnique.mockResolvedValue({ value: { enabled: false, minMarginPercent: 5 } });
    expect(await service.run('schedule')).toEqual({ skipped: 'disabled' });
    expect(setup.quoteWithRetry).not.toHaveBeenCalled();
    expect(await service.run('manual', 'owner')).toMatchObject({ checked: 5 });
  });

  it('uses the owner\'s minimum margin', async () => {
    prisma.systemSetting.findUnique.mockResolvedValue({ value: { enabled: true, minMarginPercent: 2 } });
    expect(await service.run('schedule')).toMatchObject({ frozen: 0 });
  });
});
