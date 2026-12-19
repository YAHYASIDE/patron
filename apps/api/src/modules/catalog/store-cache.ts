/**
 * تخزين مؤقت قصير في ذاكرة الخادم لصفحات كتالوج المتجر (view=store).
 *
 * لماذا: كل زائر للمتجر كان يطلب الكتالوج كله، وكل صفحة تمسح جدول المنتجات وتفرزه ثم تعدّه، فانشغل مجمع
 * اتصالات قاعدة البيانات (5 اتصالات في الإنتاج) وانتهت مهلته (P2024). الصفحة نفسها بالعملة نفسها واحدة لكل
 * الزوار، فتُحسب مرة كل `ttlMs` مهما كثر الزوار، والطلبات المتزامنة على مفتاح واحد تنتظر الحساب نفسه.
 *
 * - المفتاح يحمل العملة وكل شروط الاستعلام (storeCacheKey)، فلا تُعطى صفحة بعملة لطلب بعملة أخرى.
 * - الفشل لا يُخزَّن: الطلب التالي يحاول من جديد.
 * - عدد المفاتيح ومجموع الصفوف محدودان (`maxEntries`، `maxWeight`)، ويُحذف الأقدم أولًا، فلا تكبر الذاكرة
 *   بتنويع الاستعلامات.
 * - عرض السعر (quote) يعيد التسعير من قاعدة البيانات دائمًا، فلا يُحاسَب زبون بسعر مخزّن هنا.
 */
export class StoreCache<T> {
  private entries = new Map<string, { value: Promise<T>; expiresAt: number; weight: number }>();
  private weight = 0;

  /**
   * @param weigh وزن القيمة بعد اكتمالها (عدد الصفوف)، و`maxWeight` مجموع الأوزان المسموح: صفحة من 1000 منتج
   *   تشغل نحو 2 ميغابايت، فالحد بالصفوف لا بعدد المفاتيح وحده.
   */
  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly maxWeight = Number.POSITIVE_INFINITY,
    private readonly weigh: (value: T) => number = () => 0,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string, load: () => Promise<T>): Promise<T> {
    const t = this.now();
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > t) return hit.value;
    if (hit) this.drop(key);

    // الحساب الجاري يُشارَك: لا ينتهي قبل أن يكتمل (Infinity)، ثم تبدأ مدته من لحظة اكتماله
    const entry = { value: load(), expiresAt: Number.POSITIVE_INFINITY, weight: 0 };
    this.entries.set(key, entry);
    entry.value.then(
      (value) => {
        if (this.entries.get(key) !== entry) return;
        entry.expiresAt = this.now() + this.ttlMs;
        entry.weight = this.weigh(value);
        this.weight += entry.weight;
        this.evict(key);
      },
      () => {
        if (this.entries.get(key) === entry) this.drop(key);
      },
    );
    this.evict(key);
    return entry.value;
  }

  /** يحذف الأقدم أولًا حتى يعود العدد والوزن تحت حدّيهما، ولا يحذف المفتاح الذي أُضيف للتو. */
  private evict(keep: string) {
    for (const key of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries && this.weight <= this.maxWeight) return;
      if (key !== keep) this.drop(key);
    }
  }

  private drop(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.weight -= entry.weight;
    this.entries.delete(key);
  }

  /** عدد المفاتيح المحفوظة الآن ومجموع أوزانها (للاختبارات والقياس). */
  get size(): number {
    return this.entries.size;
  }
  get totalWeight(): number {
    return this.weight;
  }
}

/** شروط الاستعلام التي تغيّر محتوى الصفحة، بترتيب ثابت. أي شرط جديد في findStorePage يُضاف هنا. */
export interface StoreQueryKey {
  page: number;
  limit: number;
  search?: string;
  categoryId?: string;
  category?: string;
  excludeCategory?: string;
  brand?: string;
  area?: string;
  gameId?: string;
  type?: string;
  isFeatured?: boolean;
}

export function storeCacheKey(currency: string, trial: boolean, q: StoreQueryKey): string {
  return JSON.stringify([
    currency, trial, q.page, q.limit, q.search ?? null, q.categoryId ?? null, q.category ?? null,
    q.excludeCategory ?? null, q.brand ?? null, q.area ?? null, q.gameId ?? null, q.type ?? null, q.isFeatured ?? null,
  ]);
}
