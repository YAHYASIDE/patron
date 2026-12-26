import { csvRecords, parseCardReview, publicCardPreview } from '../../src/modules/providers/prepaid-card-snapshot';
import { COLUMNS, csvLine } from '../../src/modules/providers/price-export';
import { EXCLUDED } from '../../src/modules/providers/catalog-import';

const headers = COLUMNS.map(([, label]) => label);
const row = (patch: Record<number, string> = {}) => {
  const r = ['GamesDrop', 'abc:123', 'Visa prepaid', 'بطاقات هدايا', '10 USD', 'US', 'US', '9', '1', '0', 'متوفر', 'رمز', 'حي من API', '2026-12-20T00:00:00Z', '', 'التفعيل في MR: مسموح'];
  for (const [key, v] of Object.entries(patch)) r[Number(key)] = v;
  return r;
};
// محاكاة وصول أجزاء الملف بصورة غير متزامنة.
async function* chunks(s: string) {
  for (let i = 0; i < s.length; i += 7) yield await Promise.resolve(s.slice(i, i + 7));
}
const parse = (...rs: string[][]) => parseCardReview(chunks('\uFEFF' + csvLine(headers) + rs.map(csvLine).join('')), headers, EXCLUDED);

describe('مراجعة عروض بطاقات الدفع', () => {
  it('لا تعرض المعاينة العامة إلا العروض المرشحة لموريتانيا ودون أي حقول شراء أو تكلفة', async () => {
    const data = await parse(row(), row({ 1: 'another' }), row({ 1: 'blocked', 15: 'التفعيل في MR: محظور' }),
      row({ 1: 'unknown', 15: '' }), row({ 1: 'unavailable', 10: '' }));
    expect(publicCardPreview({ ...data, savedAt: '2026-12-20T00:00:00Z', source: 'upload' })).toEqual({
      status: 'review', market: 'MR', cards: [{ network: 'Visa', name: 'Visa prepaid', face: 10, faceMax: null, currency: 'USD' }],
    });
    expect(publicCardPreview(null).cards).toEqual([]);
  });
  it('يفصل الفئات ويزيل التكرار ويمنع استبعاد الشبكة من استثناء أسباب أخرى', async () => {
    const data = await parse(row(), row(), row({ 4: '20 USD' }), row({ 2: 'Visa crypto' }), row({ 2: 'Steam' }));
    expect(data.scanned).toBe(5);
    expect(data.rows).toHaveLength(2);
    expect(data.skipped).toBe(2);
    expect(data.rows[0]).toMatchObject({ suggestedSellUsd: 9.9, costUsd: 9, supplierMr: 'allowed', reviewRequired: true });
  });
  it('لا يحسب سعرًا نهائيًا لفئة متغيرة أو تكلفة مجهولة', async () => {
    const data = await parse(row({ 4: '10–100 USD' }), row({ 1: 'b', 7: '' }));
    expect(data.rows.map((r) => r.suggestedSellUsd)).toEqual([null, null]);
  });
  it('يتعامل مع التنصيص والأسطر المضمنة بين الأجزاء', async () => {
    const rows: string[][] = [];
    for await (const r of csvRecords(chunks('\uFEFF"a,b","c""d","e\nf"\r\n'))) rows.push(r);
    expect(rows).toEqual([['a,b', 'c"d', 'e\nf']]);
  });
  it('يرفض الرأس الخاطئ والملف المقطوع', async () => {
    await expect(parseCardReview(chunks('wrong\n'), headers, EXCLUDED)).rejects.toThrow();
    await expect(parseCardReview(chunks(csvLine(headers) + '"unfinished'), headers, EXCLUDED)).rejects.toThrow();
  });
});


describe('معاينة دولية دون فتح البيع', () => {
  it('تعرض المحظور والمجهول وغير المتوفر مع حالته وتبقي بيانات الشراء خاصة', async () => {
    const data = await parse(row(), row({ 1: 'b', 2: 'Mastercard Europe', 15: 'التفعيل في MR: محظور' }),
      row({ 1: 'c', 2: 'Visa USA', 15: '', 10: '' }));
    const preview = publicCardPreview({ ...data, savedAt: '2026-12-20T00:00:00Z', source: 'upload' }, true);
    expect(preview.market).toBe('GLOBAL');
    expect(preview.cards).toHaveLength(3);
    expect(preview.cards).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Mastercard Europe', mauritania: 'blocked', available: true }),
      expect.objectContaining({ name: 'Visa USA', mauritania: 'unknown', available: false }),
    ]));
    for (const card of preview.cards) {
      expect(card).not.toHaveProperty('offerId');
      expect(card).not.toHaveProperty('costUsd');
      expect(card).not.toHaveProperty('supplier');
    }
  });
});
