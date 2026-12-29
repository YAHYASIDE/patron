import { Prisma } from '@prisma/client';

import { readWholesale, roundUp, wholesaleCostBase, wholesaleUnitPrice, WHOLESALE_DEFAULTS } from '../../src/modules/catalog/wholesale';
import { purchaseCap } from '../../src/modules/providers/provider-engine.service';
import { WholesaleService } from '../../src/modules/catalog/wholesale.service';

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const USD = { decimals: 2, roundingMode: 'HALF_UP', roundingStep: null };
const MRU = { decimals: 2, roundingMode: 'HALF_UP', roundingStep: D(1) };

const base = {
  retailAmount: D(12),
  unitCostBase: D(10),
  marginPercent: 5,
  minMarginPercent: 1,
  rate: D(1),
  currency: USD,
};

describe('سعر الجملة: الحساب', () => {
  it('cost + 5% below the retail price', () => {
    expect(wholesaleUnitPrice(base)).toEqual({ amount: D('10.5'), applied: true });
  });

  it('the floor (cost + minimum) wins over a lower target margin', () => {
    const r = wholesaleUnitPrice({ ...base, marginPercent: 0 });
    expect(r.amount.toString()).toBe('10.1');
    expect(r.applied).toBe(true);
  });

  it('the cost is the dearest ACTIVE supplier link, not the planned one; catalog cost only without links', () => {
    expect(wholesaleCostBase([D(10), D(11), D('10.5')], null).toString()).toBe('11');
    expect(wholesaleCostBase([], D(9)).toString()).toBe('9');
    expect(wholesaleCostBase([], null).toString()).toBe('0');
    // الهامش 5% فوق أغلى رابط (11): 11.55
    expect(wholesaleUnitPrice({ ...base, unitCostBase: wholesaleCostBase([D(10), D(11)], null) }).amount.toString()).toBe('11.55');
  });

  it('the floor keeps at least one cent over cost on cheap items (the engine purchase cap)', () => {
    // 1% من 0.30 أقل من سنت: الأرضية = 0.31
    const r = wholesaleUnitPrice({ ...base, unitCostBase: D('0.3'), marginPercent: 1, retailAmount: D(1) });
    expect(r.amount.toString()).toBe('0.31');
  });

  it('is capped at the retail price (retail stays when wholesale would not be lower)', () => {
    expect(wholesaleUnitPrice({ ...base, retailAmount: D('10.4') })).toEqual({ amount: D('10.4'), applied: false });
  });

  it('keeps retail when retail is at or under the floor', () => {
    expect(wholesaleUnitPrice({ ...base, retailAmount: D('10.1') })).toEqual({ amount: D('10.1'), applied: false });
    expect(wholesaleUnitPrice({ ...base, retailAmount: D(9) }).applied).toBe(false);
  });

  it('unknown or zero cost → retail (MANUAL product without a known cost)', () => {
    expect(wholesaleUnitPrice({ ...base, unitCostBase: D(0) })).toEqual({ amount: D(12), applied: false });
  });

  it('MRU rounds UP to a whole ouguiya and never below the floor', () => {
    // التكلفة 10.03$ × 39.9 = 400.197 أوقية؛ الأرضية 10.1303 × 39.9 = 404.19 → 405
    const r = wholesaleUnitPrice({
      ...base, unitCostBase: D('10.03'), marginPercent: 1, rate: D('39.9'), retailAmount: D(480), currency: MRU,
    });
    expect(r.amount.toString()).toBe('405');
    expect(r.amount.div(D('39.9')).gte(D('10.03').mul(D('1.01')))).toBe(true);
    expect(r.amount.mod(1).toString()).toBe('0');
  });

  it('roundUp honours decimals then the step', () => {
    expect(roundUp(D('1.001'), USD).toString()).toBe('1.01');
    expect(roundUp(D('400.01'), MRU).toString()).toBe('401');
  });

  it('reads the setting safely and off by default', () => {
    expect(readWholesale(null)).toEqual(WHOLESALE_DEFAULTS);
    expect(WHOLESALE_DEFAULTS).toEqual({ enabled: false, marginPercent: 5, minMarginPercent: 1 });
    expect(readWholesale({ enabled: 'yes', marginPercent: -3 })).toEqual(WHOLESALE_DEFAULTS);
    // الهامش لا ينزل تحت الحد الأدنى
    expect(readWholesale({ enabled: true, marginPercent: 0.5, minMarginPercent: 2 })).toEqual({ enabled: true, marginPercent: 2, minMarginPercent: 2 });
  });
});

