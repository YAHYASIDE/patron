import { createHash } from 'node:crypto';

// مسار مراجعة مستقل: لا يسمح باستيراد قسائم الدفع عبر مسارات الكتالوج المعتادة.
export const CARD_REVIEW_KEY = 'supplier.prepaid_card_review';
export const MAX_CARD_UPLOAD = 5 * 1024 * 1024;
const MAX_CSV_BYTES = 32 * 1024 * 1024;
const MAX_FIELD = 32_768;
const MAX_ROWS = 200_000;
const MAX_CANDIDATES = 2_000;
const NETWORK = /\b(visa|master\s*card|american express|amex)\b/i;
const NETWORK_ALL = /\b(visa|master\s*card|american express|amex)\b/gi;
const ADULT_OR_BET = /\b(adult|hentai|porn\S*|xxx|casino|gambling|betting)\b/i;
const SUPPLIERS = new Set(['GamesDrop', 'Reloadly', 'Bulk Epin', 'FazerCards']);
const FACE = /^(\d+(?:\.\d+)?)(?:[–-](\d+(?:\.\d+)?))?\s+([A-Z]{3})$/;
const ID = /^[A-Za-z0-9:._/-]{1,150}$/;

export type CardCandidate = {
  key: string;
  supplier: string;
  offerId: string;
  name: string;
  network: 'Visa' | 'Mastercard' | 'American Express';
  face: number;
  faceMax: number | null;
  currency: string;
  country: string | null;
  region: string | null;
  costUsd: number | null;
  feeUsd: number | null;
  feePercent: number | null;
  suggestedSellUsd: number | null;
  available: boolean;
  priceSource: string;
  pricedAt: string | null;
  linked: string | null;
  supplierMr: 'allowed' | 'blocked' | 'unknown';
  reviewRequired: true;
};

export type CardReview = {
  savedAt: string;
  source: 'export' | 'upload';
  scanned: number;
  skipped: number;
  rows: CardCandidate[];
};

// يقرأ CSV حقيقيًا، بما فيه التنصيص المزدوج والأسطر داخل الخلايا، مع حد صارم للذاكرة.
export async function* csvRecords(chunks: AsyncIterable<string>): AsyncGenerator<string[]> {
  let bytes = 0;
  let first = true;
  let field = '';
  let row: string[] = [];
  let quoted = false;
  let afterQuote = false;
  let skipLf = false;
  function pushField() {
    row.push(field);
    if (row.length > 16) throw new Error('عدد أعمدة غير صالح.');
    field = '';
    afterQuote = false;
  }
  for await (const chunk of chunks) {
    bytes += Buffer.byteLength(chunk, 'utf8');
    if (bytes > MAX_CSV_BYTES) throw new Error('تجاوز الملف الحد المسموح بعد فك الضغط.');
    for (const c of chunk) {
      if (first) { first = false; if (c === '\uFEFF') continue; }
      if (skipLf) {
        skipLf = false;
        if (c === '\n') continue;
      }
      if (quoted) {
        if (c === '"') { quoted = false; afterQuote = true; }
        else field += c;
      } else if (afterQuote && c === '"') {
        field += '"';
        quoted = true;
        afterQuote = false;
      } else if (c === ',') {
        pushField();
      } else if (c === '\n' || c === '\r') {
        pushField();
        yield row;
        row = [];
        skipLf = c === '\r';
      } else if (c === '"' && !field && !afterQuote) {
        quoted = true;
      } else {
        if (afterQuote || c === '"') throw new Error('خلية CSV غير صالحة.');
        field += c;
      }
      if (field.length > MAX_FIELD) throw new Error('خلية CSV أطول من الحد المسموح.');
    }
  }
  if (quoted) throw new Error('ملف CSV غير مكتمل.');
  if (field || row.length || afterQuote) {
    pushField();
    yield row;
  }
}

function numberOf(s: string): number | null {
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? n : null;
}
function clean(s: string, max = 200): string {
  return s.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max);
}

