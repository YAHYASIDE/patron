import { Prisma } from '@prisma/client';

import { readWholesale, roundUp, wholesaleUnitPrice, WHOLESALE_DEFAULTS } from '../../src/modules/catalog/wholesale';
import { WholesaleService } from '../../src/modules/catalog/wholesale.service';

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const USD = { decimals: 2, roundingMode: 'HALF_UP', roundingStep: null };
const MRU = { decimals: 2, roundingMode: 'HALF_UP', roundingStep: D(1) };

const base = {
  retailAmount: D(12),
  unitCostBase: D(10),
  costPrice: D(10),
  marginPercent: 5,
  minMarginPercent: 1,
  rate: D(1),
  currency: USD,
};

describe('سعر الجملة: الحساب', () => {
  it('cost + 5% below the retail price', () => {
    expect(wholesaleUnitPrice(base)).toEqual({ amount: D('10.5'), applied: true });
  });

  it('the floor (planned supplier cost + minimum) wins over a lower catalog cost', () => {
    // تكلفة الكتالوج 9 → الهدف 9.45، لكن تكلفة رابط المورّد 10 → الأرضية 10.10
    const r = wholesaleUnitPrice({ ...base, costPrice: D(9) });
    expect(r.amount.toString()).toBe('10.1');
    expect(r.applied).toBe(true);
  });

  it('the floor keeps at least one cent over cost on cheap items (the engine purchase cap)', () => {
    // 1% من 0.30 أقل من سنت: الأرضية = 0.31
    const r = wholesaleUnitPrice({ ...base, unitCostBase: D('0.3'), costPrice: D('0.3'), marginPercent: 1, retailAmount: D(1) });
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
    expect(wholesaleUnitPrice({ ...base, unitCostBase: D(0), costPrice: D(0) })).toEqual({ amount: D(12), applied: false });
  });

  it('MRU rounds UP to a whole ouguiya and never below the floor', () => {
    // التكلفة 10.03$ × 39.9 = 400.197 أوقية؛ الأرضية 10.1303 × 39.9 = 404.19 → 405
    const r = wholesaleUnitPrice({
      ...base, unitCostBase: D('10.03'), costPrice: D('10.03'), marginPercent: 1, rate: D('39.9'), retailAmount: D(480), currency: MRU,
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
      { id: 'p1', sellPrice: D(12), discountPercent: null, costPrice: D(10), prices: [], providers: [{ providerCost: D(10) }] },
    ]);
    const rows = await svc.pricesFor('u1', ['p1'], 'USD');
    expect(rows).toEqual([{ productId: 'p1', currency: 'USD', wholesale: '10.5', retail: '12', profit: '1.5' }]);
    expect(JSON.stringify(rows)).not.toMatch(/cost/i);
    expect(prisma.product.findMany.mock.calls[0][0].where).toMatchObject({ id: { in: ['p1'] }, deletedAt: null, isActive: true });
  });

  it('agent prices are refused when wholesale is off for this account', async () => {
    prisma.agent.findUnique.mockResolvedValue({ ...agent, wholesaleEnabled: false });
    await expect(svc.pricesFor('u1', ['p1'], 'USD')).rejects.toMatchObject({ response: { error: 'WHOLESALE_OFF' } });
    expect(prisma.product.findMany).not.toHaveBeenCalled();
  });
});
