'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { arabicName, catalog, type BrandAreas, type CardBrand } from '@/lib/api';
import { bulkSection } from '@/lib/bulk';
import { cart } from '@/lib/cart';
import { useCurrency } from '@/lib/currency';
import { money } from '@/lib/format';
import { play } from '@/lib/sounds';
import { tNow, useLang, useT } from '@/lib/i18n';
import type { GameInput, Product } from '@/lib/types';
import { CartIcon, CloseIcon, SearchIcon } from './icons';

/**
 * رصيد الهاتف للدول (/airtime، قسم intl-airtime من Reloadly): اختيار الدولة بعلمها وبحث،
 * ثم الشبكة، ثم رقم الهاتف والقيمة. الأسعار بعملة الزبون كبقية المتجر، والرقم يُفحص بصيغة
 * الدولة قبل إضافته إلى السلّة.
 */

const CATEGORY = 'intl-airtime';
/** صفحة الخادم القصوى للدول والقيم. */
const PAGE = 100;
/** رمز دولة صالح في العنوان (?c=) ورمز شبكة (?op=). */
const COUNTRY_RE = /^[a-z]{2}$/;
const OP_RE = /^OP\d{1,9}$/;

/** علم الدولة من رمزها. */
function flagOf(iso: string): string {
  const code = iso.toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : '🌍';
}

/** يزيل المسافات والشرطات والأقواس التي يكتبها الناس داخل الرقم. */
const cleanPhone = (v: string) => v.replace(/[\s\-().]/g, '');

/** حقل رقم الهاتف في لعبة الدولة (null لرموز PIN: لا رقم). */
function phoneField(p: Product | undefined): GameInput | null {
  return p?.game?.inputSchema?.find((f) => f.key === 'phone') ?? null;
}

/** كل دول القسم (صفحات من مئة)، تُحفظ طوال بقاء الصفحة مفتوحة. */
let countriesCache: CardBrand[] | null = null;
async function loadCountries(): Promise<CardBrand[]> {
  if (countriesCache) return countriesCache;
  const out: CardBrand[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await catalog.cardBrands({ category: CATEGORY, page, limit: PAGE });
    out.push(...r.data);
    if (page >= r.meta.pages) break;
  }
  countriesCache = out;
  return out;
}

const areasCache = new Map<string, BrandAreas>();

function Back({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="inline-flex min-h-10 items-center text-sm font-bold text-teal hover:underline">
      {label}
    </Link>
  );
}

function Countries({ initial }: { initial: string }) {
  const t = useT();
  const lang = useLang();
  const section = bulkSection('airtime');
  const [all, setAll] = useState<CardBrand[] | null>(countriesCache);
  const [failed, setFailed] = useState(false);
  // «ابحث في رصيد الهاتف للدول» من صفحة المنتجات يصل بـ ?q=
  const [search, setSearch] = useState(initial);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    loadCountries()
      .then((r) => alive && setAll(r))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [tick]);

  // ترتيب أبجدي بلغة الزبون، والبحث بالاسم المعروض أو الرمز أو الاسم الإنجليزي
  const shown = useMemo(() => {
    const list = (all ?? []).slice().sort((a, b) => a.nameAr.localeCompare(b.nameAr, lang));
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) => c.nameAr.toLowerCase().includes(q) || c.nameEn.toLowerCase().includes(q) || c.key === q);
  }, [all, search, lang]);

  return (
    <>
      <h1 className="text-2xl font-extrabold">{t(section.title)}</h1>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{t(section.intro)}</p>
      <div className="surface mt-5 flex min-h-12 items-center gap-2 rounded-2xl py-1 pe-1.5 ps-4 shadow-card focus-within:border-teal">
        <SearchIcon size={20} className="flex-none text-muted" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t(section.placeholder)}
          aria-label={t(section.searchIn)}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent py-2 text-[15px] outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch('')}
            aria-label={t('مسح البحث')}
            className="grid h-10 w-10 flex-none place-items-center rounded-xl text-muted hover:text-[rgb(var(--text))]"
          >
            <CloseIcon size={18} />
          </button>
        )}
      </div>

      <p className="mt-4 min-h-5 text-xs font-semibold text-muted" aria-live="polite">
        {all && all.length > 0 ? t(section.groupsCount, { n: shown.length }) : null}
      </p>

      {failed && (
        <div className="mt-2 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad">
          {t(section.loadError)}
          <button onClick={() => setTick((n) => n + 1)} className="flex-none font-bold underline">
            {t('إعادة المحاولة')}
          </button>
        </div>
      )}

      <div className="mt-2 grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
        {!all && !failed
          ? Array.from({ length: 12 }).map((_, i) => <div key={i} className="skel h-16 rounded-2xl" />)
          : shown.map((c) => (
              <Link
                key={c.key}
                href={`/airtime?c=${c.key}`}
                className="surface flex min-h-[64px] items-center gap-3 rounded-2xl px-3 py-2.5 shadow-card transition hover:shadow-float"
              >
                <span aria-hidden className="text-[28px] leading-none">
                  {flagOf(c.key)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">
                    <bdi>{c.nameAr}</bdi>
                  </span>
                  <span className="block text-xs text-muted">{t('العروض: {n}', { n: c.count })}</span>
                </span>
              </Link>
            ))}
      </div>

      {all && !failed && shown.length === 0 && (
        <div className="surface mt-2 rounded-2xl p-6 text-center shadow-card sm:p-10">
          <p className="font-extrabold">{search.trim() ? t('لا توجد دولة بهذا الاسم.') : t(section.noneAtAll)}</p>
          <p className="mt-1 text-sm text-muted">{t(section.emptyHint)}</p>
        </div>
      )}
    </>
  );
}

