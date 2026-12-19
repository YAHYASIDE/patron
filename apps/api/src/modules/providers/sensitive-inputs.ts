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
  // بلا مسافات الطرفين: المحوّلات تقصّها قبل الإرسال، فالمورّد يردّد القيمة مقصوصة
  return inputs.filter((i) => i.isSensitive && !isPurged(i.value)).map((i) => decrypt(i.value).trim()).filter((v) => v.length >= 3);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * حقول لا تُمحى أبدًا، في أي عمق: المعرّفات التي يُسأل بها المورّد ويُحسم بها الطلب (المرجع، مفتاح عدم التكرار
 * ولاحقة وقت الإرسال الأول ~t فيه، رقم العملية)، والنتائج المسلَّمة (الأكواد، وتُشفَّر عند الحفظ)، ورموز الحالة
 * التي يقرؤها المنطق. رمز PIN من 3 أرقام قد يقع صدفةً داخل رقم طلب أو وقت أو مفتاح ست عشري أو كود: محوه هناك
 * كان يُتلف المرجع (FazerCards: إرسال ثانٍ بمفتاح آخر) أو الكود نفسه، و'LIVE' كانت تُتلف DELIVERED.
 */
const KEEP_KEYS = new Set([
  'providerRef', 'results', 'status', 'errorCode', 'retryable',
  'order_id', 'orderId', 'txn_id', 'txnId', 'transactionId', 'transaction_id', 'reference', 'ref', 'id',
  'idempotencyKey', 'idempotency_key', 'customIdentifier', 'custom_identifier', 'key', 'title', 'kind',
]);

/** حقول raw التي يقرؤها المنطق (المرجع، الحالة، السعر، الإشارات)، وحدها تبقى حين لا يُحفظ نص المورّد الحر. */
const LOGIC_RAW_KEYS = [
  'order_id', 'txn_id', 'transactionId', 'status', 'kind', 'quantity', 'unitPrice', 'cap', 'lookupFailed', 'needsStaff',
  'priceAboveCap', 'accountRefusal', 'httpStatus',
];

/**
 * نتيجة المورّد بلا أي نص حر منه: حين مُحيت بيانات دخول البند فلا يُعرف ما يُمحى من رده، وفي المراقبة دائمًا.
 * تبقى المعرّفات والنتائج ورموز الحالة وحقول المنطق (LOGIC_RAW_KEYS)، ويصير errorMessage نصًا ثابتًا برمزه.
 */
export function withoutSupplierText<T extends { status: string; raw?: unknown; errorCode?: string; errorMessage?: string }>(outcome: T): T {
  const raw = outcome.raw && typeof outcome.raw === 'object' && !Array.isArray(outcome.raw) ? (outcome.raw as Record<string, unknown>) : null;
  const kept = raw ? Object.fromEntries(LOGIC_RAW_KEYS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]])) : outcome.raw;
  return {
    ...outcome,
    raw: kept,
    ...(outcome.errorMessage !== undefined && { errorMessage: `نص المورّد محجوب: بيانات الدخول مُحيت (${outcome.errorCode ?? 'error'})` }),
  };
}

/** صيغ القيمة كما قد يردّدها المورّد: كما هي، ومرمّزة في JSON، ومرمّزة في عنوان URL. */
function forms(secret: string): string[] {
  return [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)];
}

/**
 * يمحو كل ظهور للقيم السرية (بلا اعتبار لحالة الأحرف، وبصيغها المرمّزة) في النصوص الحرة داخل قيمة (كائن،
 * مصفوفة، نص): errorMessage، وnote وmessage وerror وbody في raw، ونص الاستثناء. لا يلمس حقول KEEP_KEYS.
 * لا يغيّر الأصل.
 */
export function scrubSecrets<T>(value: T, secrets: string[]): T {
  const all = [...new Set(secrets.flatMap(forms))].filter((v) => v.length >= 3);
  if (!all.length) return value;
  const re = new RegExp(all.map(escape).sort((a, b) => b.length - a.length).join('|'), 'gi');
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.replace(re, '***');
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, KEEP_KEYS.has(k) ? x : walk(x)]));
    }
    return v;
  };
  return walk(value) as T;
}