describe('سعر الجملة: حدّ الشراء في المحرّك (purchaseCap)', () => {
  // عرض جملة بالدولار: أغلى رابط 11 → سعر القطعة 11.55، الحد الأدنى 1%
  const usdOrder = { fxRate: D(1), fxMarkup: D(1), wholesaleMinMarginPercent: D(1) };

  it('a dearer failover link that would breach cost + 1% is refused', () => {
    const unitPrice = D('11.55');
    // رابط بتكلفة 11.50: هامشه أقل من 1% → حدّ الشراء 11.4356 أقل من تكلفته فيُرفض
    const cap = purchaseCap({ unitPrice, order: usdOrder }, D('11.5'));
    expect(cap.maxUnitCost).toBeCloseTo(11.4356, 4);
    expect(cap.maxUnitCost).toBeLessThan(11.5);
    // الرابط الذي بُني عليه السعر (11) يبقى مقبولًا بكامل تكلفته
    expect(purchaseCap({ unitPrice, order: usdOrder }, D(11)).maxUnitCost).toBe(11);
    // طلب زبون بالسعر نفسه: الحدّ القديم (السعر − سنت) دون تغيير
    expect(purchaseCap({ unitPrice, order: { fxRate: D(1) } }, D('11.5')).maxUnitCost).toBe(11.5);
  });

  it('MRU with an FX markup above the minimum never pays more than received ÷ 1.01', () => {
    // 1$ = 40 أوقية خامًا، هامش صرف 3% (> الحد الأدنى 1%)
    const rate = D(40);
    const markup = D('1.03');
    const order = { fxRate: rate, fxMarkup: markup, wholesaleMinMarginPercent: D(1) };
    const cost = D(10);
    const w = wholesaleUnitPrice({ retailAmount: D(500), unitCostBase: cost, marginPercent: 1, minMarginPercent: 1, rate: rate.mul(markup), currency: MRU });
    expect(w.applied).toBe(true);
    // ما قبضناه بالدولار بعد هامش الصرف
    const received = w.amount.div(rate.mul(markup));
    for (const linkCost of [D(10), D('10.2'), D(10.5), D(11)]) {
      const cap = purchaseCap({ unitPrice: w.amount, order }, linkCost);
      expect(D(cap.maxUnitCost).lte(received.div(D('1.01')))).toBe(true);
    }
    // ورابط السعر نفسه يبقى قابلًا للشراء
    expect(purchaseCap({ unitPrice: w.amount, order }, cost).maxUnitCost).toBe(10);
  });
});

