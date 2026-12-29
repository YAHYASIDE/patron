import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureRef, storedRef, withRef } from '../lib/ref-store.ts';

function browserFixture(t) {
  const storage = new Map();
  t.mock.method(Date, 'now', () => 1800000000000);
  const previous = Object.fromEntries(['window', 'document', 'localStorage'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { cookie: '' } });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } });
  t.after(() => {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor === undefined) delete globalThis[key];
      else Object.defineProperty(globalThis, key, descriptor);
    }
  });
}

test('رابط المنتج يسجل رمز المندوب لأول تسجيل، ولا يستبدل الإحالة الأولى', (t) => {
  browserFixture(t);
  captureRef(new URL('https://example.test/products/product-id?ref=AGENT1').search);
  assert.equal(storedRef(), 'AGENT1');
  captureRef(new URL('https://example.test/products/other?ref=AGENT2').search);
  assert.deepEqual(withRef({ phone: 'test' }), { phone: 'test', ref: 'AGENT1' });
});

test('الإحالة محفوظة عند تحويل رابط المنتج إلى صفحة التسجيل', (t) => {
  browserFixture(t);
  captureRef('?' + new URLSearchParams({ next: '/products/product-id?ref=AGENT3' }));
  assert.equal(storedRef(), 'AGENT3');
});

test('عقد واجهة المندوب: الرابط من المنتج المختار ورمز حسابه، والمنتجات المتوفرة فقط', () => {
  const source = readFileSync(new URL('../app/(shop)/agent/page.tsx', import.meta.url), 'utf8');
  assert.ok(source.includes('a.isActive && <ProductShare code={a.code}'));
  assert.ok(source.includes('filter((p) => p.inStock === true)'));
  assert.ok(source.includes('/products/${encodeURIComponent(picked.id)}?ref=${encodeURIComponent(code)}'));
});
