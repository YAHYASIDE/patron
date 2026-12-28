// التسليم المؤجَّل في المتجر (قرار المالك، 19 ديسمبر 2026): كل نص جديد عربي أولًا وله ترجمة فرنسية وإنجليزية،
// والبند «قيد التجهيز» يعرض الدقائق الباقية. يُشغَّل بـ node --test مباشرة على ملفات lib (إزالة الأنواع في Node 22).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const d = await import('../lib/deferred.ts');
const { default: dict } = await import('../lib/i18n/dict/deferred.ts');

test('نصوص الشارة والتنبيه كما طلبها المالك، والمهلة تتبع الإعداد', () => {
  assert.equal(d.INSTANT_BADGE, 'تسليم فوري');
  assert.deepEqual(d.badgeText(60), { ar: 'يُسلَّم خلال ساعة' });
  assert.deepEqual(d.badgeText(undefined), { ar: 'يُسلَّم خلال ساعة' });
  assert.deepEqual(d.badgeText(45), { ar: 'يُسلَّم خلال {n} دقيقة', vars: { n: 45 } });
  assert.deepEqual(d.badgeText(120), { ar: 'يُسلَّم خلال {n} ساعة', vars: { n: 2 } });
  assert.deepEqual(d.badgeText(90), { ar: 'يُسلَّم خلال {n} دقيقة', vars: { n: 90 } });
  assert.equal(
    d.noticeText(60).ar,
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال ساعة. إذا بقي الطلب بانتظار الرصيد بعد المهلة دون إرساله للمورّد، يعود ثمنه إلى محفظتك تلقائيًا. إذا فشل بعد الإرسال، تواصل مع الدعم برقم الطلب.',
  );
  assert.equal(d.PREPARING, 'قيد التجهيز');
  // «عادة» لا «على الأكثر»، و«ما دفعته» (صحيح مع القسائم والاسترجاع الجزئي)
  assert.match(d.PREPARING_LEFT, /عادة/);
  assert.doesNotMatch(d.PREPARING_LEFT, /على الأكثر/);
  assert.match(d.DEFERRED_REFUNDED, /ما دفعته لهذا المنتج/);
});

test('كل نص جديد مترجم إلى الفرنسية والإنجليزية بالمتغيّرات نفسها', () => {
  for (const ar of d.DEFERRED_TEXTS) {
    for (const lang of ['fr', 'en']) {
      const out = dict[lang][ar];
      assert.ok(out, `${lang} missing: ${ar}`);
      const vars = (s) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');
      assert.equal(vars(out), vars(ar), `${lang} placeholders: ${ar}`);
    }
  }
});

test('البند قيد التجهيز: مؤجَّل أو ينتظر الرصيد ولم يُرسل بعد', () => {
  assert.equal(d.isPreparing({ status: 'PENDING', deferred: true }), true);
  assert.equal(d.isPreparing({ status: 'PENDING', awaitingBalanceAt: '2026-12-19T10:00:00Z' }), true);
  assert.equal(d.isPreparing({ status: 'PENDING' }), false);
  assert.equal(d.isPreparing({ status: 'DELIVERED', deferred: true }), false);
  assert.equal(d.isPreparing({ status: 'CANCELLED', deferred: true }), false);
});

test('الدقائق الباقية: مقرّبة لأعلى، وصفر بعد الموعد', () => {
  const now = Date.parse('2026-12-19T10:00:00Z');
  assert.equal(d.minutesLeft('2026-12-19T10:52:10Z', now), 53);
  assert.equal(d.minutesLeft('2026-12-19T09:59:00Z', now), 0);
  assert.equal(d.minutesLeft(null, now), null);
  assert.equal(d.minutesLeft('not a date', now), null);
});
