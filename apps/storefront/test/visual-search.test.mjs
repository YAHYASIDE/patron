import assert from 'node:assert/strict';
import test from 'node:test';
import { drawPhoto, imageDimensions, photoSearchTerm, recognizeCover } from '../lib/visual-search.ts';

test('يتعرف على أسماء شركات الاتصالات والألعاب من نص الصورة', () => {
  for (const [label, query] of [
    ['O O R E D O O', 'Ooredoo'], ['أوريدو تونس', 'Ooredoo'], ['Orido', 'Ooredoo'],
    ['اتصالات تونس', 'Tunisie Telecom'], ['Tunisie TELECOM', 'Tunisie Telecom'],
    ['Orange Tunisie', 'Orange Tunisie'], ['شريحة شنقيتل', 'Chinguitel'],
    ['PUBG MOBILE', 'PUBG'], ['FREE FIRE', 'Free Fire'], ['ببجي موبايل', 'PUBG'],
    ['فري فاير', 'Free Fire'], ['Genshin Impact', 'Genshin Impact'], ['Clash of Clans', 'Clash of Clans'],
  ]) assert.equal(photoSearchTerm(label), query);
});

test('لا يقترح الأرقام أو البريد أو الرموز المرفقة في الصورة', () => {
  for (const label of ['١٢٣٤٥٦٧٨', 'P U K 000123', '1234567890', 'PIN SECRET', 'x@y.com', 'code XXXXXX', 'https://sample.org']) {
    assert.equal(photoSearchTerm(label), '');
  }
  assert.equal(photoSearchTerm('Ooredoo\n123456789'), 'Ooredoo');
});

test('تسبق فحوص النوع والترويسة والحجم فك الصورة', async () => {
  const a = new Uint8Array(80);
  a.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,2,0,0,0,1,0]);
  const head = new DataView(a.buffer);
  assert.deepEqual(imageDimensions(head, 'image/png'), [512, 256]);
  assert.equal(imageDimensions(head, 'image/jpeg'), null);
  assert.equal(imageDimensions(head, 'image/svg+xml'), null);
  head.setUint32(16, 50_000);
  await assert.rejects(drawPhoto(new Blob([a], {type: 'image/png'}), {}, new AbortController().signal), /size/);
  await assert.rejects(drawPhoto({size: 9 * 1024 * 1024}, {}, new AbortController().signal), /size/);
  const jpeg = new Uint8Array(80);
  jpeg.set([255,216,255,224,0,4,0,0,255,192,0,17,8,1,96,2,0]);
  assert.deepEqual(imageDimensions(new DataView(jpeg.buffer), 'image/jpeg'), [512,352]);
  const webp = new Uint8Array(80);
  webp.set([82,73,70,70,0,0,0,0,87,69,66,80,86,80,56,88,10,0,0,0,0,0,0,0,255,1,0,255,0,0]);
  assert.deepEqual(imageDimensions(new DataView(webp.buffer), 'image/webp'), [512,256]);
});

test('لا يُخمّن غلافًا لصورة مسطحة أو مصفوفة ناقصة', () => {
  assert.equal(recognizeCover(new Uint8ClampedArray(16)), '');
  for (const level of [0, 64, 192, 255]) assert.equal(recognizeCover(new Uint8ClampedArray(96 * 96 * 4).fill(level)), '');
});

test('يفصل أسماء الألعاب عن مفاتيح الأمان ورموز القسائم المكتوبة بأحرف فقط', () => {
  for (const value of [
    'ABC-DEF-GHI', 'ABC - DEF - GHI', 'abc–def–ghi', 'ABCD-EFGH', 'Security key PUBLISHTOKEN',
    'Security key\nPUBLISHTOKEN', 'API_KEY=SECRET', 'access token PRIVATEVALUE', 'Token\nSAMPLEVALUE',
    'clé de sécurité PRIVEE', 'رمز سري\nPRIVATE', 'مفتاح الأمان SECRET', 'code XXXXXX',
  ]) assert.equal(photoSearchTerm(value), '', value);
  for (const title of ['Counter-Strike', 'Spider-Man', 'Code Vein', 'Secret Neighbor', 'Spintires']) {
    assert.equal(photoSearchTerm(title), title.replace('-', ' '));
  }
  assert.equal(photoSearchTerm('PUBG MOBILE\nSecurity key PUBLISHTOKEN'), 'PUBG');
});

test('لا تُخلط عبارة التنزيل مع شبكة الهاتف أو أحرف عابرة مع لعبة', () => {
  assert.equal(photoSearchTerm('Valid for download\nPUBG MOBILE'), 'PUBG');
  assert.notEqual(photoSearchTerm('Valid for download'), 'Ooredoo');
  assert.notEqual(photoSearchTerm('Big Talk'), 'GTA');
  assert.equal(photoSearchTerm('GTA V'), 'GTA');
  assert.equal(photoSearchTerm('O O R E D O O Tunisia'), 'Ooredoo');
});
