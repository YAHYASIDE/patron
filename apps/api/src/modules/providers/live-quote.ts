import { SupplierQuote, SupplierQuoteFailure } from './adapters/provider-adapter.interface';

/**
 * مقارنة أسعار المورّدين لحظيًا (منطق خالص بلا قاعدة بيانات ولا شبكة، ليُختبر وحده).
 *
 * - `fits`: سعر المورّد الآن ضمن الحدّين: لا يتجاوز ما دفعه الزبون (saleCeiling) ولا التكلفة
 *   المتفق عليها (maxUnitCost بهامش التقريب نفسه الذي في المحوّلات).
 * - `over`: سعره الآن فوق أحد الحدّين.
 * - `gone`: جواب نهائي من المورّد: العرض غير موجود أو نفد أو محظور في البلد.
 * - `unknown`: لم يُعرف السعر (مهلة، خطأ شبكة، مورّد لا يسعّر). لا يثبت شيئًا.
 */
export type QuoteVerdict = 'fits' | 'over' | 'gone' | 'unknown';

/** الحدّان كما يحسبهما purchaseCap في المحرّك. */
export interface PurchaseGuard {
  maxUnitCost: number;
  saleCeiling?: number;
}

/** هامش التقريب على التكلفة المتفق عليها، مطابق لـpriceCheck في GamesDrop وReloadly. */
const COST_TOLERANCE = 1.005;

const DEFINITIVE: ReadonlySet<SupplierQuoteFailure> = new Set(['not_found', 'out_of_stock', 'blocked', 'mapping']);

/** هل الجواب نهائي من المورّد (لا خطأ ولا مهلة)؟ */
export function isDefinitive(quote: SupplierQuote): boolean {
  return quote.ok || DEFINITIVE.has(quote.reason);
}

export function judgeQuote(quote: SupplierQuote, guard: PurchaseGuard): QuoteVerdict {
  if (!quote.ok) return DEFINITIVE.has(quote.reason) ? 'gone' : 'unknown';
  if (guard.saleCeiling !== undefined && quote.cost > guard.saleCeiling) return 'over';
  if (guard.maxUnitCost > 0 && quote.cost > guard.maxUnitCost * COST_TOLERANCE) return 'over';
  return 'fits';
}

export interface RankEntry<T> {
  link: T;
  quote: SupplierQuote;
  verdict: QuoteVerdict;
}

/**
 * ترتيب المرشّحين للشراء: من يناسب سعره الآن أولًا من الأرخص إلى الأغلى (التعادل يحفظ ترتيب
 * الأولوية الأصلي)، ثم من لم يُعرف سعره، ثم من كان سعره فوق الحدّ أو أجاب بأنه لا يملك العرض (قد
 * يكون جوابه محفوظًا منذ دقيقة وتغيّر)، كلٌّ بترتيبه الأصلي. لا يُحذف أحد: المقارنة لا تُنقص خيارات
 * الشراء أبدًا، والمحوّلات تفحص السعر لحظة الشراء. إن لم يناسب أحد يقينًا فالترتيب الأصلي كما هو
 * (`ranked: false`).
 */
export function rankByLiveCost<T>(entries: Array<RankEntry<T>>): { ordered: T[]; ranked: boolean } {
  const fits = entries
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.verdict === 'fits')
    .sort((a, b) => (a.e.quote.ok && b.e.quote.ok ? a.e.quote.cost - b.e.quote.cost : 0) || a.i - b.i);
  if (fits.length === 0) return { ordered: entries.map((e) => e.link), ranked: false };
  const unknown = entries.filter((e) => e.verdict === 'unknown');
  const rest = entries.filter((e) => e.verdict === 'over' || e.verdict === 'gone');
  return { ordered: [...fits.map(({ e }) => e.link), ...unknown.map((e) => e.link), ...rest.map((e) => e.link)], ranked: true };
}

/**
 * هل يُقبل الطلب قبل الدفع؟ `ok` إن ناسب مورّد واحد على الأقل؛ `unknown` إن لم يُعرف سعر أحدهم
 * (المورّد لا يجيب: لا يُرفض الطلب بسبب عطل، ويبقى الحرس عند الشراء)؛ `blocked` فقط حين أجاب
 * كل المورّدين جوابًا نهائيًا: سعرهم فوق سعر البيع أو العرض نفد أو غير موجود.
 */
export function feasibility(verdicts: QuoteVerdict[]): 'ok' | 'unknown' | 'blocked' {
  if (verdicts.length === 0) return 'unknown';
  if (verdicts.includes('fits')) return 'ok';
  if (verdicts.includes('unknown')) return 'unknown';
  return 'blocked';
}
