import {
  CsvReader, isCostRow, isGameKey, requiredFieldsOf, jaccard, nameTokens, normalizeName, ourTokens, offerTokens, parseExportRow, suggestMatches,
  tokensMatch, type MatchProduct, type OfferRow,
} from '../../src/modules/providers/supplier-match';
import { headerLine, rowLine, type ExportRow } from '../../src/modules/providers/price-export';

const exportRow = (o: Partial<ExportRow>): ExportRow => ({
  supplier: 'GamesDrop', offerId: '1', name: '', category: 'بطاقات هدايا', value: '', country: '', region: '', priceUsd: 1,
  feeUsd: null, feePercent: null, availability: 'متوفر', delivery: 'رمز', source: 'حي من API', pricedAt: '2026-12-18T00:00:00.000Z',
  linked: '', notes: '', ...o,
});

/** صف كما يقرؤه المطابق، عبر الكتابة والقراءة الحقيقيتين للملف. */
const row = (o: Partial<ExportRow>): OfferRow => {
  const r = new CsvReader();
  const cells = [...r.push(rowLine(exportRow(o))), ...r.end()];
  return parseExportRow(cells[0])!;
};

const product = (sku: string, o: Partial<MatchProduct> = {}): MatchProduct => ({
  id: `id-${sku}`, sku, nameAr: `منتج ${sku}`, sellPrice: 10, currency: 'USD', activeSuppliers: new Set(['GamesDrop', 'Reloadly']),
  linkedToTarget: false, ...o,
});

const ours = (name: string, extra: Partial<ExportRow> = {}) => ourTokens(row({ name, ...extra }));
const offer = (name: string, extra: Partial<ExportRow> = {}) => offerTokens(row({ supplier: 'Bulk Epin', name, ...extra }));

describe('CsvReader / parseExportRow', () => {
  it('reads the export file: BOM, quoted cells with commas, quotes and new lines, split across chunks', () => {
    const text = headerLine()
      + rowLine(exportRow({ name: 'Netflix, "US" card\nline two', linked: 'GD-1 GD-2', priceUsd: 29.5 }))
      + rowLine(exportRow({ name: '=cmd', priceUsd: null }));
    const r = new CsvReader();
    const cells: string[][] = [];
    // قطع صغيرة تقطع الخلايا المقتبسة والتنصيص المضاعف في منتصفها
    for (let i = 0; i < text.length; i += 7) cells.push(...r.push(text.slice(i, i + 7)));
    cells.push(...r.end());
    expect(cells).toHaveLength(3);
    expect(parseExportRow(cells[0])).toBeNull(); // سطر الرأس
    const a = parseExportRow(cells[1])!;
    expect(a.name).toBe('Netflix, "US" card\nline two');
    expect(a.linked).toEqual(['GD-1', 'GD-2']);
    expect(a.priceUsd).toBe(29.5);
    expect(a.available).toBe(true);
    const b = parseExportRow(cells[2])!;
    expect(b.name).toBe('=cmd'); // حماية حقن الصيغ تُزال
    expect(b.priceUsd).toBeNull();
  });

  it('keeps a last row without a trailing new line, and ignores short rows', () => {
    const r = new CsvReader();
    expect(r.push('a,b')).toEqual([]);
    expect(r.end()).toEqual([['a', 'b']]);
    expect(parseExportRow(['a', 'b'])).toBeNull();
  });

  it('a range row (price of the lowest amount only) is not a cost row', () => {
    expect(isCostRow(row({ supplier: 'Reloadly', value: '25–97.38 EUR', linked: 'GD-1', notes: 'مدى حر: السعر المعروض لأدنى قيمة' }))).toBe(false);
    expect(isCostRow(row({ supplier: 'Reloadly', value: '15 EUR', linked: 'GD-1' }))).toBe(true);
    expect(isCostRow(row({ supplier: 'GamesDrop', linked: '' }))).toBe(false);
    expect(isCostRow(row({ supplier: 'Bulk Epin', linked: 'GD-1' }))).toBe(false);
  });
});

