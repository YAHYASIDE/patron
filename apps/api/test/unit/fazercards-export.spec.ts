import { FazerCardsAdapter } from '../../src/modules/providers/adapters/fazercards.adapter';
import { exportFazerCards } from '../../src/modules/providers/fazercards-export';
import type { ExportRow } from '../../src/modules/providers/price-export';

const SECRET = 'fc_secret_key_should_not_leak';

/** قسم FazerCards في تصدير الأسعار: قراءة فقط، صف لكل عرض، والربط بمنتجاتنا بالمعرّف الكامل. */
describe('exportFazerCards', () => {
  const creds = { baseUrl: 'x', apiKey: SECRET, timeoutMs: 1000 };
  let adapter: FazerCardsAdapter;

  beforeEach(() => {
    adapter = new FazerCardsAdapter();
    global.fetch = jest.fn(() => Promise.reject(new Error('network is not allowed in this test'))) as unknown as typeof fetch;
    for (const m of ['fulfil', 'checkStatus', 'testOrder', 'quote'] as const) {
      jest.spyOn(adapter, m).mockRejectedValue(new Error(`purchase path ${m} must not be called`));
    }
    jest.spyOn(adapter, 'listCategories').mockImplementation(async (_c, kind) => {
      await Promise.resolve();
      if (kind === 'gc') return [{ kind, id: 'gc_steam_1', name: 'Steam USD' }, { kind, id: 'gc_empty', name: 'Empty' }];
      if (kind === 'tu') return [{ kind, id: 'cat_pubgm_1', name: 'PUBG Mobile' }];
      return [{ kind, id: 'gk_1', name: 'Example', region: 'GLOBAL', platform: 'steam' }];
    });
    jest.spyOn(adapter, 'readOffers').mockImplementation(async (_c, kind, category) => {
      await Promise.resolve();
      if (category === 'gc_empty') return { name: 'Empty', offers: [], fields: [] };
      if (kind === 'gc') return { name: 'Steam USD', offers: [{ id: 'card_10usd', name: 'Steam — $10', price: 10.5, stock: 0 }], fields: [] };
      if (kind === 'tu') return { name: 'PUBG Mobile', offers: [{ id: 'offer_60uc', name: '60 UC', price: 0.99 }], fields: [{ key: 'player_id' }] };
      return { name: 'Example', offers: [{ id: 'key_1', name: 'Standard', price: 19.99, stock: 3 }], fields: [], region: 'GLOBAL', platform: 'steam' };
    });
  });

  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
    jest.restoreAllMocks();
  });

  it('writes one row per offer with live USD prices and our linked products, buying nothing', async () => {
    const rows: ExportRow[] = [];
    const linkedOf = jest.fn((skus: string[]) => Promise.resolve(new Map(skus.includes('tu:cat_pubgm_1:offer_60uc') ? [['tu:cat_pubgm_1:offer_60uc', 'PUBG-60']] : [])));
    await exportFazerCards(adapter, creds, (r) => Promise.resolve(void rows.push(...r)), linkedOf, (fn) => fn(), 0);

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      supplier: 'FazerCards', offerId: 'gc:gc_steam_1:card_10usd', name: 'Steam USD - Steam — $10', category: 'بطاقات هدايا',
      priceUsd: 10.5, availability: 'غير متوفر', delivery: 'رمز', linked: '',
    });
    expect(rows[1]).toMatchObject({ offerId: 'tu:cat_pubgm_1:offer_60uc', category: 'شحن ألعاب وتطبيقات', delivery: 'شحن مباشر', linked: 'PUBG-60', priceUsd: 0.99 });
    expect(rows[2]).toMatchObject({ offerId: 'gk:gk_1:key_1', category: 'مفاتيح ألعاب (steam)', region: 'GLOBAL', availability: 'متوفر' });
    // قراءة فقط، ودون أي سر في الملف
    for (const m of ['fulfil', 'checkStatus', 'testOrder', 'quote'] as const) expect(adapter[m]).not.toHaveBeenCalled();
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    // فئات الكتالوج تُقرأ من جديد (لا من الذاكرة) في كل تصدير
    expect((adapter.listCategories as jest.Mock).mock.calls.every((c: unknown[]) => c[2] === true)).toBe(true);
  });
});
