'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { isAuthed, shop, ApiError } from '@/lib/api';
import { cart, lineName } from '@/lib/cart';
import { useCart } from '@/lib/hooks';
import { money } from '@/lib/format';
import type { Order, Quote } from '@/lib/types';
import { gatewayLabel, useUsableMethods } from '@/lib/payments';
import { DEFERRED_CAP_FIX, DEFERRED_PAY_NOTE } from '@/lib/deferred';
import DeferredNotice, { useDeferredBadge, useDeferredMinutes } from '@/components/DeferredNotice';
import { ClockIcon } from '@/components/discovery-icons';
import { getCurrency, repriceCart, setCurrency } from '@/lib/currency';
import { servedCurrencies } from '@/lib/regions';
import { dropUnavailable, removeProduct, takeRemovedNotice } from '@/lib/cart-check';
import { useT, useLang, tNow } from '@/lib/i18n';
import { play } from '@/lib/sounds';
import { CheckIcon, BoltIcon, CloseIcon } from '@/components/icons';
import VerifyPanel from '@/components/VerifyPanel';
import PastPurchases from '@/components/my/PastPurchases';
import CityField, { saveCity } from '@/components/CityField';
import { useMe } from '@/lib/session';

type Step = 'loading' | 'review' | 'working' | 'done' | 'empty' | 'verify';

/**
 * A coupon the quote refused, in plain words (#17). The API answers in English
 * ("This coupon has expired", "Minimum order total for this coupon is 25 USD");
 * null when the error is not about the coupon.
 */
function couponProblem(err: ApiError): string | null {
  const m = err.message;
  if (!/coupon/i.test(m) && !/COUPON/.test(err.code ?? '')) return null;
  if (/expired/i.test(m)) return tNow('انتهت صلاحية هذا الكود.');
  if (/not active yet|not started/i.test(m)) return tNow('هذا الكود لم يبدأ بعد. جرّبه لاحقًا.');
  if (/fully redeemed|no uses left|limit/i.test(m)) return tNow('نفدت مرات استخدام هذا الكود.');
  if (/already used/i.test(m)) return tNow('لقد استخدمت هذا الكود من قبل.');
  // the coupon would sell these products below cost (COUPON_NO_MARGIN)
  if (err.code === 'COUPON_NOT_FOR_WHOLESALE') return tNow('أكواد الخصم لا تُستعمل مع سعر الجملة.');
  if (err.code === 'COUPON_NO_MARGIN' || /cannot be used on these products/i.test(m)) {
    return tNow('هذا الكود لا ينطبق على المنتجات التي في سلّتك.');
  }
  const min = m.match(/minimum order total[^\d]*([\d.,]+)\s*([A-Z]{3})?/i);
  if (min) {
    const amount = money(min[1].replace(/,/g, ''), min[2] ?? getCurrency());
    return tNow('هذا الكود لطلب لا يقلّ عن {amount}. أضف منتجًا آخر لتستفيد منه.', { amount });
  }
  return tNow('هذا الكود غير صحيح. تحقّق منه وحاول مجددًا.');
}

/** What is wrong with one cart line, from the quote's error body; null when the error is not about a line. */
type ItemProblem = {
  code: string;
  productId: string;
  name: string;
  max?: number;
  available?: number;
  fieldLabelAr?: string;
  /** سبب «غير متوفر» (deferred_cap: بلغ التسليم المؤجَّل حدّه الآن). */
  reason?: string;
};
function itemProblem(err: unknown): ItemProblem | null {
  if (!(err instanceof ApiError) || err.status !== 400 || !err.body) return null;
  const b = err.body;
  if (typeof b.productId !== 'string') return null;
  const line = cart.items().find((i) => i.productId === b.productId);
  return {
    code: String(b.error ?? ''),
    productId: b.productId,
    name: (typeof b.productNameAr === 'string' && b.productNameAr) || line?.nameAr || '',
    max: typeof b.max === 'number' ? b.max : undefined,
    available: typeof b.available === 'number' ? b.available : undefined,
    fieldLabelAr: typeof b.fieldLabelAr === 'string' ? b.fieldLabelAr : undefined,
    reason: typeof b.reason === 'string' ? b.reason : undefined,
  };
}