describe('nameTokens', () => {
  it('joins thousands separators and keeps decimals as one token', () => {
    expect(normalizeName('8 Ball Pool 20 000 Coins')).toContain('20000');
    expect(nameTokens('Free Fire 1,000 Diamonds').numbers).toEqual(['1000']);
    expect(nameTokens('Free Fire 1 000 Diamonds').numbers).toEqual(['1000']);
    expect(nameTokens('Card 10.50 USD').numbers).toEqual([]);
    expect(nameTokens('Card 10.50 USD').words.has('10d5')).toBe(true);
  });

  it('splits currencies, regions and drops filler, & and one-letter words', () => {
    const t = nameTokens('Netflix US - Gift Card & Code $30 USD (Global) x');
    expect(t.numbers).toEqual(['30']);
    expect([...t.currencies]).toEqual(['usd']);
    expect([...t.regions]).toEqual(['us']);
    expect([...t.words]).toEqual(['netflix']);
  });

  it('long region names map to their code', () => {
    expect([...nameTokens('Xbox United States 25').regions]).toEqual(['us']);
    expect([...nameTokens('Xbox Europe 25').regions]).toEqual(['eu']);
  });

  it('"Player ID" is not Indonesia in our name, but (ID) is', () => {
    expect(nameTokens('Free Fire Player ID 100 Diamonds', [], 'ours').regions.size).toBe(0);
    expect([...nameTokens('Free Fire (ID) 100 Diamonds', [], 'ours').regions]).toEqual(['id']);
  });
});

describe('tokensMatch', () => {
  it('same game and amount match (PUBG Mobile UC)', () => {
    expect(tokensMatch(ours('PUBG Mobile 60 UC', { delivery: 'شحن مباشر' }), offer('PUBG Mobile (Auto) - 60 UC'))).toBe(true);
    expect(tokensMatch(ours('PUBG Mobile 60 UC'), offer('PUBG Mobile (Auto) - 325 UC'))).toBe(false);
  });

  it('numbers must exist: a name without an amount never matches', () => {
    expect(tokensMatch(ours('Netflix Premium'), offer('Netflix Premium'))).toBe(false);
  });

  it('the offer currency must be our product currency (Xbox by currency)', () => {
    const us = ours('Xbox US - Xbox $25', { value: '25 USD', country: 'US' });
    expect(tokensMatch(us, offer('Xbox Gift Cards (US) - 25 USD'))).toBe(true);
    expect(tokensMatch(ours('Xbox EUR 25 Gift Card', { value: '25 EUR' }), offer('Xbox Gift Cards - 25 USD'))).toBe(false);
    // منتج بلا عملة ولا منطقة لا يطابق عرضًا بعملة (لا نعرف أي بطاقة يبيعها)
    expect(tokensMatch(ours('Xbox Gift Card 25'), offer('Xbox Gift Cards - 25 USD'))).toBe(false);
    expect(tokensMatch(ours('Amazon 10'), offer('Amazon 10 GBP'))).toBe(false);
  });

  it('a word in our product missing from the offer blocks the match (Lite, Family, Extra, Ultimate)', () => {
    expect(tokensMatch(ours('PUBG Mobile Lite 60 UC'), offer('PUBG Mobile - 60 UC'))).toBe(false);
    expect(tokensMatch(ours('Spotify Premium Family 1 Month', { country: 'US' }), offer('Spotify Premium (US) - 1 Month'))).toBe(false);
    expect(tokensMatch(ours('PlayStation Plus Extra 3 Months (US)'), offer('PlayStation Plus (US) - 3 Months'))).toBe(false);
    expect(tokensMatch(ours('Xbox Game Pass Ultimate 1 Month (US)'), offer('Xbox Game Pass (US) - 1 Month'))).toBe(false);
  });

  it('region safety: a regional offer never matches a product without that region', () => {
    const ff = ours('Free Fire 100 Diamonds');
    expect(tokensMatch(ff, offer('Free Fire (LATAM) - 100 Diamonds'))).toBe(false);
    expect(tokensMatch(ff, offer('Free Fire (MY/SG) - 100 Diamonds'))).toBe(false);
    expect(tokensMatch(ff, offer('Free Fire - 100 Diamonds'))).toBe(true);
    // منطقة منتجنا من عمودَي الدولة والمنطقة
    expect(tokensMatch(ours('Netflix 30', { country: 'US', region: 'US' }), offer('Netflix (US) - 30 USD'))).toBe(true);
    expect(tokensMatch(ours('Netflix 30', { country: 'TR', region: 'Asia' }), offer('Netflix (US) - 30 USD'))).toBe(false);
  });

  it('different brands with the same amount do not match', () => {
    expect(tokensMatch(ours('Roblox US - Roblox $25'), offer('Razer Gold - 25 USD'))).toBe(false);
    expect(jaccard(new Set(['a', 'b', 'c', 'd']), new Set(['a', 'b', 'c']))).toBe(0.75);
  });
});