export async function parseCardReview(chunks: AsyncIterable<string>, headers: string[], excluded: RegExp): Promise<Pick<CardReview, 'scanned' | 'skipped' | 'rows'>> {
  let header = false;
  let scanned = 0;
  let skipped = 0;
  const rows: CardCandidate[] = [];
  const seen = new Set<string>();
  for await (const cells of csvRecords(chunks)) {
    if (!header) {
      cells[0] = (cells[0] ?? '').replace(/^\uFEFF/, '');
      if (cells.length !== headers.length || cells.some((s, i) => s !== headers[i])) {
        throw new Error('هذا الملف ليس تصدير أسعار PATRON.');
      }
      header = true;
      continue;
    }
    if (cells.length === 1 && cells[0] === '') continue;
    if (++scanned > MAX_ROWS || cells.length !== headers.length) throw new Error('ملف CSV غير صالح أو تجاوز حد الصفوف.');
    const [supplier, offerId, name, category, value, country, region, cost, fee, percent, availability, delivery, priceSource, pricedAt, linked, notes] = cells.map((s) => s.trim());
    const text = name.normalize('NFKC');
    const match = NETWORK.exec(text);
    if (!match) continue;
    // نسمح فقط باسم شبكة البطاقة؛ كل أسباب الاستبعاد الأخرى تبقى سارية.
    if (!SUPPLIERS.has(supplier) || excluded.test(text.replace(NETWORK_ALL, ' ')) || ADULT_OR_BET.test(text) ||
      excluded.test(category) || delivery !== 'رمز' || !ID.test(offerId)) { skipped++; continue; }
    const amount = FACE.exec(value);
    const face = amount ? numberOf(amount[1]) : null;
    const faceMax = amount?.[2] ? numberOf(amount[2]) : null;
    if (!amount || face === null || face <= 0 || (amount[2] && (faceMax === null || faceMax <= face))) {
      skipped++; continue;
    }
    const networkName = match[1].replace(/\s/g, '').toLowerCase();
    const network = networkName === 'visa' ? 'Visa' : networkName === 'mastercard' ? 'Mastercard' : 'American Express';
    // لا يدمج الاسم المتشابه عرضين، ولا يخلط الفئات المختلفة في عرض Reloadly الواحد.
    const key = createHash('sha256').update(JSON.stringify([supplier, offerId, face, faceMax, amount[3]])).digest('hex');
    if (seen.has(key)) { skipped++; continue; }
    if (seen.size >= MAX_CANDIDATES) throw new Error('تجاوز عدد البطاقات حد المراجعة. لا تُحفظ نتيجة ناقصة.');
    seen.add(key);
    const costUsd = numberOf(cost);
    const date = Date.parse(pricedAt);
    // القيمة التاريخية في التصدير تشمل تكلفة المورّد المحسوبة. لا نضيف رسومها ثانية.
    rows.push({
      key, supplier, offerId, name: clean(name), network,
      face, faceMax, currency: amount[3], country: clean(country, 40) || null, region: clean(region, 100) || null,
      costUsd: costUsd && costUsd > 0 ? costUsd : null,
      feeUsd: numberOf(fee), feePercent: numberOf(percent),
      suggestedSellUsd: costUsd && costUsd > 0 && faceMax === null ? Math.ceil(costUsd * 110) / 100 : null,
      available: availability === 'متوفر', priceSource: clean(priceSource, 80),
      pricedAt: Number.isFinite(date) ? new Date(date).toISOString() : null,
      linked: clean(linked, 1000) || null,
      supplierMr: notes.includes('التفعيل في MR: محظور') ? 'blocked' : notes.includes('التفعيل في MR: مسموح') ? 'allowed' : 'unknown',
      reviewRequired: true,
    });
  }
  if (!header) throw new Error('الملف فارغ.');
  return { scanned, skipped, rows };
}


/** واجهة الزبون: أسماء وقيم فقط، وليست منتجات جاهزة للبيع. لا تُسرّب المعرّفات أو التكلفة أو الأسعار. */
export function publicCardPreview(review: CardReview | null, worldwide = false) {
  const unique = new Map<string, {
    network: CardCandidate['network'];
    name: string;
    face: number;
    faceMax: number | null;
    currency: string;
    country?: string | null; region?: string | null; mauritania?: CardCandidate['supplierMr']; available?: boolean;
  }>();
  for (const r of review?.rows ?? []) {
    // لا نعرض عرضًا محظورًا أو مجهول الأهلية أو غير متوفر في ملف المورّد.
    if ((!worldwide && (!r.available || r.supplierMr !== 'allowed')) || !['Visa', 'Mastercard', 'American Express'].includes(r.network) ||
      !Number.isFinite(r.face) || r.face <= 0 || !/^[A-Z]{3}$/.test(r.currency)) continue;
    const card = { network: r.network, name: r.name, face: r.face, faceMax: r.faceMax, currency: r.currency,
      ...(worldwide ? { country: r.country, region: r.region, mauritania: r.supplierMr, available: r.available } : {}) };
    unique.set(JSON.stringify(card), card);
  }
  return { status: 'review' as const, market: worldwide ? 'GLOBAL' as const : 'MR' as const, cards: [...unique.values()].sort((a, b) =>
    a.network.localeCompare(b.network) || a.currency.localeCompare(b.currency) || a.face - b.face || a.name.localeCompare(b.name)) };
}

