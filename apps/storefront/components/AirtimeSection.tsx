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
import { airtimeCountryKey, simpleName, TN_NETWORKS, tunisianNetworks } from '@/lib/discovery';
import { VisualSearch } from '@/components/VisualSearch';
import CatalogArt from '@/components/CatalogArt';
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

/** بحث الشبكات يمرّ بالخادم، والنتائج العامة محفوظة لكل لغة. */
const countriesCache = new Map<string, CardBrand[]>();
async function loadCountries(lang: string, search = ''): Promise<CardBrand[]> {
  const cached = countriesCache.get(lang);
  if (!search && cached) return cached;
  const out: CardBrand[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await catalog.cardBrands({ category: CATEGORY, page, limit: PAGE, search: search || undefined });
    out.push(...r.data.filter((c) => COUNTRY_RE.test(c.key)));
    if (page >= r.meta.pages) break;
  }
  if (!search) countriesCache.set(lang, out);
  return out;
}

const copy = {
  ar: { search: 'ابحث بالدولة أو الشبكة، مثل تونس أو Ooredoo', none: 'لا توجد دولة أو شبكة مطابقة.', back: 'نتائج البحث', tn: 'شبكات تونس', unavailable: 'لا توجد فئات متاحة حاليًا' },
  fr: { search: 'Pays ou opérateur, ex. Tunisie ou Ooredoo', none: 'Aucun pays ou opérateur trouvé.', back: 'Résultats de recherche', tn: 'Réseaux en Tunisie', unavailable: 'Aucun montant disponible actuellement' },
  en: { search: 'Country or operator, e.g. Tunisia or Ooredoo', none: 'No matching country or network.', back: 'Search results', tn: 'Networks in Tunisia', unavailable: 'No amounts available right now' },
};

const areasCache = new Map<string, BrandAreas>();

function OperatorCard({ country, area, suffix }: { country: string; area: BrandAreas['areas'][number]; suffix: string }) {
  const t = useT();
  if (!OP_RE.test(area.code)) return null;
  return (
    <Link
      href={'/airtime?c=' + country + '&op=' + area.code + suffix}
      className="surface flex min-h-[72px] items-center gap-3 rounded-2xl px-3 py-2.5 shadow-card transition hover:shadow-float motion-safe:hover:-translate-y-0.5"
    >
      <span className="block size-12 shrink-0 overflow-hidden rounded-xl">
        <CatalogArt title={area.nameAr} kind="airtime" subtitle={area.nameEn} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-bold"><bdi>{area.nameAr}</bdi></span>
        <span className="block text-xs text-muted">{t('العروض: {n}', { n: area.count })}</span>
      </span>
    </Link>
  );
}

/** تظهر الفئة المفقودة كبطاقة تعريف بلا سعر أو زر، وتؤخذ روابط المتاح من الشبكات العامة فقط. */
function TunisiaTiles({ areas, search, suffix }: { areas: BrandAreas['areas']; search: string; suffix: string }) {
  const lang = useLang();
  return (
    <>
      {tunisianNetworks(search).map(({ ar, en, pattern }) => {
        const available = areas.filter((a) => OP_RE.test(a.code) && a.count > 0 && pattern.test(simpleName(a.nameEn + ' ' + a.nameAr)));
        if (available.length) return available.map((area) =>
          <OperatorCard key={area.code} country="tn" area={area} suffix={suffix} />);
        const title = lang === 'ar' ? ar : en;
        return (
          <div key={en} className="surface flex min-h-[72px] items-center gap-3 rounded-2xl px-3 py-2.5 shadow-card">
            <span className="block size-12 shrink-0 overflow-hidden rounded-xl">
              <CatalogArt title={title} kind="airtime" subtitle={en} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold"><bdi>{title}</bdi></span>
              <span className="block text-xs text-muted">{copy[lang].unavailable}</span>
            </span>
          </div>
        );
      })}
    </>
  );
}