describe('tokensMatch: real pairs (payment review)', () => {
  const T = (a: string, b: string, extra: Partial<ExportRow> = {}) => tokensMatch(ours(a, extra), offer(b));

  it.each([
    ['PlayStation Plus Essential 3 Months (US)', 'PlayStation Plus Essential 3 Months Egypt'],
    ['PlayStation Plus Essential 1 Month', 'PlayStation Plus Essential 1 Month Lebanon'],
    ['Xbox Game Pass Ultimate 1 Month', 'Xbox Game Pass Ultimate 1 Month Kuwait'],
    ['Xbox Game Pass Ultimate 1 Month', 'Xbox Game Pass Ultimate 1 Month Trial'],
    ['Free Fire 100 Diamonds', 'Free Fire 100 Diamonds Pakistan'],
    ['Free Fire 100 Diamonds', 'Free Fire 100 Diamonds (PK)'],
    ['Free Fire 100 Diamonds', 'Free Fire 100 Diamonds Bangladesh'],
    ['Free Fire 100 Diamonds', 'Free Fire 100 Diamonds Vietnam'],
    ['Free Fire 100 Diamonds', 'Free Fire 100 Diamonds Thailand'],
    ['Free Fire 100 Diamonds', 'Free Fire (LATAM) - 100 Diamonds'],
    ['Call of Duty Mobile 80 CP', 'Call of Duty Warzone 80 CP'],
    ['Apex Legends 1000 Coins', 'Apex Legends Mobile 1000 Coins'],
    ['Clash of Clans 500 Gems', 'Clash of Clans 500 Gems iOS'],
    ['Google Play 10 USD (US)', 'Google Play 10 USD'],
    ['Google Play 10 USD', 'Google Play (US) - 10 USD'],
  ])('%s ≠ %s', (a, b) => {
    expect(T(a, b)).toBe(false);
  });

  it.each([
    ['PUBG Mobile 60 UC', 'PUBG Mobile (Auto) - 60 UC', {}],
    ['PUBG Mobile — 1200 + 120 UC (GLOBAL)', 'PUBG Mobile (Global) - 1200 + 120 UC', {}],
    ['Mobile Legends Gift Card - 56 Diamonds', 'Mobile Legends Voucher (Global) - 56 Diamonds', {}],
    ['Netflix US - Netflix $30', 'Netflix (US) - 30 USD', { value: '30 USD', country: 'US', region: 'US' }],
    ['Playstation Network US - USA $25', 'PlayStation (US) - 25 USD', { value: '25 USD' }],
    ['Xbox US - Xbox Live US $50', 'Xbox Gift Cards (US) - 50 USD', { country: 'US' }],
    ['XBOX Live Prepaids - PLN - XBOX Live 70 PLN Prepaid Card PL - Xbox - Other', 'Xbox Gift Cards (PL) - 70 PLN', { value: '70 PLN', country: 'PL', category: 'بطاقات هدايا (Xbox)' }],
    ['XBOX Live Prepaids - EUR DE - XBOX Live EUR 15 Prepaid Card DE - Xbox - Germany', 'Xbox Gift Cards (DE) - 15 EUR', { value: '15 EUR', country: 'DE', region: 'DE', category: 'بطاقات هدايا (Xbox)' }],
    ['Amazon ASIA - Amazon TRY 1 Gift Card TR - Other - Asia', 'Amazon (TR) - 1 TRY', { value: '1 TRY', country: 'TR', region: 'Asia', category: 'بطاقات هدايا (Other)' }],
    ['3 Months Telegram Premium', 'Telegram Premium - 3 Months', {}],
    ['Telegram Stars 50', 'Telegram Stars - 50 Stars', {}],
    ['Bigo Live Diamonds - bigo 200', 'Bigo Live - 200 Diamonds', {}],
    ['Minecraft - 3500 Minecoins', 'Minecraft (Minecoins) - 3500 Minecoins', {}],
  ])('%s = %s', (a, b, extra) => {
    expect(T(a, b, extra as Partial<ExportRow>)).toBe(true);
  });

  it('a European card bought in one country does not match the EU-wide offer', () => {
    expect(T('Twitch EUR 15 Gift Card IE - Other - Europe', 'Twitch (EU) - 15 EUR', { value: '15 EUR', country: 'IE', region: 'Europe', category: 'بطاقات هدايا (Other)' })).toBe(false);
  });
});

