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
