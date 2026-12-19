/**
 * بيانات دخول الزبون في طلبات الشحن (طلب المالك، 19 ديسمبر 2026: «من شاء اشتراه»). القاعدة الأمنية:
 * - الحقول الحساسة (كلمة السر، البريد) تُحفظ مشفّرة (CryptoService) منذ عرض السعر، ولا تُعاد في أي رد (••••)؛
 * - تُفكّ عند الشراء فقط وتُرسل إلى المورّد وحده؛ وأي نص يعود من المورّد (رسالة خطأ، رد) يُمحى منه ما يطابقها
 *   قبل حفظه في provider_calls أو السجل أو التنبيهات (scrubSecrets)؛
 * - تُمحى نهائيًا (تُستبدل بـ PURGED_VALUE) فور التسليم، ومع الإلغاء أو الاسترجاع أو فشل الطلب نهائيًا، وبعد 7 أيام
 *   على كل حال (SensitiveInputsService).
 * دوال صافية هنا.
 */

/** ما يحلّ محل القيمة الحساسة بعد محوها (ليس نصًا مشفّرًا: لا يُفكّ). */
export const PURGED_VALUE = '[purged]';
/** يُعرض للموظف مكان القيمة الحساسة. */
export const HIDDEN_LABEL = 'محجوب';
/** مهلة الأمان: لا تبقى قيمة حساسة أكثر من هذا مهما كانت حالة الطلب. */
export const SENSITIVE_TTL_DAYS = 7;

/** قيمة ممحوة؟ */
export const isPurged = (value: string) => value === PURGED_VALUE;

/**
 * القيم التي تُمحى من ردود المورّد: ما طوله 3 أحرف فأكثر. حدّ معروف ومقصود: قيمة من حرفين أو حرف (كلمة سر
 * قصيرة جدًا) لا تُمحى من النصوص، لأن محوها كان سيشوّه كل رد تقريبًا (كل «ok» و«id»)؛ مثل هذه القيمة تبقى مع ذلك
 * مشفّرة في قاعدة البيانات ولا تُعاد في أي رد، وتُمحى نهائيًا مع البند.
 */
export function secretsOf(inputs: Array<{ value: string; isSensitive: boolean }>, decrypt: (v: string) => string): string[] {
  return inputs.filter((i) => i.isSensitive && !isPurged(i.value)).map((i) => decrypt(i.value)).filter((v) => v.length >= 3);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** يمحو كل ظهور للقيم السرية في أي نص داخل قيمة (كائن، مصفوفة، نص). لا يغيّر الأصل. */
export function scrubSecrets<T>(value: T, secrets: string[]): T {
  if (!secrets.length) return value;
  const re = new RegExp(secrets.map(escape).sort((a, b) => b.length - a.length).join('|'), 'g');
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.replace(re, '***');
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}
