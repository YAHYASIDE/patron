import { test } from 'node:test';
import assert from 'node:assert/strict';
import { purchaseGuide } from '../lib/product-guide.ts';

const product = (type, nameEn, slug, keys = [], metadata = {}) => ({
  type, nameEn, metadata, game: slug ? { slug, inputSchema: keys.map(key => ({ key })) } : undefined,
});
const en = p => purchaseGuide(p).before.map(s => s.en).join(' ');

test('TikTok username differs from PUBG and Free Fire player IDs', () => {
  assert.match(en(product('GAME_TOPUP', 'TikTok Coins', 'tiktok', ['username'])), /@username/);
  for (const slug of ['pubg-mobile', 'bf-pubg-mobile-auto', 'bf-free-fire-eu']) {
    const text = en(product('GAME_TOPUP', slug, slug, ['player_id']));
    assert.match(text, /Copy the player ID/);
    assert.doesNotMatch(text, /@username/);
  }
});
test('TikTok gift card and intermediary voucher do not request account inputs', () => {
  const card = en(product('GIFT_CARD', 'TikTok $10', 'sup-tiktok'));
  assert.match(card, /digital card or key/);
  assert.doesNotMatch(card, /Copy the @username/);
  assert.match(en(product('GIFT_CARD', 'TikTok $125 Rewarble voucher', 'sup-tiktok')), /intermediary voucher/);
});
test('GTA license checks region and platform rather than player ID', () => {
  const text = en(product('LICENSE', 'GTA Steam key'));
  assert.match(text, /region and platform/);
  assert.match(text, /digital card or key/);
  assert.doesNotMatch(text, /Copy the player ID/);
});
test('Shahid and Anghami subscriptions do not promise a code or direct top-up', () => {
  for (const name of ['Shahid VIP', 'Anghami Plus']) {
    assert.match(en(product('SUBSCRIPTION', name)), /subscription period and activation method/);
    assert.doesNotMatch(en(product('SUBSCRIPTION', name)), /digital card or key/);
  }
});
test('each guide is translated and retains only own metadata', () => {
  const own = { ar: 'دليل خاص', en: 'Own SKU only', fr: 'Ce produit' };
  const a = product('GAME_TOPUP', 'TikTok Coins', 'tiktok', ['username'], { guide: { before: [own], warning: own } });
  const b = product('GIFT_CARD', 'TikTok Gift card', 'sup-tiktok');
  assert.ok(purchaseGuide(a).before.includes(own));
  assert.equal(purchaseGuide(a).warning, own);
  assert.ok(!purchaseGuide(b).before.includes(own));
  assert.equal(purchaseGuide(b).warning, undefined);
  for (const p of [a,b,product('GAME_TOPUP', 'Other app', 'custom', ['custom_id']), product('SUBSCRIPTION', 'Subscription')]) {
    assert.ok(purchaseGuide(p).before.every(s => s.ar && s.en && s.fr));
  }
});
test('missing or unexpected schemas do not invent a player ID', () => {
  assert.doesNotMatch(en(product('GAME_TOPUP', 'Unknown', 'other', ['account_id'])), /Copy the player ID|@username/);
  assert.doesNotMatch(en(product('GAME_TOPUP', 'Unknown')), /This is a direct top-up/);
});
