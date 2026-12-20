import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackBanners } from '../lib/home-promos.ts';

const now = Date.parse('2026-12-20T00:00:00Z');
const p = (overrides = {}) => ({ sku: 'TEST-SKU', nameAr: 'بطاقة', nameEn: 'Card', sellPrice: '90', listPrice: '100', discountPercent: 10, inStock: true, createdAt: '2026-12-15T00:00:00Z', ...overrides });
const brand = (key, products) => ({ key, title: key, image: null, products });

test('خصومات صحيحة ثم الأحدث، بلا تكرار العلامة وبحد أربع بطاقات', () => {
  const result = fallbackBanners([
    brand('best', [p({ sellPrice: '50', discountPercent: 50 })]),
    brand('second', [p({ sellPrice: '80', discountPercent: 20 })]),
    brand('new', [p({ discountPercent: 0 })]),
    brand('newer', [p({ discountPercent: 0, createdAt: '2026-12-19' })]),
    brand('old-new', [p({ discountPercent: 0, createdAt: '2026-12-12' })]),
  ], now);
  assert.deepEqual(result.map((b) => b.id), ['automatic-offer-best', 'automatic-offer-second', 'automatic-new-newer', 'automatic-new-new']);
  assert.deepEqual(result.slice(0, 2).map((b) => b.discount), [50, 20]);
});

test('لا خصم عند غياب توفير فعلي، ولا عرض لمنتج غير متاح أو معطل', () => {
  assert.deepEqual(fallbackBanners([
    brand('no-savings', [p({ sellPrice: '100', discountPercent: 90, createdAt: null })]),
    brand('out', [p({ inStock: false })]),
    brand('unknown', [p({ inStock: undefined })]),
    brand('inactive', [p({ isActive: false })]),
  ], now), []);
  assert.equal(fallbackBanners([brand('rounded', [p({ sellPrice: '90', discountPercent: 90 })])], now)[0].discount, 10);
});

test('جديد يعني تاريخًا حقيقيًا خلال 14 يومًا لا تاريخًا مستقبليًا أو مفقودًا', () => {
  const cards = fallbackBanners([
    brand('boundary', [p({ discountPercent: 0, createdAt: '2026-12-06T00:00:00Z' })]),
    brand('recent', [p({ discountPercent: 0, createdAt: '2026-12-06T00:00:01Z' })]),
    brand('future', [p({ discountPercent: 0, createdAt: '2027-01-01' })]),
    brand('missing', [p({ discountPercent: 0, createdAt: null })]),
  ], now);
  assert.deepEqual(cards.map((b) => b.id), ['automatic-new-recent']);
});

test('الإعلان يقود إلى SKU القطعة المعروضة ويستخدم صورتها', () => {
  const [card] = fallbackBanners([brand('game', [p({ sku: 'GAME-SMALL', discountPercent: 0 }), p({ sku: 'GAME-LARGE', imageUrl: '/art/game-large.svg', sellPrice: '40', discountPercent: 60 })])], now);
  assert.equal(card.linkType, 'product');
  assert.equal(card.linkValue, 'GAME-LARGE');
  assert.equal(card.artwork, '/art/game-large.svg');
});