function Operators({ country }: { country: string }) {
  const t = useT();
  const router = useRouter();
  const section = bulkSection('airtime');
  const [data, setData] = useState<BrandAreas | null>(() => areasCache.get(country) ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (areasCache.has(country)) return;
    let alive = true;
    catalog
      .brandAreas(CATEGORY, country)
      .then((r) => {
        areasCache.set(country, r);
        if (alive) setData(r);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [country]);

  // شبكة واحدة: مباشرة إلى القيم
  const only = data?.areas.length === 1 ? data.areas[0].code : null;
  useEffect(() => {
    if (only) router.replace(`/airtime?c=${country}&op=${only}`, { scroll: false });
  }, [only, country, router]);

  return (
    <>
      <Back href="/airtime" label={t('كل الدول')} />
      <h1 className="flex items-center gap-2 text-2xl font-extrabold">
        <span aria-hidden>{flagOf(country)}</span>
        {data?.nameAr ? <bdi>{data.nameAr}</bdi> : t(section.title)}
      </h1>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{t(section.groupIntro)}</p>
      <p className="mt-4 text-sm font-bold">{t('اختر الشبكة')}</p>
      {failed && <p className="mt-2 text-sm text-bad">{t(section.loadError)}</p>}
      <div className="mt-3 grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 md:grid-cols-3">
        {!data && !failed
          ? Array.from({ length: 4 }).map((_, i) => <div key={i} className="skel h-16 rounded-2xl" />)
          : data?.areas.map((a) => (
              <Link
                key={a.code}
                href={`/airtime?c=${country}&op=${a.code}`}
                className="surface flex min-h-[64px] items-center gap-3 rounded-2xl px-3 py-2.5 shadow-card transition hover:shadow-float"
              >
                <span aria-hidden className="grid h-10 w-10 flex-none place-items-center rounded-xl bg-teal/10 text-lg">
                  📶
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">
                    <bdi>{a.nameAr}</bdi>
                  </span>
                  <span className="block text-xs text-muted">{t('العروض: {n}', { n: a.count })}</span>
                </span>
              </Link>
            ))}
      </div>
      {data && data.areas.length === 0 && <p className="mt-4 text-sm text-muted">{t(section.noneAtAll)}</p>}
    </>
  );
}

function Amounts({ country, op }: { country: string; op: string }) {
  const t = useT();
  const router = useRouter();
  const currency = useCurrency();
  const section = bulkSection('airtime');
  const [items, setItems] = useState<Product[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [added, setAdded] = useState(false);
  const [areas, setAreas] = useState<BrandAreas | null>(() => areasCache.get(country) ?? null);

  useEffect(() => {
    let alive = true;
    setItems(null);
    setFailed(false);
    catalog
      .products({ category: CATEGORY, brand: country, area: op, currency, page: 1, limit: PAGE })
      .then((r) => {
        if (!alive) return;
        // من الأصغر إلى الأكبر
        setItems(r.data.slice().sort((a, b) => Number(a.sellPrice) - Number(b.sellPrice)));
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [country, op, currency]);

  useEffect(() => {
    if (areasCache.has(country)) return;
    let alive = true;
    catalog
      .brandAreas(CATEGORY, country)
      .then((r) => {
        areasCache.set(country, r);
        if (alive) setAreas(r);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [country]);

  const selected = items?.find((p) => p.id === chosen);
  const field = phoneField(selected ?? items?.[0]);
  const opName = areas?.areas.find((a) => a.code === op)?.nameAr;
  const manyOps = (areas?.areas.length ?? 0) > 1;
  // قيمة الوجه من metadata (تُعرض كبيرة) والسعر بعملة الزبون تحتها
  const face = (p: Product) => {
    const m = p.metadata as { faceValue?: number; faceCurrency?: string } | null | undefined;
    return m?.faceValue != null && m.faceCurrency ? money(m.faceValue, m.faceCurrency, m.faceValue % 1 ? 2 : 0) : null;
  };

  function validate(): boolean {
    if (!selected) {
      setErr(tNow('اختر القيمة أولًا.'));
      return false;
    }
    if (field) {
      const v = cleanPhone(phone);
      if (!v) {
        setErr(tNow('اكتب رقم الهاتف أولًا.'));
        return false;
      }
      try {
        if (field.regex && !new RegExp(field.regex).test(v)) {
          setErr(tNow('رقم الهاتف غير صحيح لهذه الدولة. اكتبه مع مفتاح الدولة، أرقامًا فقط.'));
          return false;
        }
      } catch {
        /* صيغة غير صالحة من الخادم: يفحص الخادم الرقم عند الطلب */
      }
    }
    setErr(null);
    return true;
  }

  function addToCart(): boolean {
    if (!validate() || !selected) return false;
    if (selected.inStock === false) {
      setErr(tNow('هذه الفئة غير متوفّرة حاليًا، اختر فئة أخرى.'));
      return false;
    }
    cart.add({
      productId: selected.id,
      sku: selected.sku,
      nameAr: arabicName(selected),
      nameEn: selected.nameEn || selected.nameAr,
      imageUrl: selected.imageUrl,
      unitPrice: selected.sellPrice,
      currency: selected.currency,
      quantity: 1,
      gameId: selected.gameId,
      delivery: selected.delivery,
      maxPerOrder: selected.maxPerOrder,
      inputs: field ? [{ key: 'phone', value: cleanPhone(phone) }] : [],
    });
    play('success'); // أُضيف إلى السلّة
    return true;
  }

  return (
    <>
      <Back href={manyOps ? `/airtime?c=${country}` : '/airtime'} label={manyOps ? t('كل الشبكات') : t('كل الدول')} />
      <h1 className="flex items-center gap-2 text-2xl font-extrabold">
        <span aria-hidden>{flagOf(country)}</span>
        {opName ? <bdi>{opName}</bdi> : areas?.nameAr ? <bdi>{areas.nameAr}</bdi> : t(section.title)}
      </h1>
      {areas?.nameAr && opName && (
        <p className="mt-1 text-sm font-bold text-muted">
          <bdi>{areas.nameAr}</bdi>
        </p>
      )}

      {failed && (
        <p role="alert" className="mt-4 text-sm text-bad">
          {t(section.loadError)}
        </p>
      )}

      {field && (
        <label className="mt-5 flex max-w-md flex-col gap-1.5">
          <span className="text-sm font-semibold">{t(field.labelAr)}</span>
          <input
            type="tel"
            inputMode="tel"
            dir="ltr"
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value);
              setErr(null);
            }}
            placeholder="+"
            autoComplete="off"
            className="surface-2 hairline min-h-12 rounded-xl border px-4 text-[16px] outline-none focus:border-teal"
          />
          <span className="text-xs leading-relaxed text-muted">
            {t('اكتب الرقم مع مفتاح الدولة، أرقامًا فقط. تأكّد أن الرقم تابع لهذه الشبكة؛ الشحن لا يُسترجع بعد وصوله.')}
          </span>
        </label>
      )}
      {items && !field && items.length > 0 && (
        <p className="mt-4 max-w-2xl text-sm text-muted">{t('بطاقة برمز: يصلك الرمز بعد تأكيد الدفع، ولا حاجة لرقم هاتف.')}</p>
      )}

      <p className="mt-6 text-sm font-bold">{t('اختر القيمة')}</p>
      <div className="mt-3 grid grid-cols-2 gap-2.5 min-[480px]:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {!items && !failed
          ? Array.from({ length: 6 }).map((_, i) => <div key={i} className="skel h-20 rounded-2xl" />)
          : items?.map((p) => {
              const out = p.inStock === false;
              const on = p.id === chosen;
              const label = face(p);
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={out}
                  onClick={() => {
                    setChosen(p.id);
                    setErr(null);
                  }}
                  aria-pressed={on}
                  className={`surface flex min-h-20 flex-col items-center justify-center gap-0.5 rounded-2xl px-2 py-2.5 text-center shadow-card transition disabled:opacity-45 ${
                    on ? 'ring-2 ring-teal' : 'hover:shadow-float'
                  }`}
                >
                  <span className="tnum text-base font-extrabold" dir="ltr">
                    {label ?? <bdi>{p.nameAr}</bdi>}
                  </span>
                  <span className="tnum text-xs font-bold text-teal">{money(p.sellPrice, p.currency)}</span>
                  {out && <span className="text-[10px] font-bold text-muted">{t('غير متوفّر')}</span>}
                </button>
              );
            })}
      </div>
      {items && items.length === 0 && <p className="mt-4 text-sm text-muted">{t(section.noneAtAll)}</p>}

      {selected && (
        <p className="mt-4 text-sm leading-relaxed">
          <bdi>{selected.nameAr}</bdi>
        </p>
      )}
      {err && (
        <p role="alert" className="mt-3 text-sm font-bold text-bad">
          {err}
        </p>
      )}
      {items && items.length > 0 && (
        <div className="mt-5 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => {
              if (addToCart()) router.push('/checkout');
            }}
            className="btn-brand min-h-12 min-w-40 rounded-xl px-6 text-[15px] font-bold"
          >
            {t('اشترِ الآن')}
          </button>
          <button
            type="button"
            onClick={() => {
              if (addToCart()) {
                setAdded(true);
                setTimeout(() => setAdded(false), 2200);
              }
            }}
            className="btn-quiet inline-flex min-h-12 items-center gap-2"
          >
            <CartIcon size={18} />
            {added ? t('أُضيف إلى السلّة') : t('أضف إلى السلّة')}
          </button>
        </div>
      )}
    </>
  );
}

function AirtimeInner() {
  const params = useSearchParams();
  const rawC = params.get('c');
  const rawOp = params.get('op');
  const country = rawC && COUNTRY_RE.test(rawC) ? rawC : null;
  const op = country && rawOp && OP_RE.test(rawOp) ? rawOp : null;
  return (
    <div className="mx-auto max-w-page px-4 py-8">
      {country && op ? (
        <Amounts key={`${country}:${op}`} country={country} op={op} />
      ) : country ? (
        <Operators key={country} country={country} />
      ) : (
        <Countries initial={(params.get('q') ?? '').slice(0, 60)} />
      )}
    </div>
  );
}

export default function AirtimeSection() {
  const t = useT();
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-page px-4 py-8" aria-label={t('جارٍ التحميل…')}>
          <div className="skel h-8 w-48" />
          <div className="skel mt-3 h-4 w-3/4" />
          <div className="skel mt-5 h-12 rounded-2xl" />
        </div>
      }
    >
      <AirtimeInner />
    </Suspense>
  );
}
