/**
 * تخزين مؤقت قصير في ذاكرة الخادم لصفحات كتالوج المتجر (view=store).
 *
 * لماذا: كل زائر للمتجر كان يطلب الكتالوج كله، وكل صفحة تمسح جدول المنتجات وتفرزه ثم تعدّه، فانشغل مجمع
 * اتصالات قاعدة البيانات (5 اتصالات في الإنتاج) وانتهت مهلته (P2024). الصفحة نفسها بالعملة نفسها واحدة لكل
 * الزوار، فتُحسب مرة كل `ttlMs` مهما كثر الزوار، والطلبات المتزامنة على مفتاح واحد تنتظر الحساب نفسه.
 *
 * - المفتاح يحمل العملة والشروط المطبّعة فقط (storeCacheKey)، فلا تُعطى صفحة بعملة لطلب بعملة أخرى.
 * - الفشل لا يُخزَّن: الطلب التالي يحاول من جديد.
 * - عدد المفاتيح ومجموع الصفوف محدودان (`maxEntries`، `maxWeight`). المفتاح الذي طُلب مرة ثانية «محمي»:
 *   يُطرد بعد كل المفاتيح التي طُلبت مرة واحدة، فلا تطرد مفاتيح غريبة متنوّعة صفحات المتجر الحقيقية.
 * - الحسابات غير المخزّنة محدودة التزامن (`maxLoads`) بطابور محدود (`maxWaiting`)، وما زاد يُرفض
 *   (StoreCacheBusyError) بدل أن يستنزف اتصالات المجمع. صفحة محفوظة انتهت مدتها لا تُرفض بذلك: تُعطى نسختها
 *   المنتهية (حتى `maxStaleMs` من عمرها) ويُجرَّب تحديثها لاحقًا.
 * - عرض السعر (quote) يعيد التسعير من قاعدة البيانات دائمًا، فلا يُحاسَب زبون بسعر مخزّن هنا.
 */
export class StoreCacheBusyError extends Error {
  constructor() {
    super('store cache: too many pages loading');
  }
}

export interface StoreCacheOptions<T> {
  ttlMs: number;
  maxEntries: number;
  /** مجموع الأوزان المسموح: صفحة من 1000 منتج تشغل نحو 2 ميغابايت، فالحد بالصفوف لا بعدد المفاتيح وحده. */
  maxWeight?: number;
  /** وزن القيمة بعد اكتمالها (عدد الصفوف). */
  weigh?: (value: T) => number;
  /** حسابات غير مخزّنة في آن واحد. */
  maxLoads?: number;
  /** حسابات تنتظر دورها؛ ما زاد يُرفض فورًا. */
  maxWaiting?: number;
  /**
   * أقصى عمر لنسخة منتهية تُعطى بدل الجديدة حين يفشل تحديثها أو لا يجد دورًا (الطابور ممتلئ): مهاجم يملأ
   * الطابور بمفاتيح أخرى لا يعطّل صفحات المتجر المحفوظة. 0 = لا نسخ منتهية.
   */
  maxStaleMs?: number;
  /** بعد تحديث فاشل تبقى النسخة المنتهية هذه المدة، ثم يُجرَّب التحديث من جديد. */
  staleRetryMs?: number;
  now?: () => number;
}

/** bornAt: لحظة اكتمال الحساب (غائب ما دام جاريًا). */
type Entry<T> = { value: Promise<T>; expiresAt: number; weight: number; hot: boolean; bornAt?: number };

export class StoreCache<T> {
  private entries = new Map<string, Entry<T>>();
  private weight = 0;
  private running = 0;
  private waiting: Array<() => void> = [];
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxWeight: number;
  private readonly weigh: (value: T) => number;
  private readonly maxLoads: number;
  private readonly maxWaiting: number;
  private readonly maxStaleMs: number;
  private readonly staleRetryMs: number;
  private readonly now: () => number;

