'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { catalog } from '@/lib/api';
import { bulkSection, type BulkSection } from '@/lib/bulk';
import { useCurrency } from '@/lib/currency';
import { money } from '@/lib/format';
import { useT } from '@/lib/i18n';
import type { Product } from '@/lib/types';
import { CloseIcon, SearchIcon } from './icons';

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

type List = {
  items: Product[];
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

function ItemCardSkeleton() {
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

function BulkInner({ section }: { section: BulkSection }) {
  const t = useT();
  const params = useSearchParams();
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
    (page: number) =>
      catalog.products({ category: section.category, search: query || undefined, currency, page, limit: PER_PAGE }),
    [section.category, query, currency],
  );

  // الصفحة الأولى من جديد عند تغيّر البحث أو العملة
  useEffect(() => {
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
  }, [fetchPage, tick]);

  const loadMore = () => {
    if (list.status !== 'idle' && list.status !== 'more-error') return;
    const id = seq.current;
    setList((l) => ({ ...l, status: 'more', error: null }));
    fetchPage(list.page + 1)
      .then((r) => {
        if (id !== seq.current) return;
        setList((l) => {
          // منتج ظهر في الصفحة السابقة (تغيّر الترتيب بين الطلبين) لا يتكرر
          const seen = new Set(l.items.map((p) => p.id));
          return {
            items: [...l.items, ...r.data.filter((p) => !seen.has(p.id))],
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

  const loading = list.status === 'loading';
  const failed = list.status === 'error';
  const typed = search.trim();

  return (
    <div className="mx-auto max-w-page px-4 py-8">
      <h1 className="text-2xl font-extrabold">{t(section.title)}</h1>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{t(section.intro)}</p>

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
          placeholder={t(section.placeholder)}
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

      {/* عدد النتائج، حتى لا تُظن قائمة مضيّقة أنها كل القسم */}
      <p className="mt-4 min-h-5 text-xs font-semibold text-muted" aria-live="polite">
        {!loading && !failed && list.total > 0 ? t('النتائج: {n}', { n: list.total }) : null}
      </p>

      {failed && (
        <div className="mt-2 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad">
          {list.error ?? t(section.loadError)}
          <button onClick={() => setTick((n) => n + 1)} className="flex-none font-bold underline">
            {t('إعادة المحاولة')}
          </button>
        </div>
      )}

      {!failed && (
        <div className={`mt-2 ${GRID}`}>
          {loading
            ? Array.from({ length: 10 }).map((_, i) => <ItemCardSkeleton key={i} />)
            : list.items.map((p) => <ItemCard key={p.id} p={p} section={section} />)}
          {list.status === 'more' && Array.from({ length: 5 }).map((_, i) => <ItemCardSkeleton key={`more-${i}`} />)}
        </div>
      )}

      {!loading && !failed && list.items.length === 0 && (
        <div className="surface mt-2 rounded-2xl p-6 text-center shadow-card sm:p-10">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-teal/10 text-teal">
            <SearchIcon size={26} />
          </div>
          <p className="mt-4 font-extrabold">
            {query ? t(section.noneFor, { search: isolate(query) }) : t(section.noneAtAll)}
          </p>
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
      {!loading && !failed && list.items.length > 0 && (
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
          <p className="text-xs text-muted">{t('يُعرض {shown} من {total}', { shown: list.items.length, total: list.total })}</p>
        </div>
      )}
    </div>
  );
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
      {/* key: الانتقال بين القسمين يبدأ بحثًا وقائمة جديدين */}
      <BulkInner key={section.id} section={section} />
    </Suspense>
  );
}
