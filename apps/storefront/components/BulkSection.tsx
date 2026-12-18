'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { catalog, type Area, type BrandAreas, type CardBrand } from '@/lib/api';
import { bulkSection, countText, type BulkSection } from '@/lib/bulk';
import { cardUseOf, cardsHref, inCardUse, loadCardBrands, type CardUse } from '@/lib/card-uses';
import { useCurrency } from '@/lib/currency';
import { money } from '@/lib/format';
import { useLang, useT } from '@/lib/i18n';
import type { Product } from '@/lib/types';
import { CloseIcon, SearchIcon } from './icons';
import CardUsesButton, { useCardUses } from './CardUsesDrawer';

/**
 * صفحة قسم كبير (مفاتيح الألعاب في /keys، بطاقات الدول الأخرى في /cards):
 * آلاف المنتجات، فالبحث والتقسيم إلى صفحات في الخادم، وكل بطاقة تفتح صفحة المنتج.
 */

/** منتجات في كل صفحة من الخادم. */
const PER_PAGE = 30;
/** انتظار بعد آخر حرف قبل إرسال البحث. */
const DEBOUNCE_MS = 300;
/** بحث بحرف واحد يطابق كل شيء تقريبًا: يُرسل من حرفين. */
const MIN_SEARCH = 2;

/** Typed text inside a sentence keeps its own direction (Latin in Arabic keeps the «» on the right sides). */
const isolate = (s: string) => `⁨${s}⁩`;

/** صف في القائمة: علامة (في قسم مجمَّع) أو منتج. */
type Row = Product | CardBrand;
const isBrand = (r: Row): r is CardBrand => 'count' in r && 'key' in r;

/** رمز علامة صالح في العنوان (?brand=). */
const BRAND_RE = /^[a-z0-9-]{1,80}$/;
/** رمز منطقة صالح في العنوان (?area=). */
const AREA_RE = /^[A-Z0-9-]{2,30}$/;

/** علم المنطقة: علم الدولة من رمزها، وكرة أرضية للعالمي وباقي العالم. */
function flagOf(code: string): string {
  if (code === 'GLOBAL') return '🌍';
  if (code === 'ROW') return '🌐';
  if (/^[A-Z]{2}$/.test(code)) return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
  return '🗺️';
}