describe('WholesaleService', () => {
  let prisma: any;
  let pricing: any;
  let audit: any;
  let svc: WholesaleService;
  const agent = { id: 'ag1', isActive: true, wholesaleEnabled: true, wholesaleMarginPercent: null };
  const ctx = { currency: USD, rate: D(1), fxRateId: null, markup: D(1) };

  beforeEach(() => {
    prisma = {
      systemSetting: { findUnique: jest.fn().mockResolvedValue({ value: { enabled: true, marginPercent: 5, minMarginPercent: 1 } }), upsert: jest.fn() },
      agent: { findUnique: jest.fn().mockResolvedValue(agent) },
      product: { findMany: jest.fn().mockResolvedValue([]) },
      productProvider: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((fn: any) => fn(prisma)),
    };
    pricing = {
      pricingContext: jest.fn().mockResolvedValue(ctx),
      priceLoadedProduct: jest.fn().mockResolvedValue({ amount: D(12) }),
    };
    audit = { record: jest.fn() };
    svc = new WholesaleService(prisma, pricing, audit);
  });

  it('no terms while the global setting is off', async () => {
    prisma.systemSetting.findUnique.mockResolvedValue(null);
    expect(await svc.termsFor('u1')).toBeNull();
    expect(prisma.agent.findUnique).not.toHaveBeenCalled();
  });

  it('no terms for a customer, an inactive agent or an agent without the switch', async () => {
    prisma.agent.findUnique.mockResolvedValueOnce(null);
    expect(await svc.termsFor('u1')).toBeNull();
    prisma.agent.findUnique.mockResolvedValueOnce({ ...agent, isActive: false });
    expect(await svc.termsFor('u1')).toBeNull();
    prisma.agent.findUnique.mockResolvedValueOnce({ ...agent, wholesaleEnabled: false });
    expect(await svc.termsFor('u1')).toBeNull();
  });

  it("the agent's own margin overrides the global one, never under the minimum", async () => {
    prisma.agent.findUnique.mockResolvedValueOnce({ ...agent, wholesaleMarginPercent: D(3) });
    expect((await svc.termsFor('u1'))?.marginPercent.toString()).toBe('3');
    prisma.agent.findUnique.mockResolvedValueOnce({ ...agent, wholesaleMarginPercent: D('0.2') });
    expect((await svc.termsFor('u1'))?.marginPercent.toString()).toBe('1');
    expect((await svc.termsFor('u1'))?.marginPercent.toString()).toBe('5');
  });

  it('saves the setting with an audit row', async () => {
    await svc.setSettings({ enabled: true, marginPercent: 5, minMarginPercent: 1 }, 'owner');
    expect(prisma.systemSetting.upsert).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({ action: 'agents.wholesale_settings', actorId: 'owner' }));
  });

  it('agent prices: wholesale, suggested retail and profit — never the cost', async () => {
    prisma.product.findMany.mockResolvedValue([
      { id: 'p1', sellPrice: D(12), discountPercent: null, costPrice: D(5), prices: [], providers: [{ providerCost: D(10) }] },
    ]);
    const rows = await svc.pricesFor('u1', ['p1'], 'USD');
    expect(rows).toEqual([{ productId: 'p1', currency: 'USD', wholesale: '10.5', retail: '12', profit: '1.5' }]);
    expect(JSON.stringify(rows)).not.toMatch(/cost/i);
    expect(prisma.product.findMany.mock.calls[0][0].where).toMatchObject({ id: { in: ['p1'] }, deletedAt: null, isActive: true });
  });

  it('agent prices use the dearest active link, like the quote', async () => {
    prisma.product.findMany.mockResolvedValue([
      { id: 'p1', sellPrice: D(12), discountPercent: null, costPrice: D(5), prices: [], providers: [{ providerCost: D(10) }, { providerCost: D(11) }] },
    ]);
    const [row] = await svc.pricesFor('u1', ['p1'], 'USD');
    expect(row.wholesale).toBe('11.55');
    expect(prisma.product.findMany.mock.calls[0][0].select.providers.where).toEqual({ isActive: true, provider: { isActive: true } });
  });

  it('costBase: dearest active link; the catalog cost only when there is no link', async () => {
    prisma.productProvider.findMany.mockResolvedValueOnce([{ providerCost: D(10) }, { providerCost: D(12) }]);
    expect((await svc.costBase('p1', D(3))).toString()).toBe('12');
    prisma.productProvider.findMany.mockResolvedValueOnce([]);
    expect((await svc.costBase('p1', D(3))).toString()).toBe('3');
  });

  it('agent prices are refused when wholesale is off for this account', async () => {
    prisma.agent.findUnique.mockResolvedValue({ ...agent, wholesaleEnabled: false });
    await expect(svc.pricesFor('u1', ['p1'], 'USD')).rejects.toMatchObject({ response: { error: 'WHOLESALE_OFF' } });
    expect(prisma.product.findMany).not.toHaveBeenCalled();
  });
});
