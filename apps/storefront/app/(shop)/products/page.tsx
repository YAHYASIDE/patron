'use client';

import CatalogArt from '@/components/CatalogArt';
import ProductFeed from '@/components/ProductFeed';
import { catalogQuery, phoneShortcuts, productTarget, paymentSearchTarget } from '@/lib/discovery';
import { money } from '@/lib/format';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCurrency } from '@/lib/currency';
import { groupBrands, useCatalog, type Brand } from '@/lib/brands';
import { collapseFamilies, familyId } from '@/lib/families';
import { useLang, useT, type Lang } from '@/lib/i18n';
import { SECTIONS, topBrands } from '@/lib/sections';
import { noteCatalog } from '@/lib/fresh';
import BrandGrid, { SectionTabs, filterBrands } from '@/components/BrandGrid';
import SearchSuggest, { useBulkHits } from '@/components/SearchSuggest';
import SuggestButton from '@/components/SuggestProduct';
import BrandTile from '@/components/BrandTile';
import { SearchIcon } from '@/components/icons';
import BulkLinks from '@/components/BulkEntry';
import { UsesButton } from '@/components/UseChips';
import { BULK_SECTIONS, type BulkSection } from '@/lib/bulk';

const SORTS = [
  { id: 'best', label: 'الأنسب' },
  { id: 'cheap', label: 'الأرخص' },
  { id: 'dear', label: 'الأغلى' },
  { id: 'name', label: 'الاسم' },
] as const;
type SortId = (typeof SORTS)[number]['id'];

/** Typed text inside a sentence keeps its own direction (Latin in Arabic keeps the «» on the right sides). */
const isolate = (s: string) => `⁨${s}⁩`;

// a brand's price is its cheapest denomination ("from …")
const from = (b: Brand) => parseFloat(b.products[0]?.sellPrice ?? '0');

function arrange(list: Brand[], sort: SortId, offers: boolean, lang: Lang): Brand[] {
  const out = offers ? list.filter((b) => b.maxDiscount > 0) : list.slice();
  if (sort === 'cheap') out.sort((a, b) => from(a) - from(b));
  if (sort === 'dear') out.sort((a, b) => from(b) - from(a));
  if (sort === 'name') out.sort((a, b) => a.title.localeCompare(b.title, lang));
  return out;
}


/** مداخل الأقسام الكبيرة في كل تبويب: كلها في «الكل»، والمفاتيح مع بطاقات الألعاب، وبطاقات الدول مع بطاقات المتاجر، ورصيد الدول مع رصيد الهاتف. */
function bulkFor(sectionId: string | null): BulkSection['id'][] {
  if (!sectionId) return BULK_SECTIONS.map((b) => b.id);
  if (sectionId === 'game-cards') return ['keys'];
  if (sectionId === 'cards') return ['cards'];
  // رصيد موريتانيا في قسم «رصيد الهاتف»، ورصيد الدول الأخرى في صفحته
  if (sectionId === 'mobile') return ['airtime'];
  return [];
}

