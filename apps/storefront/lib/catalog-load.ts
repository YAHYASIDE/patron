/**
 * تحميل كل صفحات قائمة بتوازٍ محدود، مع إعادة محاولة الصفحة الفاشلة وحدها.
 *
 * كان المتجر يطلب الصفحة الأولى ثم كل الصفحات الباقية معًا (Promise.all)، فبلغت 58 طلبًا متزامنًا أنهكت مجمع
 * اتصالات الخادم، وفشل طلب واحد منها يُسقط الكتالوج كله. هنا: الصفحة الأولى (ومنها عدد الصفحات)، ثم الباقي
 * بعدد محدود من الطلبات في آن واحد، والصفحة التي تفشل لسبب عابر (انقطاع، 429، 5xx) تُعاد وحدها.
 *
 * وحدة صافية بلا React ولا عميل API، لتُختبر بـ node --test (test/catalog-load.test.mjs).
 */
export type PageResult<T> = { data: T[]; meta: { pages: number } };

export type LoadOptions = {
  /** عدد الصفحات التي تُطلب في آن واحد بعد الأولى. */
  concurrency: number;
  /**
   * انتظار قبل كل إعادة (مللي ثانية)؛ طوله = عدد الإعادات بعد المحاولة الأولى. يُضرب في عامل عشوائي بين
   * 0.5 و1.5، فلا يعيد كل الزوار الذين فشلوا معًا في اللحظة نفسها.
   */
  retryDelaysMs: number[];
  /** هل يستحق الخطأ إعادة المحاولة؟ خطأ دائم (400، 404) يُرمى فورًا. */
  isRetryable: (err: unknown) => boolean;
  /** مهلة Retry-After التي طلبها الخادم (429)، بالمللي ثانية، أو null. */
  retryAfterMs?: (err: unknown) => number | null | undefined;
  /** أطول مهلة Retry-After ننتظرها؛ أطول منها لا يُعاد الطلب فيها (سيرفض الخادم مرة أخرى). */
  maxRetryAfterMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

const MAX_RETRY_AFTER_MS = 10_000;

export type Loaded<T> = {
  items: T[];
  /** false حين بقيت صفحة فاشلة بعد كل الإعادات: تُعرض النتيجة ولا تُحفظ، فتُطلب كاملة في المرة التالية. */
  complete: boolean;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function withRetry<R>(run: () => Promise<R>, opts: LoadOptions): Promise<R> {
  const sleep = opts.sleep ?? wait;
  const random = opts.random ?? Math.random;
  const maxRetryAfter = opts.maxRetryAfterMs ?? MAX_RETRY_AFTER_MS;
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (attempt >= opts.retryDelaysMs.length || !opts.isRetryable(err)) throw err;
      let delay = opts.retryDelaysMs[attempt] * (0.5 + random());
      const asked = opts.retryAfterMs?.(err);
      if (typeof asked === 'number') {
        // الخادم طلب مهلة أطول مما ننتظر: إعادة الطلب قبلها تُرفض أيضًا
        if (asked > maxRetryAfter) throw err;
        delay = Math.max(delay, asked);
      }
      await sleep(Math.round(delay));
    }
  }
}

/**
 * الصفحة الأولى لازمة (فشلها بعد الإعادات يُرمى كما هو، ليقرر المتصل: خادم قديم يرد 400 مثلًا). صفحة لاحقة
 * تفشل بعد الإعادات لا تُسقط الباقي: تُعاد العناصر التي وصلت مع complete=false.
 */
export async function loadAllPages<T>(fetchPage: (page: number) => Promise<PageResult<T>>, opts: LoadOptions): Promise<Loaded<T>> {
  const first = await withRetry(() => fetchPage(1), opts);
  const pages = Math.max(1, first.meta.pages);
  const results: Array<T[] | null> = [first.data];
  let next = 2;
  let complete = true;

  const worker = async () => {
    while (next <= pages) {
      const page = next++;
      try {
        results[page - 1] = (await withRetry(() => fetchPage(page), opts)).data;
      } catch {
        results[page - 1] = null;
        complete = false;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, opts.concurrency), pages - 1) }, worker));

  return { items: results.flatMap((r) => r ?? []), complete };
}

/**
 * نتيجة تحميل الكتالوج لكل عملة، مشتركة بين كل ما يستعمل useCatalog في الزيارة. التحميل الكامل يبقى ما بقيت
 * الصفحة. الفاشل أو الناقص صفحةً يبقى `retryMs` (30 ثانية) فقط: لا تعيد كل صفحة تفتحها التحميل كله فورًا
 * على خادم مضغوط، ثم يُطلب من جديد. زر «إعادة المحاولة» يمحوه قبل ذلك (forgetFailed).
 */
export class LoadMemo<T> {
  private entries = new Map<string, { value: Promise<Loaded<T>>; badUntil?: number }>();
  private readonly retryMs: number;
  private readonly now: () => number;

  // حقول عادية لا خصائص في المُنشئ: الاختبار يشغّل الملف بإزالة الأنواع في Node وحدها
  constructor(retryMs = 30_000, now: () => number = Date.now) {
    this.retryMs = retryMs;
    this.now = now;
  }

  get(key: string, load: () => Promise<Loaded<T>>): Promise<Loaded<T>> {
    const hit = this.entries.get(key);
    if (hit && (hit.badUntil === undefined || hit.badUntil > this.now())) return hit.value;
    const entry: { value: Promise<Loaded<T>>; badUntil?: number } = { value: load() };
    this.entries.set(key, entry);
    entry.value.then(
      (r) => {
        if (!r.complete) entry.badUntil = this.now() + this.retryMs;
      },
      () => {
        entry.badUntil = this.now() + this.retryMs;
      },
    );
    return entry.value;
  }

  /** يمحو نتيجة فاشلة أو ناقصة (زر «إعادة المحاولة»)؛ التحميل الكامل أو الجاري يبقى. */
  forgetFailed(key: string): void {
    if (this.entries.get(key)?.badUntil !== undefined) this.entries.delete(key);
  }
}
