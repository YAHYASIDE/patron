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
  /** انتظار قبل كل إعادة (مللي ثانية)؛ طوله = عدد الإعادات بعد المحاولة الأولى. */
  retryDelaysMs: number[];
  /** هل يستحق الخطأ إعادة المحاولة؟ خطأ دائم (400، 404) يُرمى فورًا. */
  isRetryable: (err: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
};

export type Loaded<T> = {
  items: T[];
  /** false حين بقيت صفحة فاشلة بعد كل الإعادات: تُعرض النتيجة ولا تُحفظ، فتُطلب كاملة في المرة التالية. */
  complete: boolean;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function withRetry<R>(run: () => Promise<R>, opts: LoadOptions): Promise<R> {
  const sleep = opts.sleep ?? wait;
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (attempt >= opts.retryDelaysMs.length || !opts.isRetryable(err)) throw err;
      await sleep(opts.retryDelaysMs[attempt]);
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
