import assert from 'node:assert/strict';
import test from 'node:test';
import { containsPrivateData, guideReply } from '../lib/shop-guide.ts';

test('دليل المتجر يوجّه إلى مسارات الشراء والتسليم الصحيحة', () => {
  for (const [question, link] of [
    ['كيف أدفع عبر بنكيلي؟', '/cart'], ['أين أجد الكود؟', '/orders'],
    ['رصيد هاتف', '/airtime'], ['شبكات تونس', '/airtime'], ['شحن المحفظة', '/wallet'],
    ['نسيت كلمة المرور', '/login'], ['وصلني كود لا يعمل', '/terms'], ['ماستر كارد', '/payment-cards'],
    ['أوريدو تونس', '/airtime?q=Ooredoo%20Tunisia'], ['Orange Mali', '/airtime?q=Orange%20Mali'],
    ['أوريدو الجزائر', '/airtime?q=Ooredoo%20Algeria'], ['Ooredoo Algérie', '/airtime?q=Ooredoo%20Algeria'], ['orido', '/airtime?q=Ooredoo'],
    ['اتصالات تونس', '/airtime?q=Tunisie%20Telecom'], ['كم سعر بطاقة ببجي', '/products?q=PUBG'],
    ['كيف أشحن فري فاير؟', '/products?q=Free%20Fire'], ['ابحث عن لعبة ببجي', '/products?q=PUBG'], ['GTA', '/keys?q=GTA'],
    ['How do I top up my phone?', '/airtime'], ['Comment acheter ?', '/products'],
    ['Track my order', '/orders'], ['suivre ma commande', '/orders'], ['mot de passe oublié', '/login'],
  ]) {
    for (const lang of ['ar', 'fr', 'en']) {
      const reply = guideReply(question, lang);
      assert.equal(reply.href, link, question);
      assert.ok(reply.answer && reply.link);
    }
  }
});

test('لا يحوّل سؤال الزبون إلى عنوان خارجي ولا يمرّر محتواه للبحث', () => {
  assert.equal(guideReply('xyzzy', 'en').href, '/support');
  assert.equal(guideReply('pubg 123456789', 'ar').href, '/products?q=PUBG');
  for (const value of ['123456', '٤٥٦٧', '123 123 123', 'someone@example.com', 'https://example.com', 'A5Z-ABC-123']) {
    assert.ok(containsPrivateData(value), value);
  }
  assert.equal(containsPrivateData('PUBG 60 UC'), false);
});