  constructor(o: StoreCacheOptions<T>) {
    this.ttlMs = o.ttlMs;
    this.maxEntries = o.maxEntries;
    this.maxWeight = o.maxWeight ?? Number.POSITIVE_INFINITY;
    this.weigh = o.weigh ?? (() => 0);
    this.maxLoads = o.maxLoads ?? Number.POSITIVE_INFINITY;
    this.maxWaiting = o.maxWaiting ?? Number.POSITIVE_INFINITY;
    this.maxStaleMs = o.maxStaleMs ?? 0;
    this.staleRetryMs = o.staleRetryMs ?? 5_000;
    this.now = o.now ?? Date.now;
  }

  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > this.now()) {
      // طُلب مرة أخرى: محمي، ويصير الأحدث استعمالًا
      hit.hot = true;
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit.value;
    }
    if (hit) this.drop(key);
    // نسخة منتهية حديثة بما يكفي: تُعطى إن فشل تحديثها أو لم يجد دورًا، ولا تُحذف
    const stale = hit?.bornAt !== undefined && this.now() - hit.bornAt <= this.maxStaleMs ? hit : undefined;

    // الحساب الجاري يُشارَك: لا ينتهي قبل أن يكتمل (Infinity)، ثم تبدأ مدته من لحظة اكتماله.
    // مفتاح انتهت مدته طُلب مرة أخرى، فيبقى محميًا
    const refresh = this.gated(load);
    const entry: Entry<T> = {
      value: stale ? refresh.catch(() => stale.value) : refresh,
      expiresAt: Number.POSITIVE_INFINITY,
      weight: 0,
      hot: !!hit,
    };
    this.entries.set(key, entry);
    refresh.then(
      (value) => {
        if (this.entries.get(key) !== entry) return;
        entry.bornAt = this.now();
        entry.expiresAt = entry.bornAt + this.ttlMs;
        entry.weight = this.weigh(value);
        this.weight += entry.weight;
        this.evict(key);
      },
      () => {
        if (this.entries.get(key) !== entry) return;
        this.drop(key);
        if (!stale) return;
        // تبقى النسخة المنتهية قليلًا ثم يُجرَّب تحديثها؛ عمرها (bornAt) لا يتجدد، فلا تبقى أكثر من maxStaleMs
        stale.expiresAt = this.now() + this.staleRetryMs;
        this.entries.set(key, stale);
        this.weight += stale.weight;
        this.evict(key);
      },
    );
    this.evict(key);
    return entry.value;
  }

  /** حساب بدور: `maxLoads` في آن واحد، والباقي ينتظر في طابور لا يتجاوز `maxWaiting`. */
  private async gated(load: () => Promise<T>): Promise<T> {
    if (this.running < this.maxLoads) {
      this.running++;
    } else {
      if (this.waiting.length >= this.maxWaiting) throw new StoreCacheBusyError();
      // الدور يُسلَّم من الحساب المنتهي مباشرة (running لا يتغيّر)
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    try {
      return await load();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  /**
   * يحذف حتى يعود العدد والوزن تحت حدّيهما: المفاتيح المطلوبة مرة واحدة أولًا (الأقدم فالأحدث)، ثم المحمية
   * الأقدم استعمالًا. لا يحذف المفتاح الذي أُضيف للتو.
   */
  private evict(keep: string) {
    for (const hot of [false, true]) {
      for (const [key, entry] of this.entries) {
        if (this.entries.size <= this.maxEntries && this.weight <= this.maxWeight) return;
        if (key !== keep && entry.hot === hot) this.drop(key);
      }
    }
  }

  private drop(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.weight -= entry.weight;
    this.entries.delete(key);
  }

  /** عدد المفاتيح المحفوظة الآن ومجموع أوزانها والحسابات الجارية (للاختبارات والقياس). */
  get size(): number {
    return this.entries.size;
  }
  get totalWeight(): number {
    return this.weight;
  }
  get loading(): number {
    return this.running;
  }
  has(key: string): boolean {
    const e = this.entries.get(key);
    return !!e && e.expiresAt > this.now();
  }
}

/** مفتاح صفحة عرض المتجر: العملة ووضع التجربة والصفحة والأقسام المستبعدة المطبّعة (storeViewQuery)، لا غير. */
export function storeCacheKey(currency: string, trial: boolean, q: { page: number; excludeCategory?: string }): string {
  return JSON.stringify([currency, trial, q.page, q.excludeCategory ?? null]);
}