function TunisiaDirectory({ listed, search, suffix }: { listed: boolean; search: string; suffix: string }) {
  const lang = useLang();
  const t = useT();
  const cacheKey = lang + ':tn';
  const [data, setData] = useState<BrandAreas | null>(() => areasCache.get(cacheKey) ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!listed || areasCache.has(cacheKey)) return;
    let alive = true;
    catalog.brandAreas(CATEGORY, 'tn').then((r) => {
      areasCache.set(cacheKey, r);
      if (alive) setData(r);
    }).catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [cacheKey, listed]);
  return (
    <section className="mt-5">
      <h2 className="flex items-center gap-2 text-base font-bold">
        <span aria-hidden>{flagOf('tn')}</span>{copy[lang].tn}
      </h2>
      <div className="mt-2 grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 md:grid-cols-3">
        {failed ? <p className="text-sm text-bad">{t(bulkSection('airtime').loadError)}</p> : listed && !data
          ? <div className="skel h-[72px] rounded-2xl" />
          : <TunisiaTiles areas={listed ? data?.areas ?? [] : []} search={search} suffix={suffix} />}
      </div>
    </section>
  );
}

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
  const [all, setAll] = useState<CardBrand[] | null>(() => countriesCache.get(lang) ?? null);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState(initial);
  const [tick, setTick] = useState(0);
  const [remote, setRemote] = useState<{ query: string; list: CardBrand[]; error: boolean } | null>(null);
  const q = search.trim();
  const query = q.length > 1 && !/[0-9٠-٩۰-۹]{6,}/.test(q) ? q : '';
  const suffix = query ? '&q=' + encodeURIComponent(query) : '';

  useEffect(() => { setSearch(initial); }, [initial]);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    loadCountries(lang)
      .then((r) => alive && setAll(r))
      .catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [lang, tick]);

  useEffect(() => {
    if (!query) { setRemote(null); return; }
    let alive = true;
    const timer = setTimeout(() => {
      loadCountries(lang, query)
        .then((list) => alive && setRemote({ query, list, error: false }))
        .catch(() => alive && setRemote({ query, list: [], error: true }));
    }, 320);
    return () => { alive = false; clearTimeout(timer); };
  }, [query, lang, tick]);

  // بحث محلي فوري بالأسماء والرمز، ثم نضيف البلدان التي تطابق اسم المشغّل في الكتالوج.
  const result = query && remote?.query === query ? remote : null;
  const waiting = !!query && !result;
  const shown = useMemo(() => {
    const needle = simpleName(q);
    const exactKey = airtimeCountryKey(q);
    const map = new Map<string, CardBrand>();
    for (const c of all ?? []) {
      if (exactKey ? c.key === exactKey : !needle || c.key === needle || simpleName(c.nameAr).includes(needle) || simpleName(c.nameEn).includes(needle)) {
        map.set(c.key, c);
      }
    }
    for (const c of result?.list ?? []) if (!exactKey || c.key === exactKey) map.set(c.key, c);
    return Array.from(map.values()).sort((a, b) => a.nameAr.localeCompare(b.nameAr, lang));
  }, [all, q, lang, result]);
  const directory = !!all && !failed && tunisianNetworks(q).length > 0;
  const listed = !!all?.some((c) => c.key === 'tn');
  const error = failed || result?.error;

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
          maxLength={60}
          placeholder={copy[lang].search}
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
        <VisualSearch onSearch={(value) => setSearch(value.slice(0, 60))} />
      </div>

      {directory && (
        <TunisiaDirectory key={lang} listed={listed} search={q} suffix={suffix} />
      )}
      <p className="mt-4 min-h-5 text-xs font-semibold text-muted" aria-live="polite">
        {waiting ? t('جارٍ التحميل…') : all && shown.length > 0 ? t(section.groupsCount, { n: shown.length }) : null}
      </p>

      {error && (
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
                href={`/airtime?c=${c.key}${suffix}`}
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

      {all && !error && !waiting && !directory && shown.length === 0 && (
        <div className="surface mt-2 rounded-2xl p-6 text-center shadow-card sm:p-10">
          <p className="font-extrabold">{search.trim() ? copy[lang].none : t(section.noneAtAll)}</p>
          <p className="mt-1 text-sm text-muted">{t(section.emptyHint)}</p>
        </div>
      )}
    </>
  );
}

