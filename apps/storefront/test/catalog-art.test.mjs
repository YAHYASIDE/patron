import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogSource, coverFor } from '../lib/catalog-art.ts';

test('تُعرض صورة المورد السليمة وتُستبعد الصور العامة والروابط غير الآمنة', () => {
  for (const link of ['javascript:alert(1)', '//bad.example/x', '/\\bad.example', 'http://insecure.example', '/art/pc-key.svg',
    '/art/intl-card.svg?release=2', '/art/brand/intl-airtime.svg', 'https://name:secret@bad.example/a', 'data:text/html,hello'])
    assert.equal(catalogSource(link), null);
  assert.equal(catalogSource('/art/brand/g-free-fire.svg'), '/art/brand/g-free-fire.svg');
  assert.equal(catalogSource('https://images.example/a.webp'), 'https://images.example/a.webp');
});

test('تمييز الشبكات التونسية بالعربية والفرنسية', () => {
  for (const title of ['Ooredoo', 'أوريدو', 'orido', 'Tunisie Télécom', 'اتصالات تونس', 'Orange Tunisie']) {
    const cover = coverFor({ title });
    assert.equal(cover.art, 1);
    assert.ok(cover.logo?.startsWith('/images/'));
    assert.equal(readFileSync(new URL('../public' + cover.logo, import.meta.url)).toString('ascii', 8, 12), 'WEBP');
  }
  assert.equal(coverFor({ title: 'Orange Box', kind: 'keys' }).art, 0);
  assert.equal(coverFor({ title: 'رصيد الهاتف' }).art, 1);
});

test('تمييز أغلفة الألعاب والبطاقات مع منع خلط الأسماء والمناطق', () => {
  assert.equal(coverFor({ title: 'Steam', brandKey: 'steam-wallet' }).logo, '/art/brand/gc-steam.svg');
  assert.equal(coverFor({ title: 'Steam', kind: 'keys', brandKey: 'steam-wallet' }).logo, null);
  assert.equal(coverFor({ title: 'غير معروف', brandKey: 'constructor' }).logo, null);
  assert.equal(coverFor({ title: 'Grand Theft Auto V Enhanced' }).logo?.includes('/3240220/'), true);
  assert.equal(coverFor({ title: 'GTA VI' }).logo, null);
  assert.equal(coverFor({ title: 'Mastercard' }).art, 3);
  assert.deepEqual(['ألعاب', 'أوريدو', 'هدية', 'Visa', 'Netflix', 'Spotify', 'Amazon', 'Starlink'].map(title => coverFor({title}).art),
    [0, 1, 2, 3, 4, 5, 6, 7]);
});
