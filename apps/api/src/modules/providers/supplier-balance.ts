/**
 * رصيد المورّد شرط للبيع دائمًا (طلب المالك، 19 ديسمبر 2026): المنتج يُباع فقط إن كان له رابط مفعّل واحد على
 * الأقل عند مورّد رصيده المعروف يغطي تكلفة ذلك الرابط (× الكمية)، وإلا يظهر «غير متوفر حاليًا» ويُرفض قبل الدفع،
 * والمحرّك ينتقل عند الشراء إلى مورّد بديل رصيده يكفي.
 *
 * المصدر: لقطة الرصيد التي يكتبها فحص الصحة كل دقيقتين (provider.balance + balanceCurrency + balanceAt)، فلا سؤال
 * للمورّد مع كل زيارة. الرصيد المجهول (لم يُقرأ، أقدم من 30 دقيقة، أو بغير الدولار):
 * - Bulk Epin وFazerCards وReloadly (تعلن رصيدها بالدولار): يُعدّ غير كافٍ؛
 * - GamesDrop وFoxReload: يبقى السلوك السابق (يُعدّ كافيًا)، لأن متجرنا الحالي يبيع عبر GamesDrop ولا يجوز أن
 *   يختفي الكتالوج كله لانقطاع قراءة رصيد عابر؛ والرصيد المعروف غير الكافي يمنع البيع عندهما أيضًا.
 * قاعدة وضع التجربة الأشدّ (نصف الرصيد، قراءة حية) تبقى كما هي في المحرّك.
 * دوال صافية.
 */

/** مورّدون يعلنون رصيدهم: المجهول عندهم = غير كافٍ. */
export const BALANCE_STRICT_CODES: ReadonlySet<string> = new Set(['bulkepin', 'fazercards', 'reloadly']);
/** لقطة أقدم من هذا لا يُعتمد عليها. */
export const BALANCE_MAX_AGE_MS = 30 * 60_000;

export interface BalanceSnapshot {
  code: string;
  balance: { toString(): string } | number | string | null;
  balanceCurrency: string | null;
  balanceAt: Date | null;
}

export type BalanceVerdict = 'covers' | 'short' | 'unknown';

/** هل يغطي رصيد المورّد المعروف `need` دولارًا؟ */
export function balanceVerdict(p: BalanceSnapshot, need: number, now = Date.now()): BalanceVerdict {
  if (!p.balanceAt || now - p.balanceAt.getTime() > BALANCE_MAX_AGE_MS) return 'unknown';
  if (String(p.balanceCurrency ?? '').toUpperCase() !== 'USD') return 'unknown';
  const balance = Number(p.balance);
  if (!Number.isFinite(balance)) return 'unknown';
  return need <= balance + 1e-9 ? 'covers' : 'short';
}

/** يُشترى من هذا المورّد الآن؟ المجهول كافٍ فقط عند مورّد لا يُعدّ رصيده شرطًا صارمًا. */
export function funded(p: BalanceSnapshot | null | undefined, need: number, now = Date.now(), strict = false): boolean {
  // بلا بيانات مورّد (رابط قُرئ دون مورّده) لا حكم: السلوك السابق
  if (!p) return !strict;
  const v = balanceVerdict(p, need, now);
  return v === 'covers' || (v === 'unknown' && !strict && !BALANCE_STRICT_CODES.has(p.code));
}

/**
 * حدّ الرصيد نفسه الذي يستخدمه الشراء في وضع التجربة. الرصيد المجهول لا يجيز
 * تسليمًا فوريًا في هذا الوضع؛ تبقى القراءة الحية في المحرّك حارسًا أخيرًا.
 */
export const TRIAL_BALANCE_SHARE = 0.5;
export function purchaseFunded(p: BalanceSnapshot | null | undefined, need: number, now: number, half: boolean, strict = false): boolean {
  return half
    ? !!p && balanceVerdict(p, need / TRIAL_BALANCE_SHARE, now) === 'covers'
    : funded(p, need, now, strict);
}

/** هل لهذا المنتج رابط واحد على الأقل عند مورّد رصيده يكفي؟ */
export function anyFunded(
  links: Array<{ providerCost: { toString(): string } | number | string; provider?: BalanceSnapshot | null }>,
  quantity = 1,
  now = Date.now(),
): boolean {
  return links.some((l) => funded(l.provider, Number(l.providerCost) * quantity, now));
}
