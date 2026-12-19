/**
 * قراءة تفاصيل عروض الشحن المباشر من ردود المورّدين (Bulk Epin وFazerCards) كما هي: حقول المستلم مع خياراتها،
 * وعلامات «تسليم يدوي» و«مبلغ حر». شكل هذه التفاصيل غير موثّق بدقة عند المورّدين، فالقراءة متسامحة: ما لا
 * يُفهم يُترك، ولا يُخمَّن خيار ولا علامة. دوال صافية يستعملها المحوّلان واستيراد الشحن (supplier-topups.ts).
 */

/** حقل يملؤه الزبون كما يطلبه المورّد. */
export interface TopupField {
  key: string;
  label?: string;
  type?: string;
  required: boolean;
  /** خيارات ثابتة (قائمة خوادم مثلًا)، إن أعطاها المورّد. */
  options?: Array<{ value: string; label?: string }>;
}

type Obj = Record<string, unknown>;

const text = (v: unknown): string | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
};

/** أقصى عدد خيارات يُحفظ لحقل واحد. */
const MAX_OPTIONS = 300;

/**
 * خيارات الحقل: مصفوفة نصوص، أو كائنات { value|id|key|code , label|name|title }، أو كائن { قيمة: اسم }.
 * المفاتيح المقبولة: options، values، choices، items، servers.
 */
export function fieldOptions(raw: Obj): Array<{ value: string; label?: string }> | undefined {
  const src = raw.options ?? raw.values ?? raw.choices ?? raw.items ?? raw.servers;
  const out: Array<{ value: string; label?: string }> = [];
  const seen = new Set<string>();
  const push = (value: string | undefined, label: string | undefined) => {
    if (!value || seen.has(value) || out.length >= MAX_OPTIONS) return;
    seen.add(value);
    out.push(label && label !== value ? { value, label } : { value });
  };
  if (Array.isArray(src)) {
    for (const o of src) {
      if (typeof o === 'string' || typeof o === 'number') push(text(o), undefined);
      else if (o && typeof o === 'object') {
        const r = o as Obj;
        push(text(r.value) ?? text(r.id) ?? text(r.key) ?? text(r.code), text(r.label) ?? text(r.name) ?? text(r.title));
      }
    }
  } else if (src && typeof src === 'object') {
    for (const [k, v] of Object.entries(src as Obj)) push(text(k), text(v));
  }
  return out.length ? out : undefined;
}

/** حقل من رد المورّد ← TopupField، أو null بلا مفتاح. `defaultRequired`: FazerCards لا يذكر الإلزام (كل حقوله تُرسل). */
export function topupField(raw: unknown, defaultRequired: boolean): TopupField | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Obj;
  const key = text(r.key) ?? text(r.name);
  if (!key) return null;
  const options = fieldOptions(r);
  return {
    key,
    ...(text(r.label) && { label: text(r.label) }),
    ...(text(r.type) && { type: text(r.type) }),
    required: typeof r.required === 'boolean' ? r.required : defaultRequired,
    ...(options && { options }),
  };
}

/** العرض يُسلَّم يدويًا عند المورّد (لا شحن آلي فوري). */
export function rawManual(raw: Obj): boolean {
  if (raw.manual === true || raw.is_manual === true || raw.manual_delivery === true) return true;
  return ['delivery', 'delivery_type', 'fulfillment', 'fulfilment', 'type', 'mode'].some((k) => /manual/i.test(text(raw[k]) ?? ''));
}

/** العرض بمبلغ يختاره المشتري (مدى حر) لا قيمة ثابتة. */
export function rawFreeRange(raw: Obj): boolean {
  if (raw.custom_amount === true || raw.is_range === true || raw.range === true || raw.open_amount === true) return true;
  const keys = ['min_amount', 'max_amount', 'amount_min', 'amount_max', 'min_value', 'max_value', 'min_price', 'max_price'];
  return keys.some((k) => raw[k] !== undefined && raw[k] !== null && raw[k] !== '');
}

// ─── المرادفات وملء الحقول ───

/**
 * مرادفات حقيقية فقط (مراجعة المال، 19 ديسمبر 2026): رقم حساب اللعبة بأسمائه المختلفة، ورقم الخادم أو المنطقة.
 * غيرها (username، bigo_id، role_id، character_id، riot_id، البريد، كلمة السر…) لا يُملأ إلا بمفتاحه نفسه:
 * ملء role_id برقم اللاعب كان سيشحن حسابًا آخر.
 */
export const ACCOUNT_SYNONYMS = ['player_id', 'user_id', 'uid', 'id', 'account_id', 'game_user_id', 'gameUserId'] as const;
export const ZONE_SYNONYMS = ['zone_id', 'server_id', 'server', 'zone', 'gameServerId'] as const;

/** مجموعة مرادفات المفتاح، أو null (يُملأ بمفتاحه وحده). */
export function synonymGroup(key: string): 'account' | 'zone' | null {
  if ((ACCOUNT_SYNONYMS as readonly string[]).includes(key)) return 'account';
  if ((ZONE_SYNONYMS as readonly string[]).includes(key)) return 'zone';
  return null;
}

/** قيمة حقل المورّد من مدخلات الزبون: المفتاح نفسه، ثم مرادفه الحقيقي فقط. */
export function aliasValue(key: string, inputs: Record<string, string>): string | undefined {
  const own = inputs[key]?.trim();
  if (own) return key === 'username' ? own.replace(/^@+/, '') : own;
  const group = synonymGroup(key);
  const list: readonly string[] = group === 'account' ? ACCOUNT_SYNONYMS : group === 'zone' ? ZONE_SYNONYMS : [];
  for (const k of list) {
    const v = inputs[k]?.trim();
    if (v) return v;
  }
  return undefined;
}

/** حقل في لعبة المتجر كما يُقرأ من inputSchema. */
export interface SchemaField {
  key: string;
  required?: boolean;
  options?: Array<{ value: string }>;
}

/** حقل الموافقة على بيانات الدخول: في لعبة المتجر فقط، لا يُرسل إلى المورّد. */
export const CONSENT_KEY = 'login_consent';

const optionSet = (o?: Array<{ value: string }>) => (o?.length ? [...new Set(o.map((x) => x.value))].sort().join('\u0001') : null);

/**
 * هل تملأ حقول لعبة المتجر كل حقول المورّد الإلزامية بالقيمة الصحيحة؟ المفتاح نفسه أو مرادفه الحقيقي، وإن كان
 * لأحدهما قائمة خيارات فالقائمتان متطابقتان تمامًا (خادم «1» عند مورّد ليس «Asia» عند آخر).
 */
export function fieldsFit(supplierFields: Array<{ key: string; required: boolean; options?: Array<{ value: string }> }>, schema: SchemaField[]): boolean {
  const byKey = new Map(schema.filter((f) => f.key !== CONSENT_KEY).map((f) => [f.key, f]));
  for (const f of supplierFields) {
    if (!f.required) continue;
    let target = byKey.get(f.key);
    if (!target) {
      const group = synonymGroup(f.key);
      const list: readonly string[] = group === 'account' ? ACCOUNT_SYNONYMS : group === 'zone' ? ZONE_SYNONYMS : [];
      // المرادف الذي يختاره الملء عند الشراء (الأول الموجود)
      const k = list.find((x) => byKey.has(x));
      target = k ? byKey.get(k) : undefined;
    }
    if (!target) return false;
    const a = optionSet(f.options);
    const b = optionSet(target.options);
    if ((a !== null || b !== null) && a !== b) return false;
  }
  return true;
}
