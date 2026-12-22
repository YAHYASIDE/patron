'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import CatalogArt from './CatalogArt';
import { catalog } from '@/lib/api';
import { useCurrency } from '@/lib/currency';
import { useLang, useT } from '@/lib/i18n';
import { money } from '@/lib/format';
import { productTarget, smartCatalogQuery, searchRank } from '@/lib/discovery';
import { bulkOf } from '@/lib/bulk';
import { groupBrands, useCatalog, type Brand } from '@/lib/brands';
import type { Product } from '@/lib/types';

const PAGE_SIZE = 32;

const suffix = /\s*\((?:[A-Z]{2}|MY\/SG|TW\/HK\/MO|Americas|Asia|Auto|Brazil|CIS|China|Europe|Exclusive|Global|Indonesia|LATAM|Malaysia|MENA|NAEU|Philippines|Reserve|SEA|Singapore|Special|Thailand|Turkey|United States|international)\)\s*$/i;
function familyName(value: string) {
  return value.trim().replace(suffix, '').trim() || value;
}

function familyId(b: Brand) {
  const name = b.products[0]?.game?.nameEn;
  return b.categorySlug === 'games' && name
    ? 'game:' + familyName(name).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')
    : 'brand:' + b.key;
}

type Tile = {
  id: string;
  title: string;
  variants: Brand[];
  products: Product[];
  image: string | null;
  artKey: string;
  href: string;
};

function families(list: Brand[]) {
  const map = new Map<string, Brand[]>();
  for (const b of list) {
    const id = familyId(b);
    const group = map.get(id);
    if (group) group.push(b);
    else map.set(id, [b]);
  }
  return map;
}

function feedTiles(rows: Product[], complete: Map<string, Brand[]>, lang: string) {
  const result: Tile[] = [];
  const visible = families(groupBrands(rows.filter(p => !bulkOf(p.category?.slug))));
  for (const [id, partial] of visible) {
    // A region may be in a later cursor page. Use the shop's cached catalog
    // without discarding fresh products already returned by the feed.
    const known = complete.get(id);
    const variants = known ? groupBrands([...new Map([...known, ...partial].flatMap(b => b.products).map(p => [p.id, p])).values()]) : partial;
    const products = variants.flatMap(b => b.products).sort((a, b) => Number(a.sellPrice) - Number(b.sellPrice));
    const main = variants.find(b => b.image && !suffix.test(b.title)) ?? variants.find(b => b.image) ?? variants[0];
    const first = products.find(p => p.inStock !== false) ?? products[0];
    result.push({ id, variants, products, title: variants.length > 1 ? main.title.replace(/\s*\([^()]*\)?\s*$/, '').trim() || familyName(main.products[0].game?.nameEn || main.title) : main.title,
      image: main.image, artKey: main.key, href: productTarget(first) });
  }

  const bulkTiles = new Map<string, Tile>();
  for (const p of rows) {
    const section = bulkOf(p.category?.slug);
    if (!section) continue;
    const meta = p.metadata?.cardBrand as { key?: string; ar?: string; en?: string } | undefined;
    const key = meta?.key;
    const grouped = section.grouped && section.id !== 'airtime' && key && /^[a-z0-9-]{1,80}$/.test(key);
    const id = section.id + ':' + (grouped ? key : p.id);
    const existing = bulkTiles.get(id);
    if (existing) {
      existing.products.push(p);
      if (!existing.image && p.imageUrl) existing.image = p.imageUrl;
      continue;
    }
    const title = grouped && (lang === 'ar' ? meta?.ar || meta?.en : meta?.en || meta?.ar);
    const tile = { id, title: title || p.nameAr || p.nameEn, variants: [], products: [p],
      image: p.imageUrl ?? null, artKey: key || '',
      href: grouped ? section.path + '?brand=' + encodeURIComponent(key || '') : productTarget(p) };
    bulkTiles.set(id, tile);
    result.push(tile);
  }
  for (const tile of bulkTiles.values()) tile.products.sort((a, b) => Number(a.sellPrice) - Number(b.sellPrice));
  return result;
}

