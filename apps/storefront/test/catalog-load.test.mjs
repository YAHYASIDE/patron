// تحميل الكتالوج بتوازٍ محدود مع إعادة الصفحة الفاشلة وحدها (إصلاح انفجار الطلبات، 19 ديسمبر 2026).
// يُشغَّل بـ node --test مباشرة على lib/catalog-load.ts (إزالة الأنواع المدمجة في Node 22).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { loadAllPages } = await import('../lib/catalog-load.ts');

class HttpError extends Error {
  constructor(status) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

const opts = (over = {}) => ({
  concurrency: 3,
  retryDelaysMs: [1, 1],
  isRetryable: (err) => err.status === 0 || err.status === 429 || err.status >= 500,
  sleep: async () => {},
  ...over,
});

/** خادم وهمي: `pages` صفحة، كل صفحة فيها عنصران، و`fail(page, attempt)` يقرر الخطأ. */
function server(pages, fail = () => null) {
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const attempts = new Map();
  const fetchPage = async (page) => {
    const attempt = (attempts.get(page) ?? 0) + 1;
    attempts.set(page, attempt);
    calls.push(page);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 2));
    inFlight--;
    const status = fail(page, attempt);
    if (status !== null) throw new HttpError(status);
    return { data: [`p${page}a`, `p${page}b`], meta: { pages } };
  };
  return { fetchPage, calls, attempts, get maxInFlight() { return maxInFlight; } };
}

test('loads every page in order with at most `concurrency` requests at a time', async () => {
  const s = server(12);
  const r = await loadAllPages(s.fetchPage, opts());
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 24);
  assert.deepEqual(r.items.slice(0, 4), ['p1a', 'p1b', 'p2a', 'p2b']);
  assert.deepEqual(r.items.slice(-2), ['p12a', 'p12b']);
  assert.equal(s.calls.length, 12);
  assert.ok(s.maxInFlight <= 3, `max in flight ${s.maxInFlight}`);
});

test('a page that fails once (503, pool timeout) is retried alone and the load stays complete', async () => {
  const s = server(6, (page, attempt) => (page === 4 && attempt === 1 ? 503 : null));
  const r = await loadAllPages(s.fetchPage, opts());
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 12);
  assert.equal(s.attempts.get(4), 2);
  for (const p of [1, 2, 3, 5, 6]) assert.equal(s.attempts.get(p), 1);
});

test('a page that keeps failing does not drop the others: the rest arrives, marked incomplete', async () => {
  const s = server(5, (page) => (page === 3 ? 500 : null));
  const r = await loadAllPages(s.fetchPage, opts());
  assert.equal(r.complete, false);
  assert.deepEqual(r.items, ['p1a', 'p1b', 'p2a', 'p2b', 'p4a', 'p4b', 'p5a', 'p5b']);
  assert.equal(s.attempts.get(3), 3); // المحاولة الأولى + إعادتان
});

test('a 429 on a later page is retried too', async () => {
  const s = server(3, (page, attempt) => (page === 2 && attempt < 3 ? 429 : null));
  const r = await loadAllPages(s.fetchPage, opts());
  assert.equal(r.complete, true);
  assert.equal(s.attempts.get(2), 3);
});

test('a 400 on the first page is thrown at once (old server: the caller falls back)', async () => {
  const s = server(3, (page) => (page === 1 ? 400 : null));
  await assert.rejects(loadAllPages(s.fetchPage, opts()), (err) => err.status === 400);
  assert.deepEqual(s.calls, [1]);
});

test('a first page that never answers fails the load after its retries', async () => {
  const s = server(3, (page) => (page === 1 ? 0 : null));
  await assert.rejects(loadAllPages(s.fetchPage, opts()), (err) => err.status === 0);
  assert.equal(s.attempts.get(1), 3);
});

test('one page only: no extra requests', async () => {
  const s = server(1);
  const r = await loadAllPages(s.fetchPage, opts());
  assert.deepEqual(r, { items: ['p1a', 'p1b'], complete: true });
  assert.deepEqual(s.calls, [1]);
});
