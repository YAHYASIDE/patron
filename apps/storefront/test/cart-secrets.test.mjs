// السلّة لا تحفظ بيانات دخول الزبون أبدًا (مراجعة الأمان، 19 ديسمبر 2026).
// يُشغَّل بـ node --test مباشرة على lib/cart.ts (إزالة الأنواع المدمجة في Node 22).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const { cart } = await import('../lib/cart.ts');

const SECRET = 'Hunter2!Pass';
const EMAIL = 'me@example.com';
const line = () => ({
  productId: 'p1', sku: 'BF-TU-1', nameAr: 'شحن', unitPrice: '2', currency: 'USD', quantity: 1, maxPerOrder: 1,
  inputs: [
    { key: 'email', value: EMAIL, sensitive: true },
    { key: 'password', value: SECRET, sensitive: true },
    { key: 'server', value: 'eu' },
    { key: 'login_consent', value: 'yes' },
  ],
});

beforeEach(() => cart.clear());

test('patron_cart never contains a sensitive value', () => {
  cart.add(line());
  const raw = store.get('patron_cart');
  assert.ok(raw);
  assert.ok(!raw.includes(SECRET));
  assert.ok(!raw.includes(EMAIL));
  assert.ok(raw.includes('eu'));
});

test('line keys and the shown text never carry a sensitive value', () => {
  cart.add(line());
  const [it] = cart.items();
  const key = cart.keyOf(it);
  assert.ok(!key.includes(SECRET) && !key.includes(EMAIL));
  assert.equal(cart.shownInputs(it), 'محجوب · محجوب · eu · yes');
});

test('the quote gets the secrets from page memory only', () => {
  cart.add(line());
  const [it] = cart.items();
  assert.equal(cart.needsSecrets(it), false);
  assert.deepEqual(cart.quoteInputs(it), [
    { key: 'email', value: EMAIL }, { key: 'password', value: SECRET }, { key: 'server', value: 'eu' }, { key: 'login_consent', value: 'yes' },
  ]);
});

test('after a reload (no memory) the secrets are asked again, and old stored values are stripped', () => {
  store.set('patron_cart', JSON.stringify([{ ...line(), secretRef: 'gone' }]));
  // محاكاة إعادة تحميل: نسخة جديدة من الوحدة تقرأ localStorage من جديد
  return import(`../lib/cart.ts?reload=${Date.now()}`).then(({ cart: fresh }) => {
    const [it] = fresh.items();
    assert.equal(fresh.needsSecrets(it), true);
    assert.ok(!JSON.stringify(it).includes(SECRET));
    fresh.setQuantity(fresh.keyOf(it), 1);
    assert.ok(!store.get('patron_cart').includes(SECRET));
  });
});

test('removing the line forgets its secrets', () => {
  cart.add(line());
  const [it] = cart.items();
  cart.remove(cart.keyOf(it));
  assert.equal(cart.items().length, 0);
});