/** بطاقة منطقة: العلم والاسم وعدد ما فيها؛ تفتح ما يتوفر للعلامة في هذه المنطقة. */
function AreaCard({ a, href, section }: { a: Area; href: string; section: BulkSection }) {
  const t = useT();
  return (
    <Link
      href={href}
      className="surface flex min-h-[64px] items-center gap-3 rounded-2xl px-3 py-2.5 shadow-card transition hover:shadow-float"
    >
      <span aria-hidden className="text-[28px] leading-none">
        {flagOf(a.code)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-bold">
          <bdi>{a.nameAr}</bdi>
        </span>
        <span className="block text-xs text-muted">{t(countText(section, a.count), { n: a.count })}</span>
      </span>
    </Link>
  );
}

type List = {
  items: Row[];
  page: number;
  pages: number;
  total: number;
  status: 'loading' | 'more' | 'idle' | 'error' | 'more-error';
  error: string | null;
};

const EMPTY: List = { items: [], page: 0, pages: 0, total: 0, status: 'loading', error: null };

function ItemCard({ p, section }: { p: Product; section: BulkSection }) {
  const t = useT();
  const out = p.inStock === false;
  const discount = p.discountPercent ?? 0;
  // الاسم كاملًا: يذكر المنصة (ستيم، إكس بوكس…) والمنطقة
  const name = p.nameAr || p.nameEn;
  // صورة المورّد تُعرض كاملة في قسم البطاقات؛ الصورة البديلة تملأ البطاقة
  const fit = p.imageUrl && section.imageFit === 'contain' ? 'object-contain p-2' : 'object-cover';
  return (
    <Link href={`/products/${encodeURIComponent(p.sku)}`} className="group flex min-w-0 flex-col gap-2">
      <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-[rgb(var(--surface-2))] shadow-card transition duration-200 group-hover:-translate-y-0.5 group-hover:shadow-float group-active:scale-[0.97]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={p.imageUrl || section.fallbackImage}
          alt=""
          loading="lazy"
          className={`h-full w-full ${fit} ${out ? 'opacity-45 grayscale' : ''}`}
        />
        {discount > 0 && (
          // dir=ltr keeps the minus in front ("-5%") inside right-to-left text
          <span
            dir="ltr"
            className="absolute start-1.5 top-1.5 rounded-full bg-gold px-1.5 py-0.5 text-[10px] font-extrabold text-ink-950"
          >
            -{discount}%
          </span>
        )}
        {out && (
          <span className="absolute inset-x-1.5 bottom-1.5 rounded-full bg-ink-950/75 px-1.5 py-0.5 text-center text-[10px] font-extrabold leading-tight text-white">
            {t('غير متوفّر')}
          </span>
        )}
      </div>
      <div className={`px-0.5 ${out ? 'opacity-60' : ''}`}>
        {/* الأسماء لاتينية أحيانًا: تُعزل اتجاهيًا حتى لا تنقلب الأقواس، وتبقى محاذاتها مع السعر */}
        <div className="line-clamp-2 min-h-[2.5em] text-[13px] font-bold leading-[1.25] [overflow-wrap:anywhere] sm:text-sm">
          <bdi>{name}</bdi>
        </div>
        <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-xs">
          <span className="tnum font-bold text-teal">{money(p.sellPrice, p.currency)}</span>
          {discount > 0 && p.listPrice && (
            <span className="tnum text-[11px] text-muted line-through">{money(p.listPrice, p.currency)}</span>
          )}
        </div>
      </div>
    </Link>
  );
}

/** بطاقة علامة: تفتح كل بطاقاتها (كل الفئات والدول) بدل تكرارها في القائمة. use: القسم المختار يبقى للرجوع. */
export function BrandCard({ b, section, use }: { b: CardBrand; section: BulkSection; use?: CardUse }) {
  const t = useT();
  const href = `${section.path}?brand=${encodeURIComponent(b.key)}${use ? `&use=${use.id}` : ''}`;
  return (
    <Link href={href} className="group flex min-w-0 flex-col gap-2">
      <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-[rgb(var(--surface-2))] shadow-card transition group-hover:shadow-float">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={b.imageUrl || section.fallbackImage}
          alt=""
          loading="lazy"
          className={`h-full w-full ${b.imageUrl ? 'object-contain p-2' : 'object-cover opacity-80'}`}
        />
      </div>
      <div className="px-0.5">
        <div className="line-clamp-2 text-[13px] font-bold leading-[1.25] [overflow-wrap:anywhere] sm:text-sm">
          <bdi>{b.nameAr}</bdi>
        </div>
        <div className="mt-1 text-xs text-muted">{t(countText(section, b.count), { n: b.count })}</div>
      </div>
    </Link>
  );
}

export function ItemCardSkeleton() {
  return (
    // شكل البطاقة نفسه: الصورة، سطرا الاسم، السعر
    <div aria-hidden className="flex flex-col gap-2">
      <div className="skel aspect-[4/3] rounded-xl" />
      <div className="skel h-3.5 w-3/4" />
      <div className="skel h-3.5 w-1/2" />
      <div className="skel h-3 w-1/3" />
    </div>
  );
}

const GRID = 'grid grid-cols-2 gap-x-3 gap-y-5 min-[480px]:grid-cols-3 md:grid-cols-4 lg:grid-cols-5';

/** مناطق كل علامة بعد أول وصول لها (قسم:علامة)، طوال بقاء الصفحة مفتوحة. */
const areasCache = new Map<string, BrandAreas>();

function BulkInner({ section, brand, area }: { section: BulkSection; brand: string | null; area: string | null }) {
  const t = useT();
  const lang = useLang();
  const params = useSearchParams();
  // قسم مجمَّع بلا علامة مختارة: تُعرض العلامات، والبحث فيها
  const brandsView = section.grouped && !brand;
  // بطاقات الدول الأخرى: العلامات كلها مرتبة بالأهمية (lib/card-uses.ts) وتُصفّى بقسم الاستخدام (?use=)
  const ranked = brandsView && section.id === 'cards';
  const use = section.id === 'cards' ? cardUseOf(params.get('use')) : undefined;
  const currency = useCurrency();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [query, setQuery] = useState(() => {
    const q = (params.get('q') ?? '').trim();
    return q.length >= MIN_SEARCH ? q : '';
  });
  const [list, setList] = useState<List>(EMPTY);
  const [tick, setTick] = useState(0);
  // رقم آخر طلب: ردّ طلب أقدم (بحث سابق أو عملة سابقة) يُهمل
  const seq = useRef(0);

  // البحث يُرسل بعد توقف الكتابة
  useEffect(() => {
    const timer = setTimeout(() => {
      const q = search.trim();
      setQuery(q.length >= MIN_SEARCH ? q : '');
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  // ما كُتب يبقى في العنوان (?q=)، فالرجوع من صفحة منتج يعيد النتائج نفسها
  useEffect(() => {
    const url = new URL(window.location.href);
    if ((url.searchParams.get('q') ?? '') === query) return;
    if (query) url.searchParams.set('q', query);
    else url.searchParams.delete('q');
    window.history.replaceState(window.history.state, '', url);
  }, [query]);

  const fetchPage = useCallback(
    (page: number): Promise<{ data: Row[]; meta: { page: number; pages: number; total: number } }> =>
      ranked
        ? loadCardBrands(section.category, query || undefined).then((data) => ({
            data,
            meta: { page: 1, pages: 1, total: data.length },
          }))
        : brandsView
        ? catalog.cardBrands({ category: section.category, search: query || undefined, page, limit: PER_PAGE })
        : catalog.products({
            category: section.category,
            brand: brand ?? undefined,
            area: area ?? undefined,
            search: query || undefined,
            currency,
            page,
            limit: PER_PAGE,
          }),
    [ranked, brandsView, brand, area, section.category, query, currency],
  );

  // مناطق العلامة المختارة (العالمي وأوروبا ثم الدول بأعلامها)، محفوظة لكل علامة كي لا تقفز
  // الصفحة عند الانتقال بين العلامة ومناطقها
  const areasKey = brand ? `${section.category}:${brand}` : '';
  const [areas, setAreas] = useState<BrandAreas | null>(() => (areasKey && areasCache.get(areasKey)) || null);
  useEffect(() => {
    if (!brand || areasCache.has(areasKey)) return;
    let alive = true;
    catalog
      .brandAreas(section.category, brand)
      .then((r) => {
        areasCache.set(areasKey, r);
        if (alive) setAreas(r);
      })
      .catch(() => alive && setAreas({ key: brand, nameAr: null, nameEn: null, areas: [] }));
    return () => {
      alive = false;
    };
  }, [brand, areasKey, section.category]);

  // صفحة العلامة بلا منطقة ولا بحث تنتظر المناطق أولًا؛ وإن كانت منطقتين فأكثر فلا تُطلب المنتجات
  // أصلًا (لن تُعرض، وخطؤها كان يظهر فوق شبكة المناطق)
  const wantAreas = !!brand && !area && !query;
  const areasReady = !wantAreas || areas !== null;
  const skipList = wantAreas && !!areas && areas.areas.length > 1;

  // الصفحة الأولى من جديد عند تغيّر البحث أو العملة
  useEffect(() => {
    if (!areasReady || skipList) return;
    const id = ++seq.current;
    setList(EMPTY);
    fetchPage(1)
      .then((r) => {
        if (id !== seq.current) return;
        setList({ items: r.data, page: r.meta.page, pages: r.meta.pages, total: r.meta.total, status: 'idle', error: null });
      })
      .catch((err: unknown) => {
        if (id !== seq.current) return;
        setList({ ...EMPTY, status: 'error', error: err instanceof Error && err.message ? err.message : null });
      });
  }, [fetchPage, tick, areasReady, skipList]);

  const loadMore = () => {
    if (list.status !== 'idle' && list.status !== 'more-error') return;
    const id = seq.current;
    setList((l) => ({ ...l, status: 'more', error: null }));
    fetchPage(list.page + 1)
      .then((r) => {
        if (id !== seq.current) return;
        setList((l) => {
          // منتج ظهر في الصفحة السابقة (تغيّر الترتيب بين الطلبين) لا يتكرر
          const idOf = (x: Row) => (isBrand(x) ? x.key : x.id);
          const seen = new Set(l.items.map(idOf));
          return {
            items: [...l.items, ...r.data.filter((x) => !seen.has(idOf(x)))],
            page: r.meta.page,
            pages: r.meta.pages,
            total: r.meta.total,
            status: 'idle',
            error: null,
          };
        });
      })
      .catch((err: unknown) => {
        if (id !== seq.current) return;
        setList((l) => ({ ...l, status: 'more-error', error: err instanceof Error && err.message ? err.message : null }));
      });
  };

  // القسم المختار يصفّي العلامات المحمَّلة كلها في المتصفح
  const items = useMemo(
    () => (ranked && use ? list.items.filter((x) => isBrand(x) && inCardUse(use, x.key)) : list.items),
    [ranked, use, list.items],
  );
  const total = ranked && use ? items.length : list.total;
  const { uses } = useCardUses(ranked);

  const loading = list.status === 'loading';
  const failed = list.status === 'error';
  const typed = search.trim();
  // اسم العلامة المختارة من أول بطاقة لها
  const first = list.items.find((x): x is Product => !isBrand(x));
  const named = (first?.metadata as { cardBrand?: { ar?: string; en?: string } } | null | undefined)?.cardBrand;
  const brandName = brand ? areas?.nameAr || (lang === 'ar' ? named?.ar : named?.en || named?.ar) : undefined;
  // علامة بمنطقتين أو أكثر، بلا منطقة مختارة ولا بحث: تُعرض المناطق أولًا
  const showAreas = skipList;
  // المناطق لم تصل بعد: هيكل التحميل بدل قائمة تتبدّل بعد لحظة
  const areasPending = wantAreas && areas === null;
  const busy = loading || areasPending;
  const chosen = area ? areas?.areas.find((a) => a.code === area) : undefined;
  const brandHref = brand ? `${section.path}?brand=${encodeURIComponent(brand)}` : section.path;
  // الرجوع من علامة إلى القائمة يعيد القسم المختار
  const backHref = use ? cardsHref(use.id) : section.path;

  // اختيار قسم: الرابط نفسه مع البحث المكتوب
  const chipFor = (id: CardUse['id'] | null, label: string) => (
    <Link
      key={id ?? 'all'}
      href={cardsHref(id, query)}
      replace
      scroll={false}
      aria-current={(use?.id ?? null) === id ? 'page' : undefined}
      className="chip"
    >
      {label}
    </Link>
  );

  const body = (
    <div className="min-w-0">
      {brand ? (
        <>
          <Link
            href={area ? brandHref : backHref}
            className="inline-flex min-h-10 items-center text-sm font-bold text-teal hover:underline"
          >
            {area ? t('كل المناطق') : t('كل {section}', { section: t(section.title) })}
          </Link>
          <h1 className="text-2xl font-extrabold">{brandName ? <bdi>{brandName}</bdi> : t(section.title)}</h1>
          {area && !areas && <div className="skel mt-2 h-7 w-32 rounded-full" />}
          {chosen && (
            <p className="mt-2 inline-flex items-center gap-2 rounded-full bg-[rgb(var(--surface-2))] px-3 py-1 text-sm font-bold">
              <span aria-hidden className="text-lg leading-none">
                {flagOf(chosen.code)}
              </span>
              <bdi>{chosen.nameAr}</bdi>
            </p>
          )}
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            {t(section.groupIntro)}
          </p>
        </>
      ) : (
        <>
          <h1 className="text-2xl font-extrabold">
            {t(section.title)}
            {use && (
              <>
                <span className="text-muted"> · </span>
                <span className="text-teal">{t(use.label)}</span>
              </>
            )}
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{t(section.intro)}</p>
        </>
      )}

      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(typed.length >= MIN_SEARCH ? typed : '');
        }}
        className="surface mt-5 flex min-h-12 items-center gap-2 rounded-2xl py-1 pe-1.5 ps-4 shadow-card focus-within:border-teal"
      >
        <SearchIcon size={20} className="flex-none text-muted" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={brand ? t(section.groupPlaceholder) : t(section.placeholder)}
          aria-label={t(section.searchIn)}
          enterKeyHint="search"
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
      </form>

      {ranked && (
        // زر الأقسام الجانبي ثم الأقسام نفسها في صف يمرَّر أفقيًا؛ على الشاشات العريضة عمود جانبي بدلها
        <div className="no-scrollbar -mx-4 mt-3 flex items-center gap-2 overflow-x-auto px-4 pb-1 lg:hidden">
          <CardUsesButton
            current={use?.id ?? null}
            q={query || undefined}
            className="inline-flex min-h-10 flex-none items-center gap-1.5 rounded-full bg-teal px-4 text-sm font-bold text-white"
          />
          <span aria-hidden className="mx-0.5 h-5 w-px flex-none bg-[rgb(var(--line))]" />
          {chipFor(null, t('الكل'))}
          {uses.map((u) => chipFor(u.use.id, t(u.use.label)))}
        </div>
      )}

      {/* عدد النتائج، حتى لا تُظن قائمة مضيّقة أنها كل القسم */}
      <p className="mt-4 min-h-5 text-xs font-semibold text-muted" aria-live="polite">
        {showAreas && areas
          ? t('المناطق: {n}', { n: areas.areas.length })
          : !busy && !failed && total > 0
          ? brandsView
            ? t(section.groupsCount, { n: total })
            : t('النتائج: {n}', { n: list.total })
          : null}
      </p>

      {failed && !showAreas && (
        <div className="mt-2 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad">
          {list.error ?? t(section.loadError)}
          <button onClick={() => setTick((n) => n + 1)} className="flex-none font-bold underline">
            {t('إعادة المحاولة')}
          </button>
        </div>
      )}

      {showAreas && areas && (
        <>
          <p className="mt-1 text-sm font-bold">{t('اختر المنطقة')}</p>
          <div className="mt-3 grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 md:grid-cols-3">
            {areas.areas.map((a) => (
              <AreaCard key={a.code} a={a} href={`${brandHref}&area=${encodeURIComponent(a.code)}`} section={section} />
            ))}
          </div>
        </>
      )}

      {areasPending && (
        // هيكل بشكل بطاقات المناطق: أغلب العلامات لها أكثر من منطقة
        <div className="mt-8 grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 md:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skel h-16 rounded-2xl" />
          ))}
        </div>
      )}

      {!failed && !showAreas && !areasPending && (
        <div className={`mt-2 ${GRID}`}>
          {busy
            ? Array.from({ length: 10 }).map((_, i) => <ItemCardSkeleton key={i} />)
            : items.map((x) =>
                isBrand(x) ? (
                  <BrandCard key={x.key} b={x} section={section} use={use} />
                ) : (
                  <ItemCard key={x.id} p={x} section={section} />
                ),
              )}
          {list.status === 'more' && Array.from({ length: 5 }).map((_, i) => <ItemCardSkeleton key={`more-${i}`} />)}
        </div>
      )}

      {!busy && !showAreas && !failed && items.length === 0 && (
        <div className="surface mt-2 rounded-2xl p-6 text-center shadow-card sm:p-10">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-teal/10 text-teal">
            <SearchIcon size={26} />
          </div>
          <p className="mt-4 font-extrabold">
            {query
              ? t(section.noneFor, { search: isolate(query) })
              : use
                ? t('لا توجد بطاقات في هذا القسم الآن.')
                : t(section.noneAtAll)}
          </p>
          {use && (
            <Link href={cardsHref(null, query)} replace scroll={false} className="btn-quiet mt-5">
              {t('كل الأقسام')}
            </Link>
          )}
          {query && (
            <>
              <p className="mt-1 text-sm text-muted">{t(section.emptyHint)}</p>
              <button type="button" onClick={() => setSearch('')} className="btn-quiet mt-5">
                {t('مسح البحث')}
              </button>
            </>
          )}
        </div>
      )}

      {/* المزيد: ثلاثون في كل مرة */}
      {!busy && !showAreas && !failed && items.length > 0 && (
        <div className="mt-8 flex flex-col items-center gap-2">
          {list.status === 'more-error' && (
            <p role="alert" className="text-sm text-bad">
              {list.error ?? t(section.loadError)}
            </p>
          )}
          {list.page < list.pages && (
            <button
              type="button"
              onClick={loadMore}
              disabled={list.status === 'more'}
              className="btn-quiet min-h-11 min-w-40 disabled:opacity-60"
            >
              {list.status === 'more'
                ? t('جارٍ التحميل…')
                : list.status === 'more-error'
                  ? t('إعادة المحاولة')
                  : t('عرض المزيد')}
            </button>
          )}
          <p className="text-xs text-muted">{t('يُعرض {shown} من {total}', { shown: items.length, total })}</p>
        </div>
      )}
    </div>
  );

  return (
    <div className="mx-auto max-w-page px-4 py-8">
      {ranked ? (
        // الشاشات العريضة: عمود الأقسام ثابت في جهة البداية، والعلامات بجانبه
        <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-8">
          <aside className="hidden lg:sticky lg:top-24 lg:block">
            <nav aria-label={t('الأقسام')} className="surface rounded-2xl p-2 shadow-card">
              <p className="px-2.5 pb-1 pt-1.5 text-sm font-extrabold">{t('الأقسام')}</p>
              <ul className="grid gap-0.5">
                {[{ id: null as CardUse['id'] | null, label: t('كل البطاقات'), emoji: '🌍', count: null as number | null }]
                  .concat(uses.map((u) => ({ id: u.use.id, label: t(u.use.label), emoji: u.use.emoji, count: u.count })))
                  .map((x) => {
                    const here = (use?.id ?? null) === x.id;
                    return (
                      <li key={x.id ?? 'all'}>
                        <Link
                          href={cardsHref(x.id, query)}
                          replace
                          scroll={false}
                          aria-current={here ? 'page' : undefined}
                          className={`flex min-h-10 items-center gap-2.5 rounded-xl px-2.5 text-sm font-bold transition hover:bg-[rgb(var(--surface-2))] ${
                            here ? 'bg-teal/10 text-teal' : 'text-muted hover:text-[rgb(var(--text))]'
                          }`}
                        >
                          <span aria-hidden className="text-base">
                            {x.emoji}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{x.label}</span>
                          {x.count != null && <span className="tnum text-xs font-semibold opacity-70">{x.count}</span>}
                        </Link>
                      </li>
                    );
                  })}
              </ul>
            </nav>
          </aside>
          {body}
        </div>
      ) : (
        body
      )}
    </div>
  );
}

