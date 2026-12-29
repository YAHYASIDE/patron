import type { CatalogOffer } from '../../src/modules/providers/adapters/provider-adapter.interface';
import {
  MAX_DRAFTS_PER_SAVE, brandKeyOf, brandSearchTerm, draftFingerprint, draftPlan,
} from '../../src/modules/providers/gamesdrop-draft-plan';

const row = (sku: string, patch: Partial<CatalogOffer> = {}): CatalogOffer => ({
  sku, productId: '7', productName: 'PUBG Mobile UC', offerName: `${sku} UC`, price: 1.01, currency: 'USD',
  inStock: true, needsPlayerId: true, needsServer: false, countryCompatibility: 'allowed', ...patch,
});

describe('مسودات GamesDrop لعلامة يبيعها المتجر', () => {
  it('يحسب مفتاح العلامة مثل المتجر', () => {
    expect(brandKeyOf({ sku: 'TOP-PUBG-60', gameSlug: 'pubg' })).toBe('g-pubg');
    expect(brandKeyOf({ sku: 'GC-APPLE-US-25', gameSlug: null })).toBe('gc-apple-us');
  });

  it('يبحث باسم اللعبة، وإلا بأكثر أول كلمة تكرارًا في الاسم الإنجليزي', () => {
    expect(brandSearchTerm([{ sku: 'TOP-PUBG-60', nameAr: '', nameEn: 'x', gameSlug: 'pubg', gameNameEn: 'PUBG Mobile' }])).toBe('PUBG Mobile');
    expect(brandSearchTerm([
      { sku: 'GC-APPLE-US-10', nameAr: '', nameEn: 'Apple gift card $10 (US)', gameSlug: null, gameNameEn: null },
      { sku: 'GC-APPLE-US-25', nameAr: '', nameEn: 'Apple gift card $25 (US)', gameSlug: null, gameNameEn: null },
    ])).toBe('Apple');
  });

  it('يقترح فئات من منتج المرساة فقط، بسعر لا يقل عن التكلفة + 10% وحدّ شراء أقل من البيع', () => {
    const plan = draftPlan(
      [row('101'), row('202', { price: 2.51 }), row('303', { productId: '8', productName: 'PUBG PC' })],
      new Set(['101']), new Set(),
    );
    expect(plan.anchors).toBe(1);
    expect(plan.offers).toEqual([expect.objectContaining({ offerId: '202', cost: 2.51, sell: 2.77, maxCost: 2.59 })]);
    expect(plan.offers[0].maxCost).toBeLessThan(plan.offers[0].sell);
  });

  it('لا يقترح شيئًا دون مرساة، فلا يدخل كتالوج المورّد كله', () => {
    expect(draftPlan([row('202'), row('303')], new Set(['999999']), new Set()).offers).toEqual([]);
  });

  it('يستبعد غير المتوفر وغير المسموح وعرض الاختبار وغير الدولار وما يحتاج خادمًا أو حقلًا مختلفًا', () => {
    const plan = draftPlan([
      row('101'),
      row('11', { inStock: false }), row('12', { countryCompatibility: 'unverified' }), row('999'),
      row('13', { currency: 'XOF' }), row('14', { needsServer: true }), row('15', { needsPlayerId: false }),
      row('16', { price: Number.NaN }), row('17', { offerName: ' ' }),
    ], new Set(['101']), new Set());
    expect(plan).toMatchObject({ offers: [], excluded: 8, duplicates: 0 });
  });

  it('لا يكرر عرضًا مرتبطًا أو مسودة سابقة أو عرضًا مكررًا في النتائج', () => {
    const plan = draftPlan([row('101'), row('202'), row('303'), row('303')], new Set(['101']), new Set(['202']));
    expect(plan.offers.map((o) => o.offerId)).toEqual(['303']);
    expect(plan.duplicates).toBe(2);
  });

  it('يحدّ الحفظة الواحدة ويرتّب من الأرخص', () => {
    const rows = [row('101'), ...Array.from({ length: MAX_DRAFTS_PER_SAVE + 5 }, (_, i) => row(String(200 + i), { price: 100 - i }))];
    const plan = draftPlan(rows, new Set(['101']), new Set());
    expect(plan.offers).toHaveLength(MAX_DRAFTS_PER_SAVE);
    expect(plan.offers[0].cost).toBeLessThan(plan.offers[1].cost);
  });

  it('تتغير البصمة إذا تغيّر المحتوى', () => {
    expect(draftFingerprint({ cost: 1 })).not.toBe(draftFingerprint({ cost: 2 }));
  });
});