describe('isGameKey', () => {
  it('excludes Steam, Xbox One, CD keys, editions, PC and the game-keys category', () => {
    expect(isGameKey({ name: 'Steam Wallet 20 USD', category: 'بطاقات هدايا' })).toBe(true);
    expect(isGameKey({ name: 'FIFA 25 Xbox One Key', category: '' })).toBe(true);
    expect(isGameKey({ name: 'Elden Ring Deluxe Edition', category: '' })).toBe(true);
    expect(isGameKey({ name: 'Game CD-Key 2025', category: '' })).toBe(true);
    expect(isGameKey({ name: 'Minecraft PC', category: '' })).toBe(true);
    expect(isGameKey({ name: 'Anything 1', category: 'مفاتيح ألعاب' })).toBe(true);
    expect(isGameKey({ name: 'PUBG Mobile 60 UC', category: 'شحن ألعاب وتطبيقات' })).toBe(false);
  });
});

describe('suggestMatches', () => {
  const T = 'Bulk Epin';
  const base = () => [
    row({ supplier: 'GamesDrop', offerId: '371', name: 'PUBG Mobile 60 UC', priceUsd: 0.91, linked: 'TOP-PUBG-60', delivery: 'شحن مباشر' }),
    row({ supplier: 'GamesDrop', offerId: '125', name: 'PUBG Mobile 325 UC', priceUsd: 4.61, linked: 'TOP-PUBG-325', delivery: 'شحن مباشر' }),
    row({ supplier: T, offerId: 'topups:pubg_mobile_auto:60_uc', name: 'PUBG Mobile (Auto) - 60 UC', priceUsd: 0.89, delivery: 'شحن مباشر' }),
    row({ supplier: T, offerId: 'topups:pubg_mobile_auto:325_uc', name: 'PUBG Mobile (Auto) - 325 UC', priceUsd: 4.4676, delivery: 'شحن مباشر' }),
  ];
  const products = (o: Partial<MatchProduct> = {}) => new Map([
    ['TOP-PUBG-60', product('TOP-PUBG-60', o)],
    ['TOP-PUBG-325', product('TOP-PUBG-325', o)],
  ]);

  it('suggests the cheaper offer with our current cost, sorted by saving', () => {
    const out = suggestMatches(base(), T, products(), new Set());
    expect(out.map((s) => s.productSku)).toEqual(['TOP-PUBG-325', 'TOP-PUBG-60']);
    expect(out[0]).toMatchObject({
      productId: 'id-TOP-PUBG-325', currentSupplier: 'GamesDrop', currentCost: 4.61, newCost: 4.4676,
      providerSku: 'topups:pubg_mobile_auto:325_uc', savingPercent: 3.1,
    });
  });

  it('needs at least 0.5% saving', () => {
    const rows = base();
    rows[2] = { ...rows[2], priceUsd: 0.906 }; // 0.91 × 0.995 = 0.90545
    expect(suggestMatches(rows, T, products(), new Set()).map((s) => s.productSku)).toEqual(['TOP-PUBG-325']);
  });

  it('uses the cheapest current supplier as our cost', () => {
    const rows = [...base(), row({ supplier: 'Reloadly', offerId: '9', name: 'PUBG Mobile 60 UC', value: '60 UC', priceUsd: 0.88, linked: 'TOP-PUBG-60', delivery: 'شحن مباشر' })];
    // Reloadly أرخص من عرض Bulk Epin: لا اقتراح لـ60
    expect(suggestMatches(rows, T, products(), new Set()).map((s) => s.productSku)).toEqual(['TOP-PUBG-325']);
  });

  it('skips products already linked to the supplier, offers already taken, and products not sold through a current supplier', () => {
    expect(suggestMatches(base(), T, products({ linkedToTarget: true }), new Set())).toEqual([]);
    expect(suggestMatches(base(), T, products(), new Set(['topups:pubg_mobile_auto:325_uc'])).map((s) => s.productSku)).toEqual(['TOP-PUBG-60']);
    expect(suggestMatches(base(), T, products({ activeSuppliers: new Set() }), new Set())).toEqual([]);
    const linkedInFile = base();
    linkedInFile[3] = { ...linkedInFile[3], linked: ['OTHER'] };
    expect(suggestMatches(linkedInFile, T, products(), new Set()).map((s) => s.productSku)).toEqual(['TOP-PUBG-60']);
  });

  it('never swaps a direct top-up for a code, an unavailable offer, or another supplier', () => {
    const rows = base();
    rows[2] = { ...rows[2], delivery: 'رمز' };
    rows[3] = { ...rows[3], available: false };
    expect(suggestMatches(rows, T, products(), new Set())).toEqual([]);
    expect(suggestMatches(base(), 'FazerCards', products(), new Set())).toEqual([]);
  });

  it('one offer goes to one product only (the bigger saving)', () => {
    const rows = [
      row({ supplier: 'GamesDrop', offerId: '1', name: 'Bigo Live 100 Diamonds', priceUsd: 2, linked: 'A' }),
      row({ supplier: 'GamesDrop', offerId: '2', name: 'Bigo Live 100 Diamonds', priceUsd: 1.9, linked: 'B' }),
      row({ supplier: T, offerId: 'x', name: 'Bigo Live - 100 Diamonds', priceUsd: 1.5 }),
    ];
    const out = suggestMatches(rows, T, new Map([['A', product('A')], ['B', product('B')]]), new Set());
    expect(out.map((s) => s.productSku)).toEqual(['A']);
  });

  it('a top-up whose recipient fields our product cannot fill is not suggested', () => {
    const rows = base();
    rows[2] = { ...rows[2], notes: 'حقول المستلم: player_id، server' };
    rows[3] = { ...rows[3], notes: 'حقول المستلم: player_id' };
    const out = suggestMatches(rows, T, products({ inputKeys: ['player_id'] }), new Set());
    expect(out.map((s) => s.productSku)).toEqual(['TOP-PUBG-325']);
    expect(suggestMatches(rows, T, products({ inputKeys: ['player_id', 'zone_id'] }), new Set())).toHaveLength(2);
    expect(suggestMatches(rows, T, products({ inputKeys: [] }), new Set())).toEqual([]);
    expect(requiredFieldsOf('يحتاج الخادم أو المنطقة')).toEqual(['server']);
    expect(requiredFieldsOf('')).toEqual([]);
  });

  it('game keys and editions never match', () => {
    const rows = [
      row({ supplier: 'GamesDrop', offerId: '1', name: 'Minecraft Java Edition 1', priceUsd: 20, linked: 'K' }),
      row({ supplier: T, offerId: 'k', name: 'Minecraft Java Edition 1', priceUsd: 5 }),
    ];
    expect(suggestMatches(rows, T, new Map([['K', product('K')]]), new Set())).toEqual([]);
  });
});
