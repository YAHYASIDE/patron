/**
 * التسليم المؤجَّل (قرار المالك، 19 ديسمبر 2026): منتج لا يملك مورّده رصيدًا يكفي الآن يبقى للبيع، «يُسلَّم خلال ساعة»
 * (المهلة التي ضبطها المالك)، ويُدفع من المحفظة أو بالتحويل فقط؛ وإن تأخّر يعود ما دفعه الزبون إلى محفظته تلقائيًا.
 * نصوص عربية (المفاتيح في القواميس) ودوال صافية تختبرها test/deferred.test.mjs.
 */
export const INSTANT_BADGE = 'تسليم فوري';
/** المهلة الافتراضية (دقيقة) إن لم يصل الإعداد من الخادم. */
export const DEFAULT_MINUTES = 60;

/** الشارة بحسب المهلة: ساعة، أو دقائق، أو ساعات. */
export const BADGE = {
  hour: 'يُسلَّم خلال ساعة',
  minutes: 'يُسلَّم خلال {n} دقيقة',
  hours: 'يُسلَّم خلال {n} ساعة',
} as const;
/** التنبيه بحسب المهلة. */
export const NOTICE = {
  hour: 'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال ساعة. إذا بقي الطلب بانتظار الرصيد بعد المهلة دون إرساله للمورّد، يعود ثمنه إلى محفظتك تلقائيًا. إذا فشل بعد الإرسال، تواصل مع الدعم برقم الطلب.',
  minutes: 'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال {n} دقيقة. إذا بقي الطلب بانتظار الرصيد بعد المهلة دون إرساله للمورّد، يعود ثمنه إلى محفظتك تلقائيًا. إذا فشل بعد الإرسال، تواصل مع الدعم برقم الطلب.',
  hours: 'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال {n} ساعة. إذا بقي الطلب بانتظار الرصيد بعد المهلة دون إرساله للمورّد، يعود ثمنه إلى محفظتك تلقائيًا. إذا فشل بعد الإرسال، تواصل مع الدعم برقم الطلب.',
} as const;
export const DEFERRED_PAY_NOTE = 'في طلبك منتج يُجهَّز بعد الدفع: الدفع من المحفظة أو بالتحويل اليدوي فقط.';
export const PREPARING = 'قيد التجهيز';
export const PREPARING_LEFT = 'قيد التجهيز · يصلك عادة خلال {n} دقيقة';
export const PREPARING_LATE = 'قيد التجهيز · يُردّ المبلغ تلقائيًا إذا انتهت المهلة وبقي الطلب بانتظار الرصيد دون إرساله للمورّد';
export const DEFERRED_CAP_FIX = '{name}: طلبات كثيرة تنتظر التجهيز الآن، جرّب بعد قليل. أزلناه من سلّتك.';
export const DEFERRED_PAY_ERROR = 'في طلبك منتج يُجهَّز بعد الدفع؛ ادفعه من المحفظة أو بالتحويل اليدوي.';
export const DEFERRED_REFUNDED = 'لم يكتمل تجهيزه خلال المهلة، فأعدنا ما دفعته لهذا المنتج إلى محفظتك.';

/** كل النصوص الجديدة (للتحقق من وجود ترجمتها). */
export const DEFERRED_TEXTS = [
  INSTANT_BADGE, ...Object.values(BADGE), ...Object.values(NOTICE), DEFERRED_PAY_NOTE, PREPARING, PREPARING_LEFT, PREPARING_LATE,
  DEFERRED_CAP_FIX, DEFERRED_PAY_ERROR, DEFERRED_REFUNDED,
];

type Text = { ar: string; vars?: { n: number } };

/** النص المناسب لمهلة بالدقائق: 60 = «ساعة»، أقل = دقائق، ومضاعفات الساعة = ساعات، وغيرها دقائق. */
function byMinutes(texts: { hour: string; minutes: string; hours: string }, minutes?: number | null): Text {
  const m = minutes && minutes > 0 ? Math.round(minutes) : DEFAULT_MINUTES;
  if (m === 60) return { ar: texts.hour };
  if (m > 60 && m % 60 === 0) return { ar: texts.hours, vars: { n: m / 60 } };
  return { ar: texts.minutes, vars: { n: m } };
}

/** شارة «يُسلَّم خلال …» بالمهلة المضبوطة. */
export const badgeText = (minutes?: number | null) => byMinutes(BADGE, minutes);
/** تنبيه التسليم المؤجَّل بالمهلة المضبوطة. */
export const noticeText = (minutes?: number | null) => byMinutes(NOTICE, minutes);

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
