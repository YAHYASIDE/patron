import { NotFoundException } from '@nestjs/common';
import { followDecision, marginOf, marginPrices, type FollowContext, type FollowProduct } from '../../src/modules/providers/price-follow';
import { ProductsService } from '../../src/modules/catalog/products.service';
import { followPlan } from '../../src/modules/providers/supplier-topups';

const ctx: FollowContext = { rates: new Map([['USD', 1], ['MRU', 39.8]]), steps: new Map([['MRU', 1]]), minMarginPercent: 5 };
const product = (o: Partial<FollowProduct> = {}): FollowProduct => ({
  sellPrice: 11, discountPercent: null, fixed: [], lastCost: 10, providerCost: 10.3, locked: false, lockedStop: false, oldFreeze: false, ...o,
});

describe('per-product margin (owner, 19 Dec 2026)', () => {
  it('reads only a sane override', () => {
    expect(marginOf({ marginPercent: 15 })).toBe(15);
    expect(marginOf({ marginPercent: '20' })).toBe(20);
    expect(marginOf({ marginPercent: 0 })).toBeNull();
    expect(marginOf({ marginPercent: 900 })).toBeNull();
    expect(marginOf(null)).toBeNull();
  });

  it('prices at cost × (1 + margin) after discount, rounding up (USD cent, MRU whole), up or down', () => {
    const fixed = [{ id: 'mru', currencyCode: 'MRU', sellPrice: 400 }];
    const up = marginPrices({ discountPercent: null, fixed }, 10, 20, ctx.rates, ctx.steps);
    expect(up.sellPrice).toBe(12);
    expect(up.fixed).toEqual([{ id: 'mru', currencyCode: 'MRU', from: 400, to: 478 }]);
    const down = marginPrices({ discountPercent: 10, fixed: [] }, 10, 5, ctx.rates, ctx.steps);
    expect(down.sellPrice).toBe(11.67);
  });

  it('a cost rise follows the override, not the previous margin', () => {
    const d = followDecision(product({ marginPercent: 20 }), 11, ctx);
    expect(d.action).toBe('raise');
    expect(d.sellPrice).toBe(13.2);
    // دون هامش محدد: الربح السابق (10%)
    expect(followDecision(product(), 11, ctx).sellPrice).toBe(12.1);
  });

  it('a margin below the override is lifted even without a cost change (reason margin); never lowered', () => {
    const d = followDecision(product({ marginPercent: 25 }), 10, ctx);
    expect(d).toMatchObject({ action: 'raise', reason: 'margin', sellPrice: 12.5 });
    const above = followDecision(product({ sellPrice: 20, marginPercent: 25 }), 10, ctx);
    expect(above.action).toBe('ok');
    expect(above.sellPrice).toBe(20);
  });

  it('a locked price never moves for the override', () => {
    expect(followDecision(product({ marginPercent: 50, locked: true }), 10.5, ctx).sellPrice).toBe(11);
  });

  it('the top-ups nightly follow uses the product override', () => {
    const plan = followPlan({
      id: 'p1', sku: 'BF-TU-AAAAAAAAAA', sellPrice: 1.1, costPrice: 1, discountPercent: null, metadata: { marginPercent: 30 }, fixed: [],
      links: [{ id: 'l1', providerId: 'be', providerSku: 'topups:a:b', providerCost: 1.03, isActive: true }],
    }, new Map([['be|topups:a:b', { inStock: true, price: 1 }]]), new Set(['be']), ctx);
    expect(plan.kind === 'follow' && plan.decision.sellPrice).toBe(1.3);
  });
});

describe('ProductsService.setMargin', () => {
  let prisma: any;
  let service: ProductsService;
  const row = (o: Record<string, unknown> = {}) => ({
    id: 'p1', sellPrice: 11, costPrice: 10, discountPercent: null, metadata: {}, prices: [{ id: 'mru', currencyCode: 'MRU', sellPrice: 440 }], ...o,
  });

  beforeEach(() => {
    prisma = {
      product: { findFirst: jest.fn().mockResolvedValue(row()) },
      productPrice: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      fxRate: { findMany: jest.fn().mockResolvedValue([{ quoteCurrency: 'MRU', rate: { gt: () => true, toString: () => '39.8' } }]) },
      currency: { findMany: jest.fn().mockResolvedValue([{ code: 'MRU', roundingStep: null, decimals: 2 }]) },
    };
    prisma.$transaction = jest.fn((fn: (tx: unknown) => unknown) => fn(prisma));
    service = new ProductsService(prisma, {} as any);
  });

  it('stores the margin and reprices USD and fixed prices at once, audited', async () => {
    const res = await service.setMargin('p1', 20, 'owner');
    expect(res).toMatchObject({ marginPercent: 20, repriced: true, sellPrice: 12 });
    const sqls = prisma.$executeRaw.mock.calls.map((c: any[]) => c[0].join('?'));
    expect(sqls[0]).toContain('jsonb_build_object');
    expect(prisma.$executeRaw.mock.calls[1]).toContain(12);
    expect(sqls[1]).toContain(`NOT (COALESCE(metadata, '{}'::jsonb) ? 'priceLocked')`);
    expect(prisma.productPrice.updateMany).toHaveBeenCalledWith({ where: { id: 'mru', isActive: true }, data: { sellPrice: 478 } });
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'catalog.product.margin' }) }));
  });

  it('a locked price keeps its price; the margin is still stored and the reason says so', async () => {
    prisma.product.findFirst.mockResolvedValue(row({ metadata: { priceLocked: { at: 'x', by: null } } }));
    const res = await service.setMargin('p1', 30, 'owner');
    expect(res).toMatchObject({ marginPercent: 30, repriced: false, reason: 'locked', sellPrice: 11 });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(prisma.productPrice.updateMany).not.toHaveBeenCalled();
  });

  it('locked in the meantime (guarded update touched nothing): no price change', async () => {
    prisma.$executeRaw.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const res = await service.setMargin('p1', 30, 'owner');
    expect(res).toMatchObject({ repriced: false, reason: 'locked' });
    expect(prisma.productPrice.updateMany).not.toHaveBeenCalled();
  });

  it('unknown cost or reset to default: stored without repricing', async () => {
    prisma.product.findFirst.mockResolvedValue(row({ costPrice: null }));
    expect(await service.setMargin('p1', 15, 'owner')).toMatchObject({ repriced: false, reason: 'no_cost' });
    prisma.product.findFirst.mockResolvedValue(row({ metadata: { marginPercent: 15 } }));
    const res = await service.setMargin('p1', null, 'owner');
    expect(res).toMatchObject({ marginPercent: null, repriced: false, reason: 'default', defaultMarginPercent: 10 });
    expect(prisma.$executeRaw.mock.calls.at(-1)[0].join('?')).toContain(`- `);
  });

  it('unknown product → 404', async () => {
    prisma.product.findFirst.mockResolvedValue(null);
    await expect(service.setMargin('x', 10, 'owner')).rejects.toBeInstanceOf(NotFoundException);
  });
});
