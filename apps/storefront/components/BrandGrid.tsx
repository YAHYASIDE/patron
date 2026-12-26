'use client';

import { useEffect, useRef, useState } from 'react';
import { smartCatalogQuery, searchText, searchRank } from '@/lib/discovery';

import type { Brand } from '@/lib/brands';
import { useT } from '@/lib/i18n';
import { SECTIONS, sectionOf } from '@/lib/sections';
import BrandTile, { BrandTileSkeleton } from './BrandTile';

/**
 * Text as a search compares it: lower case, Arabic letter variants folded
 * (أ إ آ → ا, ة → ه, ى → ي), short vowels and the stretch mark dropped,
 * Arabic digits as Western ones, spaces collapsed.
 */
export const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Brands in a section that match every word typed, in any order, in the
 * brand's name or any of its products' names (both languages) or SKUs:
 * "ببجي 60", "60 pubg" and "شدة ببجى" all find PUBG 60 UC.
 */
export function filterBrands(brands: Brand[], sectionId: string | null, search: string): Brand[] {
  const words = searchText(smartCatalogQuery(search.slice(0, 100))).split(' ').filter(Boolean);
  const matches = brands.filter((b) => {
    if (sectionId && sectionOf(b).id !== sectionId) return false;
    if (!words.length) return true;
    const text = searchText([b.title, b.categoryName, b.categorySlug === 'mobile-topup' ? 'رصيد هاتف الهاتف شحن موبايل airtime' : '', ...b.products.flatMap(p => [p.nameAr, p.nameEn, p.sourceNameAr, p.sku])].join(' '));
    return words.every((w) => text.includes(w));
  });
  return words.length ? matches.sort((a, b) => searchRank(b.title, search) - searchRank(a.title, search)) : matches;
}

/** Section tabs: horizontally scrollable on phones, only sections that have brands. */
export function SectionTabs({
  brands,
  value,
  onChange,
  lead,
}: {
  brands: Brand[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** ما يسبق التبويبات في الصف نفسه (زر الأقسام ومدخل بطاقات الدول الأخرى). */
  lead?: React.ReactNode;
}) {
  const t = useT();
  const present = new Set(brands.map((b) => sectionOf(b).id));
  const tabs = [{ id: null as string | null, label: t('الكل') }].concat(
    SECTIONS.filter((s) => present.has(s.id)).map((s) => ({ id: s.id, label: t(s.label) })),
  );

  return (
    <div className="no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto px-4">
      {lead}
      <div role="tablist" aria-label={t('الأقسام')} className="flex w-max gap-2">
        {tabs.map((tab) => (
          <button
            key={tab.id ?? 'all'}
            role="tab"
            aria-selected={value === tab.id}
            onClick={() => onChange(tab.id)}
            className="chip"
          >
            {tab.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** دفعة البطاقات المرسومة: القائمة الكاملة (مئات العلامات) كانت تُرسم مرة واحدة فتجمّد الهاتف ثانية. */
const STEP = 48;

export default function BrandGrid({ brands, loading }: { brands: Brand[]; loading?: boolean }) {
  const [count, setCount] = useState(STEP);
  const more = useRef<HTMLDivElement>(null);
  // قائمة جديدة (قسم أو بحث أو ترتيب آخر): تبدأ من الدفعة الأولى
  useEffect(() => setCount(STEP), [brands]);
  // الدفعة التالية قبل أن يصل الزبون إلى آخر الشبكة بقليل
  useEffect(() => {
    const el = more.current;
    if (!el || count >= brands.length) return;
    const io = new IntersectionObserver((e) => e[0]?.isIntersecting && setCount((c) => c + STEP), { rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [count, brands.length]);
  return (
    <>
      <div className="grid grid-cols-4 gap-x-2.5 gap-y-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8">
        {loading
          ? Array.from({ length: 12 }).map((_, i) => <BrandTileSkeleton key={i} />)
          : brands.slice(0, count).map((b) => <BrandTile key={b.key} brand={b} size="sm" />)}
      </div>
      {!loading && count < brands.length && <div ref={more} aria-hidden className="h-px" />}
    </>
  );
}
