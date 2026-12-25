'use client';

import { useEffect, useState } from 'react';
import { ApiError, catalog } from './api';
import { gameArtwork } from './brand-artwork';
import { BULK_CATEGORIES, bulkOf } from './bulk';
import { LoadMemo, loadAllPages, type Loaded, type LoadOptions } from './catalog-load';
import aliases from './brand-aliases.json';
import { tNow } from './i18n';
import type { Product } from './types';

/**
 * The catalog stores one product per denomination (PUBG 60 UC, PUBG 325 UC…).
 * Shoppers think in brands, so the shop groups them: a product with a game
 * belongs to that game; any other product groups with the SKUs that share its
 * stem (GC-APPLE-US-25 and GC-APPLE-US-50 are both "gc-apple-us").
 */
export type Brand = {
  key: string;
  title: string;
  image: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categorySlug: string | null;
  /** Denominations, cheapest first. */
  products: Product[];
  featured: boolean;
  /** Largest discount among its denominations (0 when none). */
  maxDiscount: number;
  /** مفاتيح أخرى دُمجت فيها (لعبة المورّد «g-bf-…» المكررة للعبة المتجر): الروابط والمفضّلة القديمة تجدها بها. */
  aliases?: string[];
};

const ALIASES: Record<string, string> = aliases;

export function brandKey(p: Pick<Product, 'sku' | 'game'>): string {
  if (p.game?.slug) return `g-${p.game.slug}`;
  const parts = p.sku.toLowerCase().split('-');
  const key = parts.length > 1 ? parts.slice(0, -1).join('-') : parts[0];
  return ALIASES[key] ?? key; // e.g. the Microsoft 365 Personal and Family plans are one brand
}

const words = (s: string) => s.trim().split(/\s+/);

/** Words every name starts with / ends with (the brand part, not the amount). */
function commonEdges(names: string[]): { head: string[]; tail: string[] } {
  if (names.length < 2) return { head: [], tail: [] };
  const lists = names.map(words);
  const shortest = Math.min(...lists.map((l) => l.length));
  let h = 0;
  while (h < shortest - 1 && lists.every((l) => l[h] === lists[0][h])) h++;
  let t = 0;
  while (
    t < shortest - 1 - h &&
    lists.every((l) => l[l.length - 1 - t] === lists[0][lists[0].length - 1 - t])
  )
    t++;
  // a one-word tail is the unit ("660 شدة", "200 أوقية") and stays; a longer one is a shared note
  return { head: lists[0].slice(0, h), tail: t > 1 ? lists[0].slice(-t) : [] };
}

/** "PUBG Mobile 660 UC" in a PUBG brand → "660 UC". */
export function denominationLabel(p: Product, brand: Brand): string {
  const name = p.nameAr || p.nameEn;
  if (brand.products.length < 2) return name;
  // the brand name in front is the common case ("ببجي موبايل 660 شدة")
  if (name.startsWith(brand.title + ' ')) return name.slice(brand.title.length + 1);
  const { head, tail } = commonEdges(brand.products.map((x) => x.nameAr || x.nameEn));
  const w = words(name);
  const middle = w.slice(head.length, w.length - tail.length).join(' ');
  return middle || name;
}

// Pack art lives at <storefront>/art/<sku>.svg; its brand-level card sits at /art/brand/<key>.svg.
const PACK_ART = /\/art\/[a-z0-9-]+\.svg$/;

/** لعبة المورّد («g-bf-bigo-live» أو «g-sup-…») تكرر لعبة المتجر بالاسم نفسه («g-bigo-live»). */
const SUPPLIER_COPY = /^g-(?:bf|sup)-(.+)$/;

/** المفتاح الذي تُعرض به المجموعة: لعبة المورّد المكررة تُضم إلى لعبة المتجر إن وُجدت في القائمة نفسها. */
function mergedKey(key: string, keys: Set<string>): string {
  const own = key.match(SUPPLIER_COPY)?.[1];
  return own && keys.has(`g-${own}`) ? `g-${own}` : key;
}

/** العلامة بمفتاحها، أو بمفتاح قديم دُمج فيها. */
export function findBrand(brands: Brand[], key: string | undefined): Brand | undefined {
  if (!key) return undefined;
  return brands.find((b) => b.key === key) ?? brands.find((b) => b.aliases?.includes(key));
}

