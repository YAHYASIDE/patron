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

/**
 * قاعدة المالك (19 ديسمبر 2026): «لا تفعّل المنتجات التي تتطلب كلمات المرور أو رموز الدخول». حقل كهذا: نوعه
 * password، أو مفتاحه أو اسمه يدل على كلمة مرور أو رمز دخول أو تحقق (OTP، login code، رمز التحقق…). علامة
 * sensitive وحدها (معرّف خادم مثلًا) والبريد ليسا كلمة مرور.
 */
const SECRET_LOGIN_FIELD = new RegExp([
  'pass(?:word|wd|code|phrase)', 'mot\\s*de\\s*passe', '(?<![a-z])(?:pwd|otp|2fa|mfa)(?![a-z])', 'one[\\s_-]?time', 'two[\\s_-]?factor',
  '(?:log[\\s_-]?in|sign[\\s_-]?in|auth|verification|verify|security|access|sms|backup)[\\s_-]?(?:code|pin)',
  'كلمة\\s*(?:ال)?(?:مرور|سر)', 'رمز\\s*(?:ال)?(?:تحقق|دخول|تأكيد)',
].join('|'), 'i');

/**
 * لعبة تطلب من الزبون كلمة مرور أو رمز دخول (inputSchema): منتجاتها لا تُعرض للبيع. الاستيراد ينشئها مخفية،
 * والمزامنة لا تُظهرها (ownerHidden)، وعرض السعر يرفضها (QuotesService). القاعدة نفسها في ترحيل إخفاء الموجود.
 */
export function requiresSecretLogin(schema: unknown): boolean {
  if (!Array.isArray(schema)) return false;
  return schema.some((f) => {
    if (!f || typeof f !== 'object') return false;
    const field = f as Record<string, unknown>;
    if (field.type === 'password') return true;
    return ['key', 'label', 'labelAr', 'labelEn'].some((k) => typeof field[k] === 'string' && SECRET_LOGIN_FIELD.test(field[k] as string));
  });
}

/**
 * شحن مباشر (رموز BF-TU من استيراد الشحن) لعبته بلا أي حقل يعرّف الحساب: لا يُباع، فلا يدفع الزبون ثمن شحن
 * لا نعرف أين يذهب. غيره (بطاقات ومفاتيح) يُسلَّم رمزًا ولا يحتاج حقولًا.
 */
export function topupWithoutAccount(product: { sku?: string | null; game?: { inputSchema?: unknown } | null }): boolean {
  if (!product.sku?.startsWith('BF-TU-')) return false;
  const schema = product.game?.inputSchema;
  return !Array.isArray(schema) || schema.length === 0;
}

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
 * ما لا يُمحى يُحدَّد بمساره لا باسمه (المحو بالاسم في أي عمق كان يُبقي title وreference في أجسام الأخطاء):
 * - المستوى الأعلى للنتيجة: providerRef وstatus وerrorCode وretryable (يقرؤها المنطق؛ errorCode بعد safeToken)؛
 * - results[*].value حين يكون النوع كودًا أو تسلسليًا (الأكواد، وتُشفَّر عند الحفظ): رمز PIN قد يقع صدفةً داخل
 *   كود فيتلفه المحو. الإيصال والرسالة نص حر يُمحى؛
 * - المستوى الأعلى لـ raw: المعرّفات التي يُقرأ منها المرجع (refOf) أو يُسأل بها المورّد، ومنها المفتاح ولاحقة
 *   وقت الإرسال الأول ~t (محوها كان يُرسل الطلب بمفتاح آخر عند FazerCards: شراء ثانٍ).
 * كل ما عدا ذلك من نصوص يُمحى، في أي عمق.
 */
const KEEP_TOP = new Set(['providerRef', 'status', 'errorCode', 'retryable']);
const CODE_RESULT_TYPES = new Set(['code', 'serial', 'pin']);
const KEEP_RAW_TOP = new Set([
  'order_id', 'txn_id', 'transactionId', 'transaction_id', 'idempotencyKey', 'idempotency_key', 'customIdentifier', 'custom_identifier',
]);

