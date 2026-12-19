'use client';

/** A tiny localStorage-backed cart store with a cached snapshot + subscribe API. */

/**
 * `sensitive`: بيانات دخول حساب الزبون (كلمة السر، البريد). قيمتها لا تُكتب أبدًا في localStorage ولا تظهر على
 * الشاشة: تبقى في ذاكرة الصفحة فقط (vault) حتى عرض السعر، وبعد إعادة تحميل الصفحة يُطلب إدخالها من جديد.
 */
export type CartInput = { key: string; value: string; sensitive?: boolean };

export type CartItem = {
  productId: string;
  sku: string;
  nameAr: string;
  /** The English name too, so the cart reads in French or English after a language switch. */
  nameEn?: string;
  imageUrl?: string | null;
  unitPrice: string; // in `currency`
  currency: string;
  quantity: number;
  gameId?: string | null;
  delivery?: string;
  maxPerOrder?: number | null;
  inputs?: CartInput[];
  /** مفتاح بيانات الدخول في ذاكرة الصفحة (vault) لسطر فيه حقل حساس. */
  secretRef?: string;
};

const KEY = 'patron_cart';
/** ما يُعرض مكان قيمة حساسة. */
export const HIDDEN_VALUE = 'محجوب';

// بيانات الدخول في الذاكرة فقط: لا تُحفظ، وتضيع بإعادة تحميل الصفحة (عمدًا)
const vault = new Map<string, Record<string, string>>();

/** السطر كما يُحفظ: كل قيمة حساسة فارغة (ولو جاءت من نسخة قديمة في localStorage). */
function stripSecrets(item: CartItem): CartItem {
  if (!item.inputs?.some((i) => i.sensitive)) return item;
  return { ...item, inputs: item.inputs.map((i) => (i.sensitive ? { key: i.key, value: '', sensitive: true } : i)) };
}

function newRef(): string {
  // مرجع داخلي في ذاكرة الصفحة فقط؛ عشوائية التشفير متاحة في كل المتصفحات الحديثة وفي Node
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  return Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}
const listeners = new Set<() => void>();

// Cached snapshot: a STABLE reference so useSyncExternalStore does not loop.
// Replaced wholesale on every mutation.
let state: CartItem[] | null = null;

function load(): CartItem[] {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as CartItem[]).map(stripSecrets) : [];
  } catch {
    return [];
  }
}

function snapshot(): CartItem[] {
  if (state === null) state = load();
  return state;
}

function commit(items: CartItem[]) {
  state = items.map(stripSecrets);
  // سطر حُذف: تُنسى بيانات دخوله
  const live = new Set(state.map((i) => i.secretRef).filter(Boolean));
  for (const ref of vault.keys()) if (!live.has(ref)) vault.delete(ref);
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

// A line is unique by product + its inputs (e.g. a specific player ID), so the
// same product with different inputs stays separate.
function lineKey(item: Pick<CartItem, 'productId' | 'inputs' | 'secretRef'>): string {
  // القيم الحساسة لا تدخل المفتاح (يظهر في عناوين الأزرار وأدوات المطوّر): سطر فيه بيانات دخول فريد بمرجعه
  const inputs = (item.inputs ?? [])
    .filter((i) => !i.sensitive)
    .map((i) => `${i.key}=${i.value}`)
    .sort()
    .join('&');
  return `${item.productId}|${inputs}${item.secretRef ? `|#${item.secretRef}` : ''}`;
}

export const cart = {
  items: snapshot,
  count(): number {
    return snapshot().reduce((n, i) => n + i.quantity, 0);
  },
  total(): { amount: number; currency: string } {
    const items = snapshot();
    const amount = items.reduce((s, i) => s + parseFloat(i.unitPrice) * i.quantity, 0);
    return { amount, currency: items[0]?.currency ?? 'USD' };
  },
  add(item: CartItem) {
    const secrets = (item.inputs ?? []).filter((i) => i.sensitive);
    if (secrets.length) {
      const ref = newRef();
      vault.set(ref, Object.fromEntries(secrets.map((i) => [i.key, i.value])));
      item = { ...item, secretRef: ref };
    }
    const items = snapshot().slice();
    const key = lineKey(item);
    const idx = items.findIndex((i) => lineKey(i) === key);
    const cap = item.maxPerOrder ?? Infinity;
    if (idx >= 0) {
      items[idx] = { ...items[idx], quantity: Math.min(items[idx].quantity + item.quantity, cap) };
    } else {
      items.push({ ...item, quantity: Math.min(item.quantity, cap) });
    }
    commit(items);
  },
  setQuantity(key: string, quantity: number) {
    const items = snapshot().map((i) => {
      if (lineKey(i) !== key) return i;
      const cap = i.maxPerOrder ?? Infinity;
      return { ...i, quantity: Math.max(1, Math.min(quantity, cap)) };
    });
    commit(items);
  },
  remove(key: string) {
    commit(snapshot().filter((i) => lineKey(i) !== key));
  },
  clear() {
    commit([]);
  },
  /** Replace line prices (e.g. after a currency switch); `null` keeps a line as it is. */
  reprice(fn: (item: CartItem) => Pick<CartItem, 'unitPrice' | 'currency'> | null) {
    commit(snapshot().map((i) => ({ ...i, ...(fn(i) ?? {}) })));
  },
  keyOf: lineKey,
  /** سطر فيه حقل حساس لم تعد قيمته في ذاكرة الصفحة (أُعيد تحميلها): يجب إدخالها من جديد. */
  needsSecrets(item: CartItem): boolean {
    return !!item.inputs?.some((i) => i.sensitive) && !(item.secretRef && vault.has(item.secretRef));
  },
  /** مدخلات السطر لعرض السعر: الحساسة من ذاكرة الصفحة. */
  quoteInputs(item: CartItem): Array<{ key: string; value: string }> {
    const secret = (item.secretRef && vault.get(item.secretRef)) || {};
    return (item.inputs ?? []).map((i) => ({ key: i.key, value: i.sensitive ? secret[i.key] ?? '' : i.value }));
  },
  /** ما يُعرض للزبون من مدخلات السطر: الحساسة «محجوب». */
  shownInputs(item: CartItem, hidden = HIDDEN_VALUE): string {
    return (item.inputs ?? []).map((i) => (i.sensitive ? hidden : i.value)).filter(Boolean).join(' · ');
  },
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

/** A cart line's name in the page's language (lines saved before names were kept in both show as saved). */
export function lineName(it: Pick<CartItem, 'nameAr' | 'nameEn'>, lang: string): string {
  return lang === 'ar' ? it.nameAr : it.nameEn || it.nameAr;
}
