'use client';

import CatalogArt from './CatalogArt';
import { VisualSearch } from './VisualSearch';
import { smartCatalogQuery, searchRank, searchCompletions, phoneShortcuts, productTarget, phoneIntent } from '@/lib/discovery';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { catalog } from '@/lib/api';
import type { Brand } from '@/lib/brands';
import { collapseFamilies } from '@/lib/families';
import { BULK_SECTIONS, type BulkSection } from '@/lib/bulk';
import { useCurrency } from '@/lib/currency';
import { money } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { report } from '@/lib/events';
import { sectionOf } from '@/lib/sections';
import type { Product } from '@/lib/types';
import { filterBrands } from './BrandGrid';
import { CloseIcon, SearchIcon } from './icons';

const MAX = 6;
/** A search that matches no brand for this long (typing has stopped) is reported to the owner. */
const MISS_AFTER_MS = 1500;
/** من كل قسم كبير (مفاتيح الألعاب، بطاقات الدول الأخرى) تُقترح هذه النتائج من الخادم. */
const BULK_MAX = 8;
/** البحث في الخادم بعد توقّف الكتابة. */
const BULK_DEBOUNCE_MS = 350;

type Item = { kind: 'network'; title: string; href: string } | { kind: 'brand'; brand: Brand } | { kind: 'bulk'; product: Product; section: BulkSection };
export type BulkHits = { query: string; currency: string; failed: boolean; items: Array<{ product: Product; section: BulkSection }> };

/**
 * المنتجات الكبيرة (آلاف المفاتيح والبطاقات) ليست في الكتالوج المحمَّل في الذاكرة: يُبحث عنها في
 * الخادم وتُقترح تحت العلامات، حتى لا يقول البحث «لا يوجد» لما هو موجود في /keys أو /cards.
 */
