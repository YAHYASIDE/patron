/**
 * التسليم المؤجَّل (قرار المالك، 19 ديسمبر 2026): منتج لا يملك مورّده رصيدًا يكفي الآن يبقى للبيع، «يُسلَّم خلال ساعة»،
 * ويُدفع من المحفظة أو بالتحويل فقط؛ وإن تأخّر يعود المبلغ كاملًا إلى المحفظة تلقائيًا. نصوص عربية (المفاتيح في
 * القواميس) ودوال صافية تختبرها test/deferred.test.mjs.
 */
export const INSTANT_BADGE = 'تسليم فوري';
export const DEFERRED_BADGE = 'يُسلَّم خلال ساعة';
export const DEFERRED_NOTICE =
  'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال ساعة. إن تأخّر، يعود مبلغك كاملًا إلى محفظتك تلقائيًا.';
export const DEFERRED_PAY_NOTE = 'في طلبك منتج يُسلَّم خلال ساعة: الدفع من المحفظة أو بالتحويل اليدوي فقط.';
export const PREPARING = 'قيد التجهيز';
export const PREPARING_LEFT = 'قيد التجهيز · يصلك خلال {n} دقيقة على الأكثر';
export const PREPARING_LATE = 'قيد التجهيز · إن لم يصل قريبًا يعود مبلغك إلى محفظتك تلقائيًا';
export const DEFERRED_CAP_FIX = '{name}: طلبات كثيرة تنتظر التجهيز الآن، جرّب بعد قليل. أزلناه من سلّتك.';
export const DEFERRED_PAY_ERROR = 'في طلبك منتج يُسلَّم خلال ساعة؛ ادفعه من المحفظة أو بالتحويل اليدوي.';
export const DEFERRED_REFUNDED = 'لم يكتمل تجهيزه خلال المهلة، فأعدنا ثمنه كاملًا إلى محفظتك.';

/** كل النصوص الجديدة (للتحقق من وجود ترجمتها). */
export const DEFERRED_TEXTS = [
  INSTANT_BADGE, DEFERRED_BADGE, DEFERRED_NOTICE, DEFERRED_PAY_NOTE, PREPARING, PREPARING_LEFT, PREPARING_LATE, DEFERRED_CAP_FIX,
  DEFERRED_PAY_ERROR, DEFERRED_REFUNDED,
];

/** بند ما زال يُجهَّز (مؤجَّل ولم يُرسل بعد إلى المورّد). */
export function isPreparing(item: { status: string; deferred?: boolean; awaitingBalanceAt?: string | null }): boolean {
  return item.status === 'PENDING' && (!!item.deferred || !!item.awaitingBalanceAt);
}

/** الدقائق الباقية حتى الموعد (مقرّبة لأعلى)، أو null بلا موعد؛ 0 إن مرّ. */
export function minutesLeft(deadline: string | null | undefined, now = Date.now()): number | null {
  if (!deadline) return null;
  const at = Date.parse(deadline);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 60_000));
}
