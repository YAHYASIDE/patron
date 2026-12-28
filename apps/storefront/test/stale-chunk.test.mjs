// صفحة قديمة بعد النشر: تُعاد مرة واحدة، ولا حلقة إعادة.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { isStaleChunk, shouldReload, RELOAD_GAP_MS } = await import('../lib/stale-chunk.ts');

const named = Object.assign(new Error('x'), { name: 'ChunkLoadError' });

test('يعرف خطأ تحميل الجزء وحده', () => {
  assert.equal(isStaleChunk(named), true);
  assert.equal(isStaleChunk(new Error('Loading chunk 812 failed.')), true);
  assert.equal(isStaleChunk(new Error('Failed to fetch dynamically imported module: https://x/y.js')), true);
  assert.equal(isStaleChunk(new Error('Cannot read properties of undefined')), false);
  assert.equal(isStaleChunk(null), false);
});

test('إعادة واحدة خلال المدة، ولا إعادة بلا تخزين', () => {
  const data = new Map();
  const store = () => ({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) });
  assert.equal(shouldReload(named, store, 1_000_000), true);
  assert.equal(shouldReload(named, store, 1_000_500), false);
  assert.equal(shouldReload(named, store, 1_000_000 + RELOAD_GAP_MS), true);
  assert.equal(shouldReload(named, () => { throw new Error('blocked'); }, 5_000_000), false);
});