function ProductsInner() {
  const t = useT();
  const lang = useLang();
  const params = useSearchParams();
  const router = useRouter();
  // قسم غير معروف في الرابط (?s=…) يُعامل كأن لا قسم: كل المنتجات
  const requested = params.get('s');
  const sectionId = SECTIONS.some((x) => x.id === requested) ? requested : null;
  const routeQuery = (params.get('q') ?? '').slice(0, 100);
  const [search, setSearch] = useState(routeQuery);
  // التنقّل من المساعد أو من نتائج أخرى قد يغيّر العنوان مع بقاء الصفحة نفسها مركّبة.
  useEffect(() => { setSearch(routeQuery); }, [routeQuery]);
  const currency = useCurrency();
  const [sort, setSort] = useState<SortId>('best');
  const [offers, setOffers] = useState(params.get('offers') === '1');

  const { products, error, loading, reload } = useCatalog(currency);
  const brands = useMemo(() => (products ? groupBrands(products) : []), [products]);
  const shown = arrange(filterBrands(brands, sectionId, search), sort, offers, lang);
  // نتائج البحث الأولى: بطاقة لكل لعبة (نسخها Auto وReserve والمناطق في صفحتها)، ولا تتكرر في «كل المنتجات» تحتها
  const top = useMemo(() => collapseFamilies(shown).slice(0, 12), [shown]);
  const topFamilies = useMemo(() => new Set(top.map(familyId)), [top]);
  const remote = useBulkHits(search);
  const query = search.trim().replace(/\s+/g, ' ').slice(0, 100);
  const pending = query.length > 1 && remote.query !== query;
  const shortcuts = !offers && (!sectionId || sectionId === 'mobile') ? phoneShortcuts(query) : [];
  const relevant = new Set(bulkFor(sectionId));
  const hits = remote.items.filter(({ product, section }) => relevant.has(section.id) && (!offers || (product.discountPercent ?? 0) > 0));
  const seen = new Set<string>();
  const rows = hits.filter(({product}) => {
    const href = productTarget(product);
    if (seen.has(href)) return false;
    seen.add(href);
    return true;
  });
  if (sort === 'cheap' || sort === 'dear') rows.sort((a,b) => (Number(a.product.sellPrice)-Number(b.product.sellPrice)) * (sort === 'cheap' ? 1 : -1));
  if (sort === 'name') rows.sort((a,b) => a.product.nameAr.localeCompare(b.product.nameAr,lang));
  const fullSearch = !!query && !sectionId && !offers && sort === 'best';
  const empty = !fullSearch && !loading && !error && !pending && !remote.failed && !shortcuts.length && !shown.length && !rows.length;
  const hasOffers = brands.some((b) => b.maxDiscount > 0);
  const active = SECTIONS.find((x) => x.id === sectionId);

  useEffect(() => noteCatalog(brands), [brands]);

  // keep what was typed in the address (?q=), so Back from a brand returns to the same results
  useEffect(() => {
    const timer = setTimeout(() => {
      const url = new URL(window.location.href);
      if ((url.searchParams.get('q') ?? '').slice(0, 100) !== routeQuery) return;
      const q = search.trim();
      if ((url.searchParams.get('q') ?? '') === q) return;
      if (q) url.searchParams.set('q', q);
      else url.searchParams.delete('q');
      window.history.replaceState(null, '', url);
    }, 350);
    return () => clearTimeout(timer);
  }, [search, routeQuery]);

  return (
    <div className="mx-auto max-w-page px-4 py-8">
      <h1 className="text-2xl font-extrabold">{active ? t(active.label) : t('كل المنتجات')}</h1>

      {/* the grid filters as you type; the suggestions jump straight to a brand */}
      <SearchSuggest
        brands={brands}
        results={remote}
        value={search}
        onChange={setSearch}
        placeholder={t('ابحث: ببجي، آيتونز، نتفلكس، ماتل…')}
        popular={topBrands(brands)}
        className="surface mt-5 flex min-h-12 items-center gap-2 rounded-2xl py-1 pe-1.5 ps-4 shadow-card focus-within:border-teal"
      />

      <div className="mt-4">
        <SectionTabs
          brands={brands}
          lead={
            // بطاقات الدول الأخرى أولًا (طلب المالك)، ثم أقسام المتجر
            <>
              <UsesButton />
              <Link href="/cards" className="chip">
                <span aria-hidden>🌍</span>
                {t('بطاقات الدول الأخرى')}
              </Link>
              <span aria-hidden className="mx-0.5 h-5 w-px flex-none bg-[rgb(var(--line))]" />
            </>
          }
          value={sectionId}
          onChange={(id) => {
            const q = search.trim();
            const qs = new URLSearchParams();
            if (id) qs.set('s', id);
            if (q) qs.set('q', q);
            router.replace(qs.toString() ? `/products?${qs}` : '/products', { scroll: false });
          }}
        />
      </div>

      <div
        className="no-scrollbar -mx-4 mt-2.5 flex items-center gap-2 overflow-x-auto px-4 pb-1"
        role="group"
        aria-label={t('ترتيب')}
      >
        {SORTS.map((o) => (
          <button
            key={o.id}
            onClick={() => setSort(o.id)}
            aria-pressed={sort === o.id}
            className="chip"
          >
            {t(o.label)}
          </button>
        ))}
        {hasOffers && (
          <>
            <span aria-hidden className="mx-1 h-5 w-px flex-none bg-[rgb(var(--line))]" />
            <button onClick={() => setOffers((v) => !v)} aria-pressed={offers} className="chip">
              {t('عروض وتخفيضات')}
            </button>
          </>
        )}
      </div>

      {error && (
        <div className="mt-6 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad">
          {error}
          <button onClick={reload} className="font-bold underline">
            {t('إعادة المحاولة')}
          </button>
        </div>
      )}

      {paymentSearchTarget(query) && <Link href={paymentSearchTarget(query)!} className="surface mt-4 block rounded-xl p-3 text-sm font-bold text-teal">{t('عرض البطاقات')} ↗</Link>}
      {!!shortcuts.length && <div className="mt-5 grid grid-cols-2 gap-2 md:grid-cols-4">
        {shortcuts.map(s => <Link key={s.href} href={s.href} className="surface flex min-w-0 items-center gap-2 rounded-2xl p-2 text-sm font-bold hover:border-teal">
          <span className="block size-12 shrink-0 overflow-hidden rounded-xl"><CatalogArt kind="airtime" title={s.title || t('رصيد الهاتف للدول')} /></span>
          <bdi>{s.title || t('رصيد الهاتف للدول')}</bdi>
        </Link>)}
      </div>}
      {pending && <p role="status" className="mt-4 text-sm text-muted">{t('جارٍ التحميل…')}</p>}
      {remote.failed && <div role="status" className="mt-4 text-sm text-muted">
        {t('تعذّر تحميل البطاقات. حاول مرة أخرى.')}
        <BulkLinks ids={bulkFor(sectionId)} className="mt-2" />
      </div>}
      {!fullSearch && !!rows.length && <section className="mt-6">
        <div className="mb-3 flex flex-wrap gap-2">
          {BULK_SECTIONS.filter(s => rows.some(row => row.section.id === s.id)).map(s =>
            <Link key={s.id} className="chip" href={s.path + '?q=' + encodeURIComponent(catalogQuery(query))}>{t(s.searchIn)} ↗</Link>)}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {rows.map(({product:p,section}) => (
            <Link key={p.id} href={productTarget(p)} className="surface group min-w-0 rounded-2xl p-2 shadow-card">
              <span className="relative block aspect-[4/3] overflow-hidden rounded-xl">
                <CatalogArt title={p.nameAr || p.nameEn} src={p.imageUrl} subtitle={p.nameEn} kind={section.id} fit={section.imageFit} />
              </span>
              <bdi className="mt-2 line-clamp-2 break-words text-sm font-bold">{p.nameAr || p.nameEn}</bdi>
              <span className="mt-1 block text-xs font-bold text-teal">{p.inStock === false ? t('غير متوفّر') : money(p.sellPrice,p.currency)}</span>
            </Link>
          ))}
        </div>
      </section>}

      {/* how many brands match, so a narrowed list is never mistaken for the whole shop */}
      <p className="mt-4 min-h-5 text-xs font-semibold text-muted" aria-live="polite">
        {!fullSearch && !loading && !error && (shown.length + rows.length) > 0 && (search.trim() || sectionId || offers)
          ? t('النتائج: {n}', { n: shown.length + rows.length })
          : null}
      </p>

      {/* الأقسام الكبيرة ليست في هذه الشبكة: مداخلها في «الكل» وفي القسم الأقرب إليها */}
      {!search.trim() && !offers && <BulkLinks ids={bulkFor(sectionId)} className="mt-2" />}

      <div className="mt-4">
        <BrandGrid brands={fullSearch ? top : shown} loading={loading} />
        {fullSearch && <ProductFeed search={query} eager hide={topFamilies} />}
      </div>

      {empty && (
        <div className="surface mt-2 rounded-2xl p-6 text-center shadow-card sm:p-10">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-teal/10 text-teal">
            <SearchIcon size={26} />
          </div>
          <p className="mt-4 font-extrabold">
            {offers && !search
              ? t('لا توجد عروض في هذا القسم الآن.')
              : search.trim()
                ? t('لا نتائج لـ «{search}»', { search: isolate(search.trim()) })
                : sectionId
                  ? t('لا توجد منتجات في هذا القسم الآن.')
                  : t('لا توجد منتجات متاحة بعد.')}
          </p>
          {search.trim() && (
            <p className="mt-1 text-sm text-muted">{t('تأكد من الكتابة أو جرّب اسمًا أقصر، بالعربية أو الإنجليزية.')}</p>
          )}
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {search.trim() && (
              <button type="button" onClick={() => setSearch('')} className="btn-quiet">
                {t('مسح البحث')}
              </button>
            )}
            {(sectionId || offers) && (
              <button
                type="button"
                onClick={() => {
                  setOffers(false);
                  router.replace(search.trim() ? `/products?q=${encodeURIComponent(search.trim())}` : '/products', { scroll: false });
                }}
                className="btn-quiet"
              >
                {t('كل الأقسام')}
              </button>
            )}
          </div>
          {search.trim() && (
            // ما لم يوجد هنا قد يكون بين مفاتيح الألعاب أو بطاقات الدول الأخرى، وهي خارج هذا الكتالوج
            <div className="mt-4 flex flex-col items-center">
              {BULK_SECTIONS.map((b) => (
                <Link
                  key={b.id}
                  href={`${b.path}?q=${encodeURIComponent(search.trim())}`}
                  className="inline-flex min-h-10 items-center font-bold text-teal hover:underline"
                >
                  {t(b.searchIn)}
                </Link>
              ))}
            </div>
          )}
          {search.trim() && (
            <SuggestButton text={search} className="mt-4 block w-full text-sm font-bold text-teal hover:underline">
              {t('لم تجد ما تبحث عنه؟ اقترح علينا')}
            </SuggestButton>
          )}
        </div>
      )}

      {/* a dead end still leads somewhere: the brands people buy most */}
      {empty && brands.length > 0 && (
        <section className="mt-8">
          <h2 className="text-lg font-extrabold">{t('الأكثر طلبًا')}</h2>
          <div className="mt-4 grid grid-cols-4 gap-x-2.5 gap-y-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8">
            {topBrands(brands)
              .slice(0, 8)
              .map((b) => (
                <BrandTile key={b.key} brand={b} size="sm" />
              ))}
          </div>
        </section>
      )}
    </div>
  );
}

export default function ProductsPage() {
  const t = useT();
  return (
    <Suspense
      fallback={
        // the page's own shape, so nothing jumps when it arrives
        <div className="mx-auto max-w-page px-4 py-8" aria-label={t('جارٍ التحميل…')}>
          <div className="skel h-8 w-40" />
          <div className="skel mt-5 h-12 rounded-2xl" />
          <div className="skel mt-4 h-10 w-3/4 rounded-full" />
          <div className="mt-8">
            <BrandGrid brands={[]} loading />
          </div>
        </div>
      }
    >
      <ProductsInner />
    </Suspense>
  );
}