function Operators({ country, suffix }: { country: string; suffix: string }) {
  const lang = useLang();
  const cacheKey = lang + ':' + country;
  const t = useT();
  const router = useRouter();
  const section = bulkSection('airtime');
  const [data, setData] = useState<BrandAreas | null>(() => areasCache.get(cacheKey) ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (areasCache.has(cacheKey)) return;
    let alive = true;
    catalog
      .brandAreas(CATEGORY, country)
      .then((r) => {
        areasCache.set(cacheKey, r);
        if (alive) setData(r);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [country, cacheKey]);

  // شبكة واحدة: مباشرة إلى القيم
  const only = country !== 'tn' && data?.areas.length === 1 ? data.areas[0].code : null;
  useEffect(() => {
    if (only && OP_RE.test(only)) router.replace(`/airtime?c=${country}&op=${only}${suffix}`, { scroll: false });
  }, [only, country, router, suffix]);

  return (
    <>
      <Back href={suffix ? '/airtime?' + suffix.slice(1) : '/airtime'} label={suffix ? copy[lang].back : t('كل الدول')} />
      <h1 className="flex items-center gap-2 text-2xl font-extrabold">
        <span aria-hidden>{flagOf(country)}</span>
        {data?.nameAr ? <bdi>{data.nameAr}</bdi> : country === 'tn' ? copy[lang].tn : t(section.title)}
      </h1>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{t(section.groupIntro)}</p>
      <p className="mt-4 text-sm font-bold">{t('اختر الشبكة')}</p>
      {failed && <p className="mt-2 text-sm text-bad">{t(section.loadError)}</p>}
      <div className="mt-3 grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 md:grid-cols-3">
        {!data && !failed
          ? Array.from({ length: 4 }).map((_, i) => <div key={i} className="skel h-16 rounded-2xl" />)
          : data && country === 'tn'
            ? <>
                <TunisiaTiles areas={data.areas} search="" suffix={suffix} />
                {data.areas.filter((a) => !TN_NETWORKS.some(({ pattern }) => pattern.test(simpleName(a.nameEn + ' ' + a.nameAr)))).map((a) =>
                  <OperatorCard key={a.code} area={a} country={country} suffix={suffix} />)}
              </>
            : data?.areas.map((a) => (
              <OperatorCard key={a.code} area={a} country={country} suffix={suffix} />
            ))}
      </div>
      {country !== 'tn' && data && data.areas.length === 0 && <p className="mt-4 text-sm text-muted">{t(section.noneAtAll)}</p>}
    </>
  );
}

function Amounts({ country, op, suffix }: { country: string; op: string; suffix: string }) {
  const lang = useLang();
  const cacheKey = lang + ':' + country;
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
  const [areas, setAreas] = useState<BrandAreas | null>(() => areasCache.get(cacheKey) ?? null);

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
    if (areasCache.has(cacheKey)) return;
    let alive = true;
    catalog
      .brandAreas(CATEGORY, country)
      .then((r) => {
        areasCache.set(cacheKey, r);
        if (alive) setAreas(r);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [country, cacheKey]);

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
      <Back href={manyOps ? `/airtime?c=${country}${suffix}` : suffix ? '/airtime?' + suffix.slice(1) : '/airtime'} label={manyOps ? t('كل الشبكات') : suffix ? copy[lang].back : t('كل الدول')} />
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
  const q = (params.get('q') ?? '').slice(0, 60);
  const suffix = q ? '&q=' + encodeURIComponent(q) : '';
  const rawOp = params.get('op');
  const country = rawC && COUNTRY_RE.test(rawC) ? rawC : null;
  const op = country && rawOp && OP_RE.test(rawOp) ? rawOp : null;
  return (
    <div className="mx-auto max-w-page px-4 py-8">
      {country && op ? (
        <Amounts key={`${country}:${op}`} country={country} op={op} suffix={suffix} />
      ) : country ? (
        <Operators key={country} country={country} suffix={suffix} />
      ) : (
        <Countries initial={q} />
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
