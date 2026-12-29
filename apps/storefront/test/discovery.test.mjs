import test from 'node:test';
import assert from 'node:assert/strict';
import { airtimeCountryKey, searchText, productTarget, phoneShortcuts, phoneIntent, catalogQuery, tunisianNetworks } from '../lib/discovery.ts';

test('دليل الرصيد والشبكات ومرادفات البحث', () => {
  for (const s of ['رصيد', 'رصيد هاتف','رصيد الهاتف','رصيد هاتف تونس', 'Tunisie', 'شبكات تونسية', 'orido', 'أُوريدو']) assert.ok(phoneShortcuts(s).length);
  assert.equal(phoneShortcuts('ORIDO')[0].title, 'Ooredoo Tunisia');
  assert.equal(phoneShortcuts('الشبكات التونسية').length, 4);
  assert.equal(phoneShortcuts('netflix').length, 0);
  assert.equal(searchText('بُبْجِي ٦٠'), 'pubg 60');
  assert.equal(searchText('فري فاير'), 'freefire');
  assert.equal(searchText('تيكتوك'), 'tiktok');
});
test('الشبكة تفتح صفحة الشحن بقواعد رقم الهاتف والبطاقات تفتح المنتج', () => {
  const item = { category: {slug:'intl-airtime'},metadata:{cardBrand:{key:'tn'},area:{code:'OP61'}} };
  assert.equal(productTarget(item),'/airtime?c=tn&op=OP61');
  item.metadata.area.code = 'OP61&x=1';
  assert.equal(productTarget(item),'/airtime?c=tn');
  assert.equal(productTarget({ sku:'test/a' }),'/products/test%2Fa');
});
test('لا تقترح تونس لشبكة مطلوبة في بلد آخر', () => {
  for (const input of ['Orange Mali', 'Ooredoo Algeria', 'أورانج مالي', 'أوريدو الجزائر', 'orido Algérie', 'Orange Sénégal']) {
    assert.equal(tunisianNetworks(input).length, 0);
    assert.deepEqual(phoneShortcuts(input), [{ title: '', href: '/airtime?q=' + encodeURIComponent(input) }]);
  }
  assert.deepEqual(tunisianNetworks('orido Tunisia').map(n => n.en), ['Ooredoo']);
  assert.equal(tunisianNetworks('شبكات تونسية').length, 3);
});
test('الرصيد المرتبط باسم لعبة أو متجر يبحث في المنتجات غير الهاتفية أيضًا', () => {
  for (const input of ['رصيد Steam', 'رصيد ستيم', 'رصيد ببجي', 'رصيد Google Play']) {
    assert.equal(phoneIntent(input), false);
    assert.equal(catalogQuery(input), input.slice(5));
    assert.deepEqual(phoneShortcuts(input), []);
  }
  assert.equal(catalogQuery('رصيد Orange Mali'), 'رصيد Orange Mali');
  assert.equal(phoneIntent('رصيد الهاتف'), true);
});

test('تتطابق الدول بحدود كاملة وتبقى عبارات المشغل متاحة للبحث', () => {
  assert.equal(airtimeCountryKey('مالي'), 'ml');
  assert.equal(airtimeCountryKey('Mali'), 'ml');
  assert.equal(airtimeCountryKey('Somalia'), 'so');
  assert.equal(airtimeCountryKey('Tunisie'), 'tn');
  assert.equal(airtimeCountryKey('Orange Mali'), '');
});

import { searchCompletions, smartCatalogQuery, searchRank } from '../lib/discovery.ts';
test('إكمال اسم GTA بالأخطاء وبالعربية، وترتيب بداية الاسم', () => {
  for (const q of ['gata', 'جاتا', 'قراند', 'جراند', 'GTA']) assert.equal(smartCatalogQuery(q), 'gta');
  assert.equal(searchCompletions('gran')[0].title, 'Grand Theft Auto (GTA)');
  assert.ok(searchRank('Grand Steps', 'gran') > searchRank('Infinite Lagrange', 'gran'));
  assert.equal(smartCatalogQuery('spotfy'), 'spotify');
  assert.equal(smartCatalogQuery('بطاقة ماستركارد'), 'mastercard');
  assert.equal(searchCompletions('فيزا')[0].href, '/payment-cards?q=Visa');
  assert.equal(smartCatalogQuery('Ooredoo Tunisia'), 'Ooredoo Tunisia');
  assert.equal(smartCatalogQuery('PUBG 60'), 'PUBG 60');
});

test('أسماء فيفا تطابق اسم المورّد', () => {
  for (const q of ['ea sports fc mobile', 'fifa mobile', 'فيفا موبايل']) assert.equal(searchText(q), 'fc mobile');
  for (const q of ['fifa26', 'FIFA 26', 'فيفا 26', 'ea sports fc 26']) assert.equal(searchText(q), 'fc 26');
});