/** key: الانتقال بين القسمين أو بين العلامات يبدأ بحثًا وقائمة جديدين. */
function BulkKeyed({ section }: { section: BulkSection }) {
  const params = useSearchParams();
  const raw = params.get('brand');
  const brand = section.grouped && raw && BRAND_RE.test(raw) ? raw : null;
  const rawArea = params.get('area');
  const area = brand && rawArea && AREA_RE.test(rawArea) ? rawArea : null;
  return <BulkInner key={`${section.id}:${brand ?? ''}:${area ?? ''}`} section={section} brand={brand} area={area} />;
}

export default function BulkSectionPage({ id }: { id: BulkSection['id'] }) {
  const t = useT();
  const section = bulkSection(id);
  return (
    <Suspense
      fallback={
        // شكل الصفحة نفسه، فلا يقفز شيء عند وصولها
        <div className="mx-auto max-w-page px-4 py-8" aria-label={t('جارٍ التحميل…')}>
          <div className="skel h-8 w-48" />
          <div className="skel mt-3 h-4 w-3/4" />
          <div className="skel mt-5 h-12 rounded-2xl" />
          <div className={`mt-8 ${GRID}`}>
            {Array.from({ length: 10 }).map((_, i) => (
              <ItemCardSkeleton key={i} />
            ))}
          </div>
        </div>
      }
    >
      <BulkKeyed section={section} />
    </Suspense>
  );
}
