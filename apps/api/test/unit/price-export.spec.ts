import {
  BOM, COLUMNS, csvCell, csvLine, exportFileName, gamesdropRow, headerLine, isExportFile, linkKey, reloadlyGiftRows, reloadlyOperatorRows,
  rowLine, SOURCE_LIVE, SOURCE_STORED, STORED_NOTE, storedRow,
} from '../../src/modules/providers/price-export';

const AT = '2026-12-18T10:00:00.000Z';
const none = () => undefined;

/** تصدير أسعار الشراء: الهروب، والحماية من حقن الصيغ، وتحويل كل عرض إلى صف. */
describe('price export CSV', () => {
  it('escapes quotes, commas and new lines', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell('cr\rlf')).toBe('"cr\rlf"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(10.123456)).toBe('10.1235');
    expect(csvCell(Number.NaN)).toBe('');
    expect(csvLine(['a', 1, null, 'x,y'])).toBe('a,1,,"x,y"\r\n');
  });

  it('neutralises formula injection in text cells', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\tcmd')).toBe("'\tcmd");
    expect(csvCell('10–100 USD')).toBe('10–100 USD');
  });

  it('starts with a BOM and one Arabic header row in column order', () => {
    const h = headerLine();
    expect(h.startsWith(BOM)).toBe(true);
    const labels = h.slice(1).trim().split(',');
    expect(labels).toHaveLength(COLUMNS.length);
    expect(labels[0]).toBe('المورد');
    expect(labels).toContain('سعر الشراء بالدولار');
    expect(labels).toContain('منتجنا المرتبط');
  });

  it('names files by start time and recognises only its own names', () => {
    const name = exportFileName(new Date('2026-12-18T10:15:30.123Z'));
    expect(name).toBe('supplier-prices-20261218T101530Z.csv.gz');
    expect(isExportFile(name)).toBe(true);
    expect(isExportFile('../etc/passwd')).toBe(false);
    expect(isExportFile(`${name}.part`)).toBe(false);
  });

  it('maps link keys of gift cards (with tags) and top-ups', () => {
    expect(linkKey('gc:7:10')).toBe('gc:7:10');
    expect(linkKey('gc:7:10.00~alt-1')).toBe('gc:7:10');
    expect(linkKey('55:100')).toBe('55:100');
    expect(linkKey('55:usd:5')).toBe('55:usd:5');
    expect(linkKey('abc')).toBeNull();
  });
});