export function useBulkHits(value: string): BulkHits {
  const query = value.trim().replace(/\s+/g, ' ').slice(0, 100);
  const currency = useCurrency();
  const [hits, setHits] = useState<BulkHits>({ query: '', currency, failed: false, items: [] });
  useEffect(() => {
    if (query.length < 2) return;
    let alive = true;
    const timer = setTimeout(() => {
      let failed = false;
      void Promise.all(
        BULK_SECTIONS.filter(section => !phoneIntent(query) || section.id === 'airtime').map((section) =>
          catalog
            .products({ category: section.category, search: smartCatalogQuery(query), currency, page: 1, limit: BULK_MAX,
              match: /^\p{L}{3,}$/u.test(query) && !phoneIntent(query) ? 'prefix' : undefined })
            .then(r => r.data.length || !/^\p{L}{3,}$/u.test(query) || phoneIntent(query) ? r : catalog.products({ category: section.category, search: smartCatalogQuery(query), currency, page: 1, limit: BULK_MAX }))
            .then((r) => r.data.map((product) => ({ product, section })))
            .catch(() => { failed = true; return []; }),
        ),
      ).then((groups) => alive && setHits({ query, currency, failed, items: groups.flat().sort((a, b) => searchRank(b.product.nameEn, query) - searchRank(a.product.nameEn, query)) }));
    }, BULK_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, currency]);
  return hits.query === query && currency === hits.currency ? hits : { query: '', currency, failed: false, items: [] };
}

/**
 * A search box that suggests brands while typing (a combobox: arrows move,
 * Enter opens the highlighted brand, Escape closes; a tap opens it too).
 * Enter with nothing highlighted is the box's own search (`onSubmit`).
 * Focused but empty, it offers `popular` brands; with text that matches
 * nothing it says so (`missNote`, for boxes without a results grid under
 * them). A clear button empties it. The look of the box is the caller's
 * (`className`, `button`).
 */
export default function SearchSuggest({
  brands,
  results,
  value,
  onChange,
  onSubmit,
  placeholder,
  className = '',
  button,
  popular = [],
  missNote = false,
}: {
  brands: Brand[];
  results?: BulkHits;
  value: string;
  onChange: (v: string) => void;
  onSubmit?: (v: string) => void;
  placeholder: string;
  className?: string;
  button?: React.ReactNode;
  popular?: Brand[];
  missNote?: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);

  const typing = value.trim().length > 0;
  const typed = value.trim().replace(/\s+/g, ' ').slice(0, 100);
  const brandList = useMemo(
    () => (typing ? collapseFamilies(filterBrands(brands, null, value)).slice(0, MAX) : popular.slice(0, MAX)),
    [brands, value, typing, popular],
  );
  const fallback = useBulkHits(!results && typing ? typed : '');
  const bulk = results ?? fallback;
  // نتائج الخادم لما كُتب الآن فقط (لا تبقى نتائج بحث سابق)
  const bulkFresh = typing && bulk.query === typed;
  const list: Item[] = useMemo(
    () => [
      ...searchCompletions(typed).map((s): Item => ({ kind: 'network', ...s })),
      ...phoneShortcuts(typed).map((s): Item => ({ kind: 'network', ...s })),
      ...brandList.map((brand): Item => ({ kind: 'brand', brand })),
      ...(bulkFresh ? bulk.items : []).filter(({ section }, i, rows) => rows.slice(0, i).filter(r => r.section.id === section.id).length < 3).map(({ product, section }): Item => ({ kind: 'bulk', product, section })),
    ],
    [brandList, bulkFresh, bulk.items, typed],
  );
  const shown = open && list.length > 0;

  // nothing in the whole catalog for what the visitor typed: tell the owner (once the catalog and the server search are in)
  const miss = brands.length > 0 && typed.length >= 2 && typing && list.length === 0 && !bulk.failed && bulk.query === typed;
  useEffect(() => {
    if (!miss || /@|[0-9٠-٩]{6,}|(?:[A-Z0-9]{3,}-){2,}/.test(typed)) return;
    const timer = setTimeout(() => report('search_miss', typed), MISS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [miss, typed]);

  function go(item: Item) {
    setOpen(false);
    router.push(item.kind === 'network' ? item.href : item.kind === 'brand' ? '/brands/' + encodeURIComponent(item.brand.key) : productTarget(item.product));
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' && list.length) {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (a + 1) % list.length);
    } else if (e.key === 'ArrowUp' && list.length) {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (a <= 0 ? list.length - 1 : a - 1));
    } else if (e.key === 'Escape') {
      setOpen(false);
      setActive(-1);
    } else if (e.key === 'Enter' && shown && active >= 0 && list[active]) {
      e.preventDefault();
      go(list[active]);
    }
  }

  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        setOpen(false);
        onSubmit?.(smartCatalogQuery(value.trim()));
        input.current?.blur();
      }}
      className={`patron-search relative ${className}`}
    >
      <SearchIcon size={18} className="flex-none text-muted" />
      <input
        ref={input}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={t('بحث')}
        role="combobox"
        aria-expanded={shown}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={shown && active >= 0 && list[active] ? `${id}-${active}` : undefined}
        enterKeyHint="search"
        autoComplete="off"
        maxLength={100}
        className="min-h-11 min-w-0 flex-1 self-stretch bg-transparent text-[15px] outline-none"
      />
      {value && (
        <button
          type="button"
          // keep the keyboard open: clear without taking the focus from the box
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onChange('');
            setActive(-1);
            input.current?.focus();
          }}
          aria-label={t('مسح البحث')}
          className="-my-1 grid h-10 w-10 flex-none place-items-center rounded-full text-muted transition hover:bg-[rgb(var(--surface-2))] hover:text-[rgb(var(--text))]"
        >
          <CloseIcon size={18} />
        </button>
      )}
      <VisualSearch onSearch={term => {
        setOpen(false);
        setActive(-1);
        onChange(term);
        onSubmit?.(term);
      }} />
      {button}
      {shown && (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label={typing ? t('اقتراحات') : t('الأكثر طلبًا')}
          className="surface absolute inset-x-0 top-full z-30 mt-2 max-h-[min(70vh,26rem)] overflow-y-auto rounded-2xl p-1.5 shadow-float"
        >
          {!typing && (
            <li role="presentation" className="px-2 pb-1 pt-1.5 text-xs font-bold text-muted">
              {t('الأكثر طلبًا')}
            </li>
          )}
          {list.map((item, i) => {
            const firstBulk = item.kind === 'bulk' && (i === 0 || list[i - 1].kind === 'brand');
            const row = `flex min-h-[52px] cursor-pointer items-center gap-3 rounded-xl px-2 py-1.5 ${
              i === active ? 'bg-[rgb(var(--surface-2))]' : ''
            }`;
            if (item.kind === 'network') {
              const title = item.title || t('رصيد الهاتف للدول');
              return (
                <li key={item.href} id={`${id}-${i}`} role="option" aria-selected={i === active}
                    onMouseDown={e => e.preventDefault()} onClick={() => go(item)} onMouseEnter={() => setActive(i)} className={row}>
                  <span className="block size-10 shrink-0 overflow-hidden rounded-xl"><CatalogArt title={title} kind={item.href.startsWith('/airtime') ? 'airtime' : item.href.startsWith('/payment-cards') ? 'cards' : 'games'} /></span>
                  <bdi className="min-w-0 flex-1 text-sm font-bold">{title}</bdi>
                  <span aria-hidden className="text-teal">↗</span>
                </li>
              );
            }
            if (item.kind === 'bulk') {
              const p = item.product;
              const out = p.inStock === false;
              return [
                firstBulk && (
                  <li key="bulk-head" role="presentation" className="px-2 pb-1 pt-2 text-xs font-bold text-muted">
                    {t('المنتجات')}
                  </li>
                ),
                <li
                  key={p.id}
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => go(item)}
                  onMouseEnter={() => setActive(i)}
                  className={row}
                >
                  <span className="h-10 w-10 flex-none overflow-hidden rounded-xl bg-[rgb(var(--surface-2))]">
                    <CatalogArt title={p.nameAr || p.nameEn} subtitle={p.nameEn} src={p.imageUrl}
                      kind={item.section.id} fit={item.section.imageFit} className={out ? 'opacity-45 grayscale' : ''} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold">
                      <bdi>{p.nameAr || p.nameEn}</bdi>
                    </span>
                    <span className="block truncate text-xs text-muted">{t(item.section.title)}</span>
                  </span>
                  {out ? (
                    <span className="flex-none text-end text-xs font-bold text-muted">{t('غير متوفّر')}</span>
                  ) : (
                    <span className="tnum flex-none text-end text-[13px] font-bold text-teal">{money(p.sellPrice, p.currency)}</span>
                  )}
                </li>,
              ];
            }
            const b = item.brand;
            // what can be ordered; a brand with nothing orderable is greyed but still opens
            const from = b.products.find((p) => p.inStock !== false);
            const allOut = !from;
            return (
              <li
                key={b.key}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                // keep the focus in the box so the tap lands before the list closes
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => go(item)}
                onMouseEnter={() => setActive(i)}
                className={row}
              >
                <span className="h-10 w-10 flex-none overflow-hidden rounded-xl bg-[rgb(var(--surface-2))]">
                  <CatalogArt title={b.title} src={b.image} brandKey={b.key} kind={b.categorySlug} className={allOut ? 'opacity-45 grayscale' : ''} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">{b.title}</span>
                  <span className="block truncate text-xs text-muted">{t(sectionOf(b).label)}</span>
                </span>
                {from && (
                  <span className="flex-none text-end text-xs text-muted">
                    {t('من')}{' '}
                    <span className="tnum block text-[13px] font-bold text-teal">{money(from.sellPrice, from.currency)}</span>
                  </span>
                )}
                {allOut && b.products.length > 0 && (
                  <span className="flex-none text-end text-xs font-bold text-muted">{t('غير متوفّر')}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {missNote && open && miss && (
        <div
          role="status"
          className="surface absolute inset-x-0 top-full z-30 mt-2 rounded-2xl px-4 py-3 text-sm text-muted shadow-float"
        >
          {t('لا يوجد ما يطابق «{search}». جرّب اسمًا آخر أو اختر قسمًا.', { search: `⁨${typed}⁩` /* typed text keeps its own direction */ })}
        </div>
      )}
    </form>
  );
}