function GameOptions({ tile, dismiss }: { tile: Tile; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const t = useT();
  const lang = useLang();
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    const old = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { el.close(); document.body.style.overflow = old; };
  }, []);
  const groups = new Map<string, Product[]>();
  for (const variant of tile.variants) {
    const name = variant.products[0].game?.nameEn || variant.title;
    const label = name.match(suffix)?.[0].trim().slice(1, -1) || variant.title;
    groups.set(label, [...(groups.get(label) ?? []), ...variant.products]);
  }
  return (
    <dialog ref={dialog} aria-labelledby="feed-game-title" onCancel={dismiss}
      onClick={e => { if (e.target === e.currentTarget) dismiss(); }}
      className="surface m-auto max-h-[80dvh] w-[92vw] max-w-md overflow-y-auto overscroll-contain rounded-2xl p-0 text-inherit shadow-xl backdrop:bg-black/60">
      <div className="p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 id="feed-game-title" className="text-lg font-extrabold"><bdi>{tile.title}</bdi></h3>
          <button type="button" className="surface-2 size-10 shrink-0 rounded-full text-xl" onClick={dismiss}
            aria-label={lang === 'ar' ? 'إغلاق' : lang === 'fr' ? 'Fermer' : 'Close'}>×</button>
        </div>
        <p className="mb-3 text-sm text-muted">{lang === 'ar' ? 'اختر المنطقة أو النسخة ثم الباقة' : lang === 'fr' ? 'Choisissez la région ou la version puis une offre' : 'Choose a region or edition, then a pack'}</p>
        {[...groups].map(([label, items]) => {
          const sorted = items.sort((a, b) => Number(a.sellPrice) - Number(b.sellPrice));
          const first = sorted.find(p => p.inStock !== false);
          return (
            <details key={label} open={groups.size === 1} className="surface-2 mb-2 rounded-xl">
              <summary className="cursor-pointer px-3 py-3 text-sm font-bold">
                <bdi>{label}</bdi> · {items.length}
                <span className="ms-2 text-xs text-teal">{first ? <>{t('من')} {money(first.sellPrice, first.currency)}</> : t('غير متوفّر')}</span>
              </summary>
              {sorted.map(p => (
                <Link key={p.id} prefetch={false} href={productTarget(p)} onClick={dismiss}
                  className="flex min-h-12 items-center justify-between gap-3 border-t border-[rgb(var(--line))] px-3 py-2 text-sm hover:text-teal">
                  <bdi>{p.nameAr || p.nameEn}</bdi>
                  <span className="shrink-0 font-bold text-teal">{p.inStock === false ? t('غير متوفّر') : money(p.sellPrice, p.currency)}</span>
                </Link>
              ))}
            </details>
          );
        })}
      </div>
    </dialog>
  );
}


/** دفعات محدودة من كل الكتالوج، مع معرّف آخر منتج بدل جدول كامل في ذاكرة الهاتف. */
export default function ProductFeed({ search = '', eager = false }: { search?: string; eager?: boolean }) {
  const currency = useCurrency();
  const t = useT();
  const [settled, setSettled] = useState(search);
  useEffect(() => { const timer = setTimeout(() => setSettled(search), 350); return () => clearTimeout(timer); }, [search]);
  if (search !== settled) return <p role="status" className="py-4 text-center text-sm text-muted">{t('جارٍ التحميل…')}</p>;
  return <Feed key={currency + ':' + settled} currency={currency} search={settled} eager={eager} />;
}