/** Lower the quantity of every line of a product to at most `n`. */
function capProduct(productId: string, n: number) {
  for (const line of cart.items()) if (line.productId === productId && line.quantity > n) cart.setQuantity(cart.keyOf(line), n);
}

export default function CheckoutPage() {
  const router = useRouter();
  const t = useT();
  const lang = useLang();
  const { items, total } = useCart();
  const [step, setStep] = useState<Step>('loading');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  // سعر الجملة للمندوب: المحفظة وحدها، ولا كود خصم
  const isWholesale = quote?.priceTier === 'WHOLESALE';
  // منتج «يُسلَّم خلال ساعة» (تسليم مؤجَّل): المحفظة أو التحويل فقط، فيعود المال إلى المحفظة إن تأخّر
  const hasDeferred = !!quote?.items.some((i) => i.deferred);
  const usable = useUsableMethods(quote ? Number(quote.total) : null, quote?.currency ?? null, isWholesale, hasDeferred);
  // «يُسلَّم خلال …» بالمهلة التي ضبطها المالك
  const deferredMinutes = useDeferredMinutes(hasDeferred);
  const deferredBadge = useDeferredBadge();
  const methods = usable ?? [];
  const [gateway, setGateway] = useState<string>('');
  // لمن لم يذكر مدينته بعد: حقل اختياري يُحفظ على حسابه مع الطلب
  const { me } = useMe();
  const [city, setCity] = useState('');
  const [coupon, setCoupon] = useState('');
  // the code the current quote carries, and why the last one typed was refused
  const [applied, setApplied] = useState<string | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  // most customers have no code: the field stays a small link until asked for
  const [couponOpen, setCouponOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // what we changed in the cart so the order could go through, told to the customer
  const [fixes, setFixes] = useState<string[]>([]);
  // a line that needs the customer (a missing or wrong player ID): where to fix it
  const [fixLink, setFixLink] = useState<string | null>(null);

  // auth guard
  useEffect(() => {
    if (!isAuthed()) router.replace('/login?next=/checkout');
  }, [router]);

  // build a quote from the cart on load (and when a coupon is applied)
  async function buildQuote(couponCode?: string, attempt = 0): Promise<void> {
    setQuote(null);
    setError(null);
    setFixLink(null);
    const items = cart.items();
    if (items.length === 0) {
      setStep('empty');
      return;
    }
    setStep('loading');
    setError(null);
    setFixLink(null);
    // بيانات دخول الحساب لا تُحفظ في السلّة: بعد إعادة تحميل الصفحة تُطلب من جديد من صفحة المنتج
    const lost = items.find((i) => cart.needsSecrets(i));
    if (lost) {
      setError(tNow('لحماية حسابك لا نحفظ بيانات الدخول. احذف {name} من السلّة وأضفه من جديد مع البيانات.', { name: `«${lineName(lost, lang)}»` }));
      setFixLink('/cart');
      setStep('review');
      return;
    }
    try {
      const q = await shop.quote({
        items: items.map((i) => ({
          productId: i.productId,
          quantity: i.quantity,
          inputs: cart.quoteInputs(i),
        })),
        couponCode: couponCode || undefined,
        currency: getCurrency(),
      });
      setQuote(q);
      setApplied(couponCode ? couponCode.toUpperCase() : null);
      setStep('review');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace('/login?next=/checkout');
        return;
      }
      // the owner confirms who buys: verify the WhatsApp number first, then carry on
      if (err instanceof ApiError && err.code === 'PHONE_NOT_VERIFIED') {
        setStep('verify');
        return;
      }
      // عملة لم يعد المتجر يقبلها (دولة جُمّدت): ننتقل مرة واحدة إلى عملة الدولة المفعّلة
      if (err instanceof ApiError && err.code === 'CURRENCY_NOT_OFFERED' && attempt < 1) {
        const home = servedCurrencies()[0];
        if (home && home !== getCurrency()) {
          await setCurrency(home).catch(() => undefined);
          setFixes((f) => [...f, tNow('نقبل الدفع الآن بعملة واحدة، فحدّثنا الأسعار بها. راجع الإجمالي ثم أكمل.')]);
          return buildQuote(couponCode, attempt + 1);
        }
      }
      // a refused coupon must not block the order: say why, and price the cart without it
      const problem = couponCode && err instanceof ApiError ? couponProblem(err) : null;
      if (problem) {
        setCouponError(problem);
        return buildQuote(undefined, attempt);
      }
      // one cart line must never block the whole order: fix it and price the rest
      const line = itemProblem(err);
      if (line && attempt < 8) {
        const name = line.name ? `«${line.name}»` : tNow('منتج');
        if (line.code === 'PRODUCT_UNAVAILABLE' || (line.code === 'OUT_OF_STOCK' && !line.available)) {
          removeProduct(line.productId, line.name);
          takeRemovedNotice(); // told here, not again on the next page
          setFixes((f) => [
            ...f,
            line.reason === 'deferred_cap' ? tNow(DEFERRED_CAP_FIX, { name }) : line.reason === 'supplier_balance' ? tNow('{name}: التسليم غير متاح مؤقتًا بسبب رصيد التوريد. أزلناه من سلّتك.', { name }) : tNow('{name} لم يعد متوفرًا، فأزلناه من سلّتك.', { name }),
          ]);
          return buildQuote(couponCode, attempt + 1);
        }
        // لا مورّد يبيعه الآن بأقل مما سيدفعه الزبون: يُزال من السلّة مع السبب، ويكمل الزبون الباقي
        if (line.code === 'NO_SUPPLIER_AT_PRICE') {
          removeProduct(line.productId, line.name);
          takeRemovedNotice();
          setFixes((f) => [...f, tNow('{name}: هذا المنتج غير متوفر الآن بهذا السعر، جرّب لاحقًا. أزلناه من سلّتك.', { name })]);
          return buildQuote(couponCode, attempt + 1);
        }
        if (line.code === 'OUT_OF_STOCK' && line.available) {
          capProduct(line.productId, line.available);
          setFixes((f) => [...f, tNow('بقي {n} فقط من {name}، فعدّلنا الكمية.', { n: line.available!, name })]);
          return buildQuote(couponCode, attempt + 1);
        }
        if (line.code === 'MAX_PER_ORDER' && line.max) {
          capProduct(line.productId, line.max);
          setFixes((f) => [...f, tNow('الحد الأقصى من {name} في الطلب الواحد هو {n}، فعدّلنا الكمية.', { n: line.max!, name })]);
          return buildQuote(couponCode, attempt + 1);
        }
        if (line.code === 'INPUT_MISSING' || line.code === 'INPUT_INVALID') {
          const field = line.fieldLabelAr ? `«${line.fieldLabelAr}»` : tNow('بيانات الحساب');
          setError(
            line.code === 'INPUT_MISSING'
              ? tNow('ينقص {field} في {name}. أزله من السلّة وأضفه من جديد مع البيانات.', { field, name })
              : tNow('{field} في {name} غير صحيح. أزله من السلّة وأضفه من جديد بالبيانات الصحيحة.', { field, name }),
          );
          setFixLink('/cart');
          setStep('review');
          return;
        }
      }
      // never show the server's English to a customer
      setError(
        err instanceof ApiError && err.status === 0
          ? err.message
          : tNow('تعذّر تجهيز طلبك الآن. حدّث الصفحة وحاول مجددًا، أو راسلنا على واتساب.'),
      );
      setStep('review');
    }
  }

  function applyCoupon() {
    const code = coupon.trim();
    setCouponError(null);
    if (!code) return;
    if (code.length < 3 || code.length > 40) return setCouponError(tNow('هذا الكود غير صحيح. تحقّق منه وحاول مجددًا.'));
    buildQuote(code);
  }

  function removeCoupon() {
    setCoupon('');
    setCouponError(null);
    buildQuote();
  }

  useEffect(() => {
    if (!isAuthed()) return;
    // first bring the cart in line: drop products the shop no longer sells, price the rest in today's currency
    (async () => {
      await dropUnavailable().catch(() => undefined);
      await repriceCart(getCurrency()).catch(() => undefined);
      // every name taken out so far, by this page or by the currency switch, once each
      const gone = [...new Set(takeRemovedNotice())];
      if (gone.length) {
        setFixes(gone.map((n) => tNow('{name} لم يعد متوفرًا، فأزلناه من سلّتك.', { name: `«${n}»` })));
      }
      await buildQuote();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // a price holds 15 minutes: a customer who lingers gets today's price again, quietly, instead of an error
  useEffect(() => {
    if (!quote?.expiresAt || step !== 'review') return;
    const left = new Date(quote.expiresAt).getTime() - Date.now() - 20_000;
    const timer = setTimeout(() => {
      setFixes((f) => [...f, tNow('مرّت 15 دقيقة فحدّثنا السعر. راجع الإجمالي ثم أكمل.')]);
      buildQuote(applied ?? undefined);
    }, Math.max(left, 0));
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote?.id, step]);

  // keep the choice valid as the offer changes (a coupon can make the wallet enough, or not)
  useEffect(() => {
    if (usable && !usable.includes(gateway)) setGateway(usable.includes('WALLET') ? 'WALLET' : (usable[0] ?? ''));
  }, [usable, gateway]);

  async function placeAndPay() {
    if (!quote || step !== 'review' || !usable?.includes(gateway)) return;
    setStep('working');
    setError(null);
    saveCity(city);
    let created: Order | null = null;
    try {
      const o = await shop.createOrder(quote.id);
      created = o;
      setOrder(o);
      if (gateway === 'MANUAL') {
        // the order page shows the transfer accounts and takes the reference
        play('success'); // أُرسل الطلب
        cart.clear();
        router.push(`/orders/${o.id}?pay=MANUAL`);
        return;
      }
      // attempt payment
      const pay = await shop.pay(o.id, gateway, typeof window !== 'undefined' ? window.location.origin + '/orders' : undefined);
      if (pay.status === 'REQUIRES_ACTION' && pay.redirectUrl) {
        window.location.href = pay.redirectUrl;
        return;
      }
      // refresh the order to show its final state
      const fresh = await shop.order(o.id).catch(() => o);
      setOrder(fresh);
      cart.clear();
      play('success'); // أُرسل الطلب ودُفع
      setStep('done');
    } catch (err) {
      // the price ran out before the order was placed: price the cart again and let the customer confirm
      if (!created && err instanceof ApiError && err.code === 'QUOTE_EXPIRED') {
        setFixes((f) => [...f, tNow('مرّت 15 دقيقة فحدّثنا السعر. راجع الإجمالي ثم أكمل.')]);
        await buildQuote(applied ?? undefined);
        return;
      }
      // سعر الجملة لم يعد متاحًا للحساب (أُطفئ أو أُوقف المندوب): سعر جديد بسعر الزبون، ويؤكّد المشتري
      if (!created && err instanceof ApiError && err.code === 'WHOLESALE_NOT_ELIGIBLE') {
        setFixes((f) => [...f, tNow('لم يعد سعر الجملة متاحًا لحسابك، فحدّثنا السعر. راجع الإجمالي ثم أكمل.')]);
        await buildQuote();
        return;
      }
      // never the server's English: what the customer can do about it, in their language
      const msg =
        err instanceof ApiError
          ? err.code === 'INSUFFICIENT_FUNDS' || /funds|رصيد/i.test(err.message)
            ? tNow('رصيد محفظتك غير كافٍ لإتمام الدفع. اختر وسيلة دفع أخرى أو اشحن محفظتك.')
            : err.status === 0
              ? err.message
              : tNow('تعذّر إتمام الدفع. افتح صفحة الطلب لتدفع بطريقة أخرى، أو راسلنا على واتساب.')
          : tNow('تعذّر إتمام الدفع.');
      setError(msg);
      // the order exists: its page lets the customer pay another way
      if (created) {
        cart.clear();
        setStep('done');
        return;
      }
      setStep('review');
    }
  }

  if (step === 'verify') {
    return (
      <div className="mx-auto max-w-page px-4 py-10">
        <div className="surface mx-auto max-w-[460px] rounded-2xl p-5 shadow-card sm:p-6">
          <VerifyPanel
            onVerified={() => setTimeout(() => buildQuote(applied ?? undefined), 1200)}
            onSkip={() => router.push('/products')}
            skipLabel={t('ليس الآن، أكمل التسوّق')}
          />
        </div>
      </div>
    );
  }

  if (step === 'empty') {
    return (
      <div className="mx-auto max-w-page px-4 py-20 text-center">
        <h1 className="text-xl font-extrabold">{fixes.length ? t('المنتجات غير متاحة للدفع الآن') : t('سلّتك فارغة')}</h1>
        {fixes.length > 0 ? (
          <div role="status" className="mx-auto mt-3 max-w-lg rounded-xl border border-warn/30 bg-warn/10 p-4 text-start text-sm text-warn">
            {fixes.map((fix, i) => <p key={i}>{fix}</p>)}
            <p className="mt-2 font-bold">{t('لم يُخصم أي مبلغ في هذه المحاولة.')}</p>
          </div>
        ) : <p className="mt-2 text-muted">{t('سلّتك فارغة.')}</p>}
        <Link href="/products" className="btn-brand mt-6 inline-block rounded-xl px-6 py-3 font-bold">
          {t('تصفّح المنتجات')}
        </Link>
      </div>
    );
  }

  if (step === 'done') {
    const paid = order?.status === 'PAID' || order?.status === 'COMPLETED' || !!order?.paidAt;
    return (
      <div className="mx-auto max-w-page px-4 py-12">
        <div className="mx-auto max-w-[520px] text-center">
          <div className={'mx-auto grid h-16 w-16 place-items-center rounded-2xl ' + (paid ? 'bg-ok/10 text-ok' : 'bg-warn/10 text-warn')}>
            {paid ? <CheckIcon size={30} /> : <BoltIcon size={28} />}
          </div>
          <h1 className="mt-5 text-2xl font-extrabold">{paid ? t('تم استلام طلبك!') : t('تم إنشاء طلبك')}</h1>
          <p className="mt-2 text-muted">
            {t('رقم الطلب:')} <span className="font-bold text-[rgb(var(--text))]" dir="ltr">{order?.orderNumber}</span>
          </p>
          {error && (
            <p className="mt-4 rounded-xl border border-warn/30 bg-warn/10 px-4 py-3 text-sm text-warn">{error}</p>
          )}
          {!paid && !error && (
            <p className="mt-4 text-sm text-muted">{t('سيكتمل الطلب بمجرّد تأكيد الدفع.')}</p>
          )}
          <div className="mt-7 flex flex-col justify-center gap-3 sm:flex-row">
            <Link href={order ? `/orders/${order.id}` : '/orders'} className="btn-brand rounded-xl px-6 py-3 font-bold">
              {paid ? t('عرض الطلب') : t('أكمل الدفع')}
            </Link>
            <Link
              href="/products"
              className="rounded-xl border border-[rgb(var(--line))] px-6 py-3 font-bold text-muted transition hover:text-[rgb(var(--text))]"
            >
              {t('مواصلة التسوّق')}
            </Link>
          </div>
        </div>
        {/* #3: right after buying, everything they bought before */}
        {order && (
          <div className="mx-auto max-w-[720px]">
            <PastPurchases excludeId={order.id} before={order.createdAt} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-page px-4 py-8">
      <h1 className="text-2xl font-extrabold">{t('إتمام الدفع')}</h1>
      {fixes.length > 0 && (
        <div role="status" className="mt-3 rounded-xl border border-warn/30 bg-warn/10 px-4 py-3 text-sm text-warn">
          {fixes.map((f, i) => (
            <p key={i}>{f}</p>
          ))}
        </div>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        {/* summary */}
        <div className="lg:col-span-2">
          <div className="surface rounded-2xl p-5 shadow-card">
            <h2 className="text-base font-bold">{t('ملخّص الطلب')}</h2>
            {step === 'loading' && <p className="mt-4 text-sm text-muted">{t('جارٍ تجهيز السعر…')}</p>}
            {!quote && step !== 'loading' && items.length > 0 && (
              <div className="mt-4 divide-y divide-[rgb(var(--line))]">
                {items.map((it) => (
                  <div key={cart.keyOf(it)} className="flex items-start justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <div className="text-[15px] font-bold">{lineName(it, lang)}</div>
                      <div className="text-xs text-muted">{t('الكمية: {n}', { n: it.quantity })}</div>
                    </div>
                    <div className="tnum font-bold">{money(parseFloat(it.unitPrice) * it.quantity, it.currency)}</div>
                  </div>
                ))}
              </div>
            )}
            {quote && (
              <div className="mt-4 divide-y divide-[rgb(var(--line))]">
                {quote.items.map((it, i) => (
                  <div key={i} className="flex items-start justify-between gap-3 py-3">
                    <div>
                      <div className="text-[15px] font-bold">{lang === 'ar' ? it.productNameAr || it.productNameEn : it.productNameEn || it.productNameAr}</div>
                      <div className="text-xs text-muted">{t('الكمية: {n}', { n: it.quantity })}</div>
                      {it.deferred && (
                        <div className="mt-0.5 inline-flex items-center gap-1 text-xs font-bold text-muted">
                          <ClockIcon size={12} /> {deferredBadge(deferredMinutes)}
                        </div>
                      )}
                      {(it.inputs?.length ?? 0) > 0 && (
                        <div className="mt-0.5 text-xs text-muted">
                          {it.inputs!.map((x) => (x.isSensitive || x.value === '••••' ? t('محجوب') : x.value)).join(' · ')}
                        </div>
                      )}
                    </div>
                    <div className="text-end">
                      <div className="tnum font-bold">{money(it.lineTotal, quote.currency)}</div>
                      {it.listUnitPrice && parseFloat(it.listUnitPrice) > parseFloat(it.unitPrice) && (
                        <div className="tnum text-[11px] text-muted">
                          {t('سعر البيع المقترح')}: {money(parseFloat(it.listUnitPrice) * it.quantity, quote.currency)}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* سعر الجملة: الدفع من المحفظة فقط، ورابط الشحن إن لم يكفِ الرصيد */}
          {quote && isWholesale && usable?.length === 0 && (
            <div className="surface mt-4 rounded-2xl p-5 text-sm shadow-card">
              <p className="font-bold">{t('طلبات سعر الجملة تُدفع من المحفظة فقط، ورصيدك لا يكفي لهذا الطلب.')}</p>
              <Link href="/wallet" className="mt-3 inline-block rounded-xl bg-teal px-5 py-2.5 text-sm font-bold text-white">
                {t('اشحن محفظتك')}
              </Link>
            </div>
          )}

          {/* تسليم مؤجَّل: متى يصل، وما يحدث إن تأخّر، ولماذا لا بطاقة */}
          {quote && hasDeferred && (
            <div className="mt-4 flex flex-col gap-2">
              <DeferredNotice minutes={deferredMinutes} />
              {!isWholesale && <DeferredNotice text={DEFERRED_PAY_NOTE} />}
            </div>
          )}

          {/* payment method */}
          {quote && !isWholesale && usable?.length === 0 && (
            <p className="surface mt-4 rounded-2xl p-5 text-sm text-muted shadow-card">
              {t('لا توجد وسيلة دفع متاحة حاليًا. تواصل مع المتجر.')}
            </p>
          )}
          {quote && methods.length > 0 && (
            <div className="surface mt-4 rounded-2xl p-5 shadow-card">
              <h2 className="text-base font-bold">{t('وسيلة الدفع')}</h2>
              <div className="mt-3 flex flex-col gap-2">
                {methods.map((m) => (
                  <label
                    key={m}
                    className={
                      'flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 transition ' +
                      (gateway === m ? 'border-teal bg-teal/5' : 'border-[rgb(var(--line))]')
                    }
                  >
                    <input
                      type="radio"
                      name="gateway"
                      checked={gateway === m}
                      onChange={() => setGateway(m)}
                      className="accent-teal"
                    />
                    <span className="text-[15px] font-semibold">{gatewayLabel(m, t)}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* totals + pay */}
        <div className="lg:col-span-1">
          <div className="surface sticky top-20 rounded-2xl p-5 shadow-card">
            {/* coupon (#17); لا أكواد خصم مع سعر الجملة */}
            {isWholesale ? (
              <p className="rounded-xl border border-teal/30 bg-teal/10 px-3 py-2 text-xs font-semibold text-teal">
                {t('سعر الجملة: الدفع من المحفظة فقط، وبلا أكواد خصم.')}
              </p>
            ) : applied && quote ? (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-ok/30 bg-ok/10 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 font-bold text-ok">
                    <CheckIcon size={15} />
                    <span dir="ltr" className="break-all">
                      {applied}
                    </span>
                  </span>
                  <span className="block text-xs text-ok">
                    {parseFloat(quote.discount) > 0
                      ? t('وفّرت {amount}', { amount: money(quote.discount, quote.currency) })
                      : t('تم تطبيق الكود')}
                  </span>
                </span>
                <button
                  onClick={removeCoupon}
                  disabled={step === 'loading' || step === 'working'}
                  aria-label={t('إزالة الكود')}
                  className="grid h-8 w-8 flex-none place-items-center rounded-lg text-ok transition hover:bg-ok/15"
                >
                  <CloseIcon size={16} />
                </button>
              </div>
            ) : !couponOpen ? (
              <button
                type="button"
                onClick={() => setCouponOpen(true)}
                className="-my-2 min-h-10 py-2 text-xs font-semibold text-teal hover:underline"
              >
                {t('لديك كود خصم؟')}
              </button>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  applyCoupon();
                }}
                className="flex gap-2"
              >
                <input
                  value={coupon}
                  onChange={(e) => {
                    setCoupon(e.target.value.toUpperCase());
                    setCouponError(null);
                  }}
                  placeholder={t('كود خصم')}
                  aria-label={t('كود خصم')}
                  aria-invalid={!!couponError}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                  className={
                    'surface-2 hairline w-full min-w-0 rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:border-teal ' +
                    (couponError ? 'border-bad/60' : '')
                  }
                />
                <button
                  type="submit"
                  disabled={step === 'loading' || step === 'working' || !coupon.trim()}
                  className="flex-none rounded-lg border border-[rgb(var(--line))] px-2.5 py-1.5 text-xs font-bold disabled:opacity-60"
                >
                  {t('تطبيق')}
                </button>
              </form>
            )}
            {couponError && (
              <p role="alert" className="mt-2 text-xs text-bad">
                {couponError}
              </p>
            )}

            {quote && (
              <dl className="mt-4 space-y-2 text-sm">
                <Row label={t('المجموع')} value={money(quote.subtotal, quote.currency)} />
                {parseFloat(quote.discount) > 0 && (
                  <Row label={t('الخصم')} value={`- ${money(quote.discount, quote.currency)}`} accent="ok" />
                )}
                {parseFloat(quote.fees) > 0 && <Row label={t('رسوم')} value={money(quote.fees, quote.currency)} />}
                {parseFloat(quote.taxAmount) > 0 && <Row label={t('ضريبة')} value={money(quote.taxAmount, quote.currency)} />}
                <div className="flex items-center justify-between border-t border-[rgb(var(--line))] pt-3">
                  <span className="font-bold">{t('الإجمالي')}</span>
                  <span className="tnum text-xl font-extrabold text-teal">{money(quote.total, quote.currency)}</span>
                </div>
              </dl>
            )}

            {!quote && step !== 'loading' && (
              <p className="mt-4 tnum text-sm text-muted">{t('الإجمالي التقديري: {amount}', { amount: money(total.amount, total.currency) })}</p>
            )}

            {error && step === 'review' && (
              <div role="alert" className="mt-4 rounded-xl border border-bad/30 bg-bad/10 px-3.5 py-2.5 text-sm text-bad">
                <p>{error}</p>
                {fixLink ? (
                  <Link href={fixLink} className="mt-2 inline-block font-bold underline">
                    {t('افتح السلّة')}
                  </Link>
                ) : <button type="button" onClick={() => void buildQuote(applied ?? undefined)} className="mt-2 font-bold underline">{t('إعادة المحاولة')}</button>}
              </div>
            )}

            {me && !me.city && (
              <div className="mt-4">
                <CityField value={city} onChange={setCity}
                  className="surface-2 hairline w-full min-w-0 rounded-xl border px-3 py-2.5 text-[15px] outline-none focus:border-teal" />
              </div>
            )}

            <button
              onClick={placeAndPay}
              disabled={!quote || step !== 'review' || !gateway || !usable?.includes(gateway)}
              className="btn-brand mt-5 w-full rounded-xl py-3.5 text-[15px] font-bold disabled:opacity-60"
            >
              {step === 'working' ? t('جارٍ المعالجة…') : gateway === 'MANUAL' ? t('متابعة إلى التحويل') : t('ادفع الآن')}
            </button>
            <p className="mt-3 text-center text-xs text-muted">
              {t('بالمتابعة فأنت توافق على')}{' '}
              <Link href="/terms" className="font-bold underline">
                {t('شروط المتجر')}
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, accent }: { label: string; value: string; accent?: 'ok' }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted">{label}</span>
      <span className={'tnum font-semibold ' + (accent === 'ok' ? 'text-ok' : '')}>{value}</span>
    </div>
  );
}