/** known: مفاتيح الكتالوج كله، لمن يجمّع جزءًا منه (صفحة من «كل المنتجات») فيدمج كما يدمج الكتالوج. */
export function groupBrands(products: Product[], known?: Iterable<string>): Brand[] {
  const raw = products.map((p) => brandKey(p));
  const keys = new Set([...raw, ...(known ?? [])]);
  const map = new Map<string, Product[]>();
  const merged = new Map<string, Set<string>>();
  products.forEach((p, i) => {
    const k = mergedKey(raw[i], keys);
    map.set(k, [...(map.get(k) ?? []), p]);
    if (k !== raw[i]) merged.set(k, (merged.get(k) ?? new Set()).add(raw[i]));
  });
  const brands: Brand[] = [];
  for (const [key, list] of map) {
    list.sort((a, b) => parseFloat(a.sellPrice) - parseFloat(b.sellPrice));
    // الاسم والقسم من لعبة المتجر، لا من نسخة المورّد المدموجة فيها
    const first = list.find((x) => brandKey(x) === key) ?? list[0];
    const names = list.map((x) => x.nameAr || x.nameEn);
    const { head } = commonEdges(names);
    const title = first.game?.nameAr || (head.length ? head.join(' ') : names[0]);
    const withImage = list.find((x) => x.imageUrl);
    // منتجات الأقسام الكبيرة (مفاتيح الألعاب، بطاقات الدول الأخرى) لا بطاقة علامة لها في /art/brand: تبقى صورتها كما هي
    const image = withImage?.imageUrl
      ? // ألعاب المورّد «g-bf-…» لا بطاقة لها في /art/brand (كانت ترجع 404): تبقى صورة اللعبة الأصلية
        PACK_ART.test(withImage.imageUrl) && !bulkOf(first.category?.slug) && !key.startsWith('g-bf-')
        ? withImage.imageUrl.replace(PACK_ART, `/art/brand/${key}.svg`)
        : withImage.imageUrl
      : gameArtwork(first.game?.nameEn) ?? gameArtwork(first.nameEn);
    brands.push({
      key,
      title,
      image,
      categoryId: first.category?.id ?? first.categoryId ?? null,
      categoryName: first.category?.nameAr ?? null,
      categorySlug: first.category?.slug ?? null,
      products: list,
      featured: list.some((x) => x.isFeatured),
      maxDiscount: Math.max(0, ...list.map((x) => x.discountPercent ?? 0)),
      ...(merged.has(key) && { aliases: [...merged.get(key)!] }),
    });
  }
  return brands;
}

// The whole active catalog, once per currency per visit.
// الأقسام الكبيرة (مفاتيح الألعاب، بطاقات الدول الأخرى) مستبعدة منه، فلا تُحمَّل آلافها في الذاكرة.
const cache = new LoadMemo<Product>();

/** صفحة عرض المتجر (view=store): الكتالوج اليوم نحو 6 صفحات بدل 58. */
const STORE_LIMIT = 1000;
/** صفحة الخادم الأقدم الذي لا يعرف view=store (حدّه 100). */
const LEGACY_LIMIT = 100;
/** طلبات الكتالوج المتزامنة بعد الصفحة الأولى. */
const CONCURRENCY = 3;

const LOAD_OPTIONS: LoadOptions = {
  concurrency: CONCURRENCY,
  retryDelaysMs: [600, 1800],
  // انقطاع (0)، أو ضغط على الخادم (408، 429، 5xx): تُعاد الصفحة. 400 وأخواته جواب دائم
  isRetryable: (err) => !(err instanceof ApiError) || err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500,
  retryAfterMs: (err) => (err instanceof ApiError ? err.retryAfterMs : undefined),
};

type Mode = 'store' | 'full' | 'legacy';

function loadPages(currency: string, mode: Mode): Promise<Loaded<Product>> {
  const query = {
    currency,
    view: mode === 'store' ? ('store' as const) : undefined,
    limit: mode === 'store' ? STORE_LIMIT : LEGACY_LIMIT,
    excludeCategory: mode === 'legacy' ? undefined : BULK_CATEGORIES.join(','),
  };
  return loadAllPages((page) => catalog.products({ ...query, page }), LOAD_OPTIONS);
}

async function loadAll(currency: string): Promise<Loaded<Product>> {
  // خادم أقدم لا يعرف view=store يرفض الطلب (400): نطلب العرض الكامل كالسابق. وأقدم منه لا يعرف
  // excludeCategory (400 أيضًا): نطلب كل شيء ونستبعد الأقسام الكبيرة هنا
  const fallback = (next: () => Promise<Loaded<Product>>) => (err: unknown) => {
    if (err instanceof ApiError && err.status === 400) return next();
    throw err;
  };
  const loaded = await loadPages(currency, 'store').catch(
    fallback(() => loadPages(currency, 'full').catch(fallback(() => loadPages(currency, 'legacy')))),
  );
  return { ...loaded, items: loaded.items.filter((p) => !bulkOf(p.category?.slug)) };
}

export function useCatalog(currency: string) {
  const [state, setState] = useState<{ products: Product[] | null; error: string | null }>({
    products: null,
    error: null,
  });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setState((s) => ({ products: s.products?.[0]?.currency === currency ? s.products : null, error: null }));
    // التحميل الفاشل أو الناقص صفحةً يُعاد بعد 30 ثانية (أو بزر «إعادة المحاولة»)، لا مع كل صفحة تُفتح
    const p = cache.get(currency, () => loadAll(currency));
    p.then((r) => alive && setState({ products: r.items, error: null })).catch(
      () => alive && setState({ products: null, error: tNow('تعذّر تحميل المنتجات. حاول مرة أخرى.') }),
    );
    return () => {
      alive = false;
    };
  }, [currency, tick]);

  return {
    ...state,
    loading: !state.products && !state.error,
    reload: () => {
      cache.forgetFailed(currency);
      setTick((t) => t + 1);
    },
  };
}