function Feed({ currency, search, eager }: { currency: string; search: string; eager: boolean }) {
  const t = useT();
  const anchor = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<Product[]>([]);
  const [started, setStarted] = useState(eager);
  const [cursor, setCursor] = useState<string | undefined>();
  const [request, setRequest] = useState(0);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [done, setDone] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const next = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!started) return;
    let alive = true;
    catalog.products({ currency, search: search ? smartCatalogQuery(search) : undefined, limit: PAGE_SIZE, after: cursor })
      .then(page => {
        if (!alive) return;
        setRows(previous => [...new Map([...previous, ...page.data].map(product => [product.id, product])).values()]);
        setTotal(page.meta.total);
        const last = page.data.at(-1)?.id;
        next.current = last;
        setDone(page.data.length < PAGE_SIZE || !last || last === cursor);
      })
      .catch(() => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [started, currency, search, cursor, request]);

  function more() {
    if (!started) { setStarted(true); return; }
    if (busy || done) return;
    setBusy(true);
    if (failed) { setFailed(false); setRequest(n => n + 1); }
    else if (next.current) setCursor(next.current);
  }

  useEffect(() => {
    const el = anchor.current;
    if (!el || typeof IntersectionObserver === 'undefined' || done || failed || (started && busy)) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        if (!started) setStarted(true);
        else if (next.current) { setBusy(true); setCursor(next.current); }
      }
    }, { rootMargin: '260px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [started, busy, done, failed, cursor]);

  const lang = useLang();
  const { products } = useCatalog(currency);
  const [selected, select] = useState<string | null>(null);
  const complete = useMemo(() => families(groupBrands(products?.filter(p => p.currency === currency) ?? [])), [currency, products]);
  const brands = useMemo(() => feedTiles(rows, complete, lang), [rows, complete, lang]);
  const active = brands.find(b => b.id === selected);
  const rank = (b: (typeof brands)[number]) => Math.max(...b.products.map(p => searchRank(p.nameEn, search)));
  const tiles = search ? [...brands].sort((a, b) => rank(b) - rank(a)) : brands;
  return (
    <section className="mx-auto max-w-page px-3 pt-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-extrabold">{t('كل المنتجات')}</h2>
        {total !== null && done && <span className="text-xs text-muted" aria-live="polite">{t('النتائج: {n}', { n: tiles.length })}</span>}
      </div>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
        {tiles.map(b => {
          const p = b.products.find(x => x.inStock !== false) ?? b.products[0];
          const allOut = b.products.every(x => x.inStock === false);
          const multiple = b.variants.length > 1;
          const style = "surface flex min-w-0 flex-col rounded-xl p-1.5 text-start shadow-card hover:border-teal";
          const content = (
            <>
              <span className="block w-full aspect-[8/5] overflow-hidden rounded-lg">
                <CatalogArt brandKey={bulkOf(p.category?.slug) ? b.artKey : undefined} title={b.title} subtitle={p.game?.nameEn || p.nameEn} src={b.image} kind={bulkOf(p.category?.slug)?.id ?? p.category?.slug} fit={bulkOf(p.category?.slug)?.imageFit ?? 'cover'} />
              </span>
              <bdi className="mt-1.5 line-clamp-2 break-words text-xs font-bold">{b.title}</bdi>
              <span className="mt-auto flex w-full flex-wrap items-center justify-between gap-1 pt-1 text-xs font-bold text-teal">
                <span>{allOut ? t('غير متوفّر') : b.products.length > 1 ? <>{t('من')} {money(p.sellPrice, p.currency)}</> : money(p.sellPrice, p.currency)}</span>
                {multiple && <span className="text-[11px] text-muted">{lang === 'ar' ? 'الخيارات' : 'Options'} ▾</span>}
              </span>
            </>
          );
          return multiple ? (
            <button key={b.id} type="button" aria-haspopup="dialog" onClick={() => select(b.id)} className={style}>{content}</button>
          ) : <Link key={b.id} href={b.href} className={style}>{content}</Link>;
        })}
        {started && busy && !rows.length && Array.from({ length: 8 }, (_, i) => <div key={i} className="skel h-32 rounded-xl" />)}
      </div>
      {active && <GameOptions tile={active} dismiss={() => select(null)} />}
      <div ref={anchor} className="mt-3 flex min-h-12 justify-center" aria-live="polite">
        {failed ? <button type="button" onClick={more} className="surface rounded-xl px-4 py-2 text-sm font-bold text-teal">{t('إعادة المحاولة')}</button>
          : done ? (!rows.length && <p className="py-3 text-sm text-muted">{t('لا توجد منتجات متاحة بعد.')}</p>)
          : started && busy ? <span className="py-3 text-sm text-muted">{t('جارٍ التحميل…')}</span>
          : <button type="button" onClick={more} className="surface rounded-xl px-4 py-2 text-sm font-bold text-teal">{t('عرض المزيد')}</button>}
      </div>
    </section>
  );
}

