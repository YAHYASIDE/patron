import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { localArtwork } from '../lib/catalog-art.ts';

test('علامات المورد ومتاجر التطبيقات تشير إلى صورها المتاحة', () => {
  const logo = (brandKey) => localArtwork({ title: 'بطاقة', kind: 'cards', brandKey });
  assert.equal(logo('adidas').image, '/art/brand/g-sup-adidas.svg');
  assert.equal(logo('discord-rewarble').image, '/art/brand/g-sup-discord.svg');
  assert.equal(logo('nike-unrelated').image, undefined);
  assert.equal(logo('constructor').image, undefined);
  assert.equal(logo('carrefour').badge.tint, '#004E9F');
  assert.equal(logo('uber-eats').badge.index, logo('ubereats').badge.index);
  assert.equal(logo('uber').image, '/art/brand/g-sup-uber.svg');
  assert.equal(logo('paypal-rewarble').badge.index, logo('paypal').badge.index);
  assert.equal(localArtwork({title: 'Orange Box', kind: 'keys'}).badge, undefined);
  assert.ok(localArtwork({title:'Vodafone UK', kind:'airtime'}).badge);
  assert.ok(localArtwork({title:'Orange Tunisie', kind:'intl-airtime'}).badge);
});

test('مطابقة فهارس لوحة الشعارات مع الملف ومراجع الشعارات', () => {
  const file = readFileSync(new URL('../public/images/patron-logos.webp', import.meta.url));
  assert.equal(file.toString('ascii', 8, 12), 'WEBP');
  const notes = readFileSync(new URL('../public/images/patron-logos.txt', import.meta.url), 'utf8');
  const slots = notes.split('\n').filter((line) => /^\d+  /.test(line));
  assert.equal(slots.length, 144);
  for (const title of ['Carrefour', 'Mastercard', 'Visa', 'Air Canada', 'WhatsApp', 'Zoom']) {
    const slot = localArtwork({ title }).badge.index;
    assert.match(slots[slot].toLowerCase(), new RegExp('^'+(slot+1)+'  '+title.toLowerCase()+' —'));
  }
});