describe('price export rows', () => {
  it('maps a GamesDrop offer (code, direct top-up, other currency)', () => {
    const offer = {
      sku: '4242', productName: 'Steam Wallet', offerName: 'Steam Wallet 100 AED UAE', price: 27.5, currency: 'USD', inStock: true,
      needsPlayerId: false, needsServer: false, region: 'United Arab Emirates', countryCompatibility: 'allowed', platform: 'Steam',
    };
    const r = gamesdropRow(offer, 'Gift Cards', AT, 'GD-4242', 'MR');
    expect(r).toMatchObject({
      supplier: 'GamesDrop', offerId: '4242', name: 'Steam Wallet 100 AED UAE', category: 'بطاقات هدايا (Steam)', value: '100 AED',
      country: 'AE', region: 'United Arab Emirates', priceUsd: 27.5, availability: 'متوفر', delivery: 'رمز', source: SOURCE_LIVE,
      pricedAt: AT, linked: 'GD-4242',
    });
    expect(r.notes).toContain('مسموح');

    const topup = gamesdropRow({ ...offer, productName: 'PUBG Mobile', offerName: '60 UC', needsPlayerId: true, inStock: false, region: 'Global', currency: 'EUR', price: 0.9 }, 'Top Up', AT, undefined);
    expect(topup).toMatchObject({ name: 'PUBG Mobile - 60 UC', delivery: 'شحن مباشر', availability: 'غير متوفر', priceUsd: null, linked: '', category: 'شحن ألعاب وتطبيقات (Steam)' });
    expect(topup.notes).toContain('0.9 EUR');
    expect(gamesdropRow({ ...offer, platform: undefined }, null, AT, undefined).category).toBe('أخرى');
  });

  it('maps a Reloadly fixed gift card: one row per denomination with fees', () => {
    const p = {
      productId: 7, productName: 'PlayStation US', senderCurrencyCode: 'USD', recipientCurrencyCode: 'USD', country: { isoName: 'US', name: 'United States' },
      fixedRecipientToSenderDenominationsMap: { '10': 10, '25': 25 }, discountPercentage: 5, senderFee: 0.5, senderFeePercentage: 2,
      category: { name: 'Gaming' },
    };
    const rows = reloadlyGiftRows(p, AT, (k) => (k === 'gc:7:10' ? 'GC-PSN-US-10' : undefined));
    expect(rows).toHaveLength(2);
    // 10 × 0.95 + 0.5 + 10 × 2% = 10.2
    expect(rows[0]).toMatchObject({
      supplier: 'Reloadly', offerId: '7', value: '10 USD', priceUsd: 10.2, feeUsd: 0.7, feePercent: 2, country: 'US', region: 'United States',
      delivery: 'رمز', category: 'بطاقات هدايا (Gaming)', linked: 'GC-PSN-US-10', availability: 'متوفر',
    });
    expect(rows[0].notes).toContain('خصم المورّد 5%');
    expect(rows[1]).toMatchObject({ value: '25 USD', priceUsd: 24.75, linked: '' });
    expect(reloadlyGiftRows({ ...p, status: 'INACTIVE' }, AT, none)[0].availability).toBe('غير متاح');
  });

  it('maps a Reloadly range gift card to one row with min–max and the unit rate', () => {
    const rows = reloadlyGiftRows({
      productId: 9, productName: 'Amazon DE', senderCurrencyCode: 'USD', recipientCurrencyCode: 'EUR', global: false,
      minRecipientDenomination: 5, maxRecipientDenomination: 200, recipientCurrencyToSenderCurrencyExchangeRate: 1.1, senderFee: 0.3,
    }, AT, (k) => (k === 'gc:9:*' ? 'GC-AMZ-DE-5 GC-AMZ-DE-10' : undefined));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ value: '5–200 EUR', priceUsd: 5.8, feeUsd: 0.3, linked: 'GC-AMZ-DE-5 GC-AMZ-DE-10' });
    expect(rows[0].notes).toContain('1 EUR = 1.1 USD');
  });

  it('maps a Reloadly fixed operator: one row per local amount with fees and description', () => {
    const rows = reloadlyOperatorRows({
      operatorId: 55, name: 'Mattel Mauritania', denominationType: 'FIXED', senderCurrencyCode: 'USD', destinationCurrencyCode: 'MRU',
      fx: { rate: 40, currencyCode: 'MRU' }, localFixedAmounts: [100, 200], localFixedAmountsDescriptions: { '200': '2GB 7 days' },
      fees: { international: 0.1, internationalPercentage: 1 }, commission: 4, country: { isoName: 'MR', name: 'Mauritania' }, data: true,
    }, AT, (k) => (k === '55:100' ? 'TOP-MATTEL-100' : undefined));
    expect(rows).toHaveLength(2);
    // 100 / 40 = 2.5 + 0.1 + 1% = 2.625
    expect(rows[0]).toMatchObject({
      offerId: '55', value: '100 MRU', priceUsd: 2.625, feeUsd: 0.125, feePercent: 1, delivery: 'باقة إنترنت', country: 'MR', linked: 'TOP-MATTEL-100',
    });
    expect(rows[0].notes).toContain('عمولة 4%');
    expect(rows[1].name).toBe('Mattel Mauritania - 2GB 7 days');
  });

  it('maps a sender-currency fixed operator and a PIN', () => {
    const rows = reloadlyOperatorRows({
      operatorId: 56, name: 'Some PIN', denominationType: 'FIXED', supportsLocalAmounts: false, senderCurrencyCode: 'USD', pin: true,
      fixedAmounts: [5], localFixedAmounts: [500], fx: { rate: 100, currencyCode: 'XOF' },
    }, AT, (k) => (k === '56:usd:5' ? 'PIN-5' : undefined));
    expect(rows).toEqual([expect.objectContaining({ value: '5 USD', priceUsd: 5, feeUsd: 0, delivery: 'PIN', linked: 'PIN-5' })]);
  });

  it('maps a range operator to one row with local min–max, fx rate and commission', () => {
    const rows = reloadlyOperatorRows({
      operatorId: 57, name: 'Orange Senegal', denominationType: 'RANGE', senderCurrencyCode: 'USD', destinationCurrencyCode: 'XOF',
      fx: { rate: 600, currencyCode: 'XOF' }, localMinAmount: 600, localMaxAmount: 60000, commission: 3, internationalDiscount: 2,
      country: { isoName: 'SN', name: 'Senegal' },
    }, AT, (k) => (k === '57:*' ? 'TOP-OSN-1000' : undefined));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ value: '600–60000 XOF', priceUsd: 1, feeUsd: 0, delivery: 'رصيد هاتف', linked: 'TOP-OSN-1000', name: 'Orange Senegal' });
    expect(rows[0].notes).toContain('سعر الصرف: 1 USD = 600 XOF');
    expect(rows[0].notes).toContain('عمولة 3%');
    expect(rows[0].notes).toContain('خصم دولي 2%');
    expect(rows[0].notes).toContain('أدنى قيمة');
  });

  it('marks stored legacy links as stored with no live catalog', () => {
    const r = storedRow('FoxReload', {
      providerSku: 'fx-1', providerCost: '4.5', isActive: true, updatedAt: new Date(AT),
      product: { sku: 'TOP-X-5', nameAr: 'شحن 5$', nameEn: 'Top up $5', type: 'GAME_TOPUP', isActive: false, category: { nameAr: 'ألعاب' } },
    });
    expect(r).toMatchObject({
      supplier: 'FoxReload', offerId: 'fx-1', priceUsd: 4.5, source: SOURCE_STORED, notes: STORED_NOTE, linked: 'TOP-X-5',
      availability: 'موقوف في المتجر', delivery: 'شحن مباشر', pricedAt: AT, value: '5 USD',
    });
    expect(rowLine(r).split(',')).toHaveLength(COLUMNS.length);
  });
});
