'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import CatalogArt from './CatalogArt';
import { catalog } from '@/lib/api';
import { useCurrency } from '@/lib/currency';
import { useT } from '@/lib/i18n';
import { money } from '@/lib/format';
import { productTarget, smartCatalogQuery, searchRank } from '@/lib/discovery';
import { bulkOf } from '@/lib/bulk';
import { groupBrands } from '@/lib/brands';
import type { Product } from '@/lib/types';

const PAGE_SIZE = 32;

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

  // بطاقة واحدة لكل لعبة أو علامة، وفئاتها تظهر في صفحتها. الأقسام الكبيرة (مفاتيح الألعاب، بطاقات الدول)
  // ورصيد الهاتف الدولي تبقى منتجًا منتجًا: كل مفتاح لعبة مستقلة، ورابط الرصيد خاص بكل دولة ومشغّل
  const alone = (p: Product) => p.category?.slug === 'intl-airtime' || !!bulkOf(p.category?.slug);
  const brands = [...groupBrands(rows.filter(p => !alone(p))), ...rows.filter(alone).map(p => groupBrands([p])[0])];
  const rank = (b: (typeof brands)[number]) => Math.max(...b.products.map(p => searchRank(p.nameEn, search)));
  const tiles = search ? [...brands].sort((a, b) => rank(b) - rank(a)) : brands;
  return (
    <section className="mx-auto max-w-page px-3 pt-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-extrabold">{t('كل المنتجات')}</h2>
        {total !== null && done && <span className="text-xs text-muted" aria-live="polite">{t('النتائج: {n}', { n: tiles.length })}</span>}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
        {tiles.map(b => {
          const p = b.products.find(x => x.inStock !== false) ?? b.products[0];
          const allOut = b.products.every(x => x.inStock === false);
          return (
            <Link key={b.key + ':' + b.products[0].id} href={productTarget(b.products[0])} className="surface flex min-w-0 flex-col rounded-xl p-2 shadow-card hover:border-teal">
              <span className="block aspect-[4/3] overflow-hidden rounded-lg">
                <CatalogArt title={b.title} subtitle={p.game?.nameEn || p.nameEn} src={b.image} kind={bulkOf(p.category?.slug)?.id ?? p.category?.slug} fit={bulkOf(p.category?.slug)?.imageFit ?? 'cover'} />
              </span>
              <bdi className="mt-2 line-clamp-2 break-words text-xs font-bold">{b.title}</bdi>
              <span className="mt-auto pt-1.5 text-xs font-bold text-teal">
                {allOut ? t('غير متوفّر') : b.products.length > 1 ? <>{t('من')} {money(p.sellPrice, p.currency)}</> : money(p.sellPrice, p.currency)}
              </span>
            </Link>
          );
        })}
        {started && busy && !rows.length && Array.from({ length: 8 }, (_, i) => <div key={i} className="skel h-32 rounded-xl" />)}
      </div>
      <div ref={anchor} className="mt-3 flex min-h-12 justify-center" aria-live="polite">
        {failed ? <button type="button" onClick={more} className="surface rounded-xl px-4 py-2 text-sm font-bold text-teal">{t('إعادة المحاولة')}</button>
          : done ? (!rows.length && <p className="py-3 text-sm text-muted">{t('لا توجد منتجات متاحة بعد.')}</p>)
          : started && busy ? <span className="py-3 text-sm text-muted">{t('جارٍ التحميل…')}</span>
          : <button type="button" onClick={more} className="surface rounded-xl px-4 py-2 text-sm font-bold text-teal">{t('عرض المزيد')}</button>}
      </div>
    </section>
  );
}