/** رمز من المورّد (errorCode، raw.status) يُقبل كما هو فقط إن كان رمزًا لا نصًا حرًا. */
const TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;
export function safeToken(v: unknown, fallback: string): string {
  return typeof v === 'string' && TOKEN.test(v) ? v : fallback;
}

/** errorCode وraw.status بعد فحص الرمز (supplier_error / unknown إن كانا نصًا حرًا). لا يغيّر الأصل. */
function withSafeCodes<T>(value: T): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const o = value as Record<string, unknown>;
  const raw = o.raw && typeof o.raw === 'object' && !Array.isArray(o.raw) ? (o.raw as Record<string, unknown>) : null;
  return {
    ...o,
    ...(typeof o.errorCode === 'string' && { errorCode: safeToken(o.errorCode, 'supplier_error') }),
    ...(raw && typeof raw.status === 'string' && { raw: { ...raw, status: safeToken(raw.status, 'unknown') } }),
  } as T;
}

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
  const safe = withSafeCodes(outcome);
  const raw = safe.raw && typeof safe.raw === 'object' && !Array.isArray(safe.raw) ? (safe.raw as Record<string, unknown>) : null;
  const kept = raw
    ? Object.fromEntries(LOGIC_RAW_KEYS.filter((k) => raw[k] !== undefined)
      .map((k) => [k, k === 'kind' && typeof raw[k] === 'string' ? safeToken(raw[k], 'unknown') : raw[k]]))
    : safe.raw;
  return {
    ...safe,
    raw: kept,
    // الرمز وحده بعد فحصه، لا نص المورّد
    ...(safe.errorMessage !== undefined && { errorMessage: `نص المورّد محجوب: بيانات الدخول مُحيت (${safe.errorCode ?? 'error'})` }),
  };
}

/** صيغ القيمة كما قد يردّدها المورّد: كما هي، ومرمّزة في JSON، ومرمّزة في عنوان URL. */
function forms(secret: string): string[] {
  return [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)];
}

/**
 * يمحو كل ظهور للقيم السرية (بلا اعتبار لحالة الأحرف، وبصيغها المرمّزة) في كل نص داخل نتيجة المورّد، إلا
 * المسارات المحمية أعلاه، ويقصر errorCode وraw.status على رموز (safeToken). لا يغيّر الأصل.
 */
export function scrubSecrets<T>(value: T, secrets: string[]): T {
  const all = [...new Set(secrets.flatMap(forms))].filter((v) => v.length >= 3);
  if (!all.length) return value;
  const re = new RegExp(all.map(escape).sort((a, b) => b.length - a.length).join('|'), 'gi');
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.replace(re, '***');
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const result = (r: unknown) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return walk(r);
    // النوع يبقى كما هو (به يُعرض ويُحفظ)، والقيمة تُمحى إلا إن كانت كودًا أو تسلسليًا
    const { value: v, resultType, ...rest } = r as Record<string, unknown>;
    const keep = CODE_RESULT_TYPES.has(String(resultType));
    return { ...(walk(rest) as object), resultType, ...(v !== undefined && { value: keep ? v : walk(v) }) };
  };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return walk(value) as T;
  const out = Object.fromEntries(Object.entries(withSafeCodes(value) as Record<string, unknown>).map(([k, x]) => {
    if (KEEP_TOP.has(k)) return [k, x];
    if (k === 'results' && Array.isArray(x)) return [k, x.map(result)];
    if (k === 'raw' && x && typeof x === 'object' && !Array.isArray(x)) {
      return [k, Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([rk, rx]) => [rk, KEEP_RAW_TOP.has(rk) ? rx : walk(rx)]))];
    }
    return [k, walk(x)];
  }));
  return out as T;
}
