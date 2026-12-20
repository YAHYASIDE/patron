'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCurrency } from '@/lib/currency';
import { groupBrands, useCatalog } from '@/lib/brands';
import { useLang, useT } from '@/lib/i18n';
import { getAccess, shop } from '@/lib/api';
import type { Order } from '@/lib/types';
import { bySection, topBrands } from '@/lib/sections';
import { noteCatalog } from '@/lib/fresh';
import { useRecent } from '@/lib/recent';
import BrandTile, { BrandTileSkeleton } from '@/components/BrandTile';
import BrandRow, { brandsByKeys, useBestSellers } from '@/components/BrandRow';
import SearchSuggest from '@/components/SearchSuggest';
import CatalogArt from '@/components/CatalogArt';
import StoreStats from '@/components/StoreStats';
import { HistoryIcon, TrendIcon } from '@/components/discovery-icons';
import Banners from '@/components/Banners';
import BulkLinks from '@/components/BulkEntry';
import CardsFront from '@/components/CardsFront';
import PaymentCardsEntry from '@/components/PaymentCardsEntry';

type PurchasedProduct = Pick<Order['items'][number], 'productId' | 'productNameAr' | 'productNameEn'>;

/** Only the authenticated customer's own completed purchase history. No browser cache, codes or inputs. */
function PurchasedAgain() {
  const lang = useLang();
  const [rows, setRows] = useState<PurchasedProduct[]>([]);
  const session = useRef<string | null>(null);
  useEffect(() => {
    let generation = 0;
    let alive = true;
    const refresh = () => {
      const access = getAccess();
      const current = ++generation;
      session.current = access;
      setRows([]);
      if (!access) return;
      shop.orders({ limit: 30, status: 'COMPLETED' }).then((page) => {
        if (!alive || current !== generation || getAccess() !== access) return;
        const unique = new Map<string, PurchasedProduct>();
        for (const order of page.data ?? []) {
          if (order.status !== 'COMPLETED') continue;
          for (const item of order.items ?? []) {
            if (!item.productId || unique.has(item.productId) || ['REFUNDED', 'CANCELLED', 'CANCELED', 'FAILED'].includes(item.status)) continue;
            unique.set(item.productId, { productId: item.productId, productNameAr: item.productNameAr, productNameEn: item.productNameEn });
          }
        }
        setRows([...unique.values()].slice(0, 6));
      }).catch(() => undefined);
    };
    const onSessionChange = () => { if (getAccess() !== session.current) refresh(); };
    refresh();
    window.addEventListener('storage', onSessionChange);
    window.addEventListener('focus', onSessionChange);
    return () => {
      alive = false;
      session.current = null;
      window.removeEventListener('storage', onSessionChange);
      window.removeEventListener('focus', onSessionChange);
    };
  }, []);
  if (!rows.length || !session.current || session.current !== getAccess()) return null;
  const title = lang === 'ar' ? 'اشترِ مرة أخرى' : lang === 'fr' ? 'Acheter à nouveau' : 'Buy again';
  const all = lang === 'ar' ? 'كل الطلبات' : lang === 'fr' ? 'Toutes mes commandes' : 'All orders';
  return (
    <section className="mx-auto max-w-page px-4 pt-6">
      <div className="surface rounded-2xl p-4 shadow-card sm:p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-extrabold"><HistoryIcon size={20} />{title}</h2>
          <Link href="/orders" className="text-sm font-bold text-teal hover:underline">{all}</Link>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3">
          {rows.map((p) => (
            <Link key={p.productId} href={`/products/${encodeURIComponent(p.productId)}`} className="surface-2 hairline flex min-h-16 items-center justify-between gap-2 rounded-xl border p-3 text-sm font-bold hover:border-teal">
              <span className="block size-11 shrink-0 overflow-hidden rounded-xl"><CatalogArt title={p.productNameAr || p.productNameEn || ''} subtitle={p.productNameEn} /></span>
              <span className="min-w-0 flex-1 break-words">{lang === 'ar' ? p.productNameAr || p.productNameEn : p.productNameEn || p.productNameAr}</span>
              <span aria-hidden className="text-teal">↗</span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

/** Tiles a section column shows before "عرض الكل". */
const PER_SECTION = 8;

export default function HomePage() {
  const router = useRouter();
  const lang = useLang();
  const label = (ar: string, fr: string, en: string) => lang === 'ar' ? ar : lang === 'fr' ? fr : en;
  const links = [
    ['/airtime', label('رصيد الهاتف', 'Recharge', 'Airtime'), 1],
    ['/products?s=games', label('شحن الألعاب', 'Jeux', 'Games'), 0],
    ['/cards', label('بطاقات الهدايا', 'Cadeaux', 'Gift cards'), 2],
    ['/products?s=entertainment', label('الاشتراكات', 'Abonnements', 'Subscriptions'), 4],
    ['/payment-cards', label('بطاقات الدفع', 'Paiement', 'Payment cards'), 3],
    ['/keys', label('مفاتيح الألعاب', 'Clés de jeux', 'Game keys'), 5],
  ] as const;
  const t = useT();
  const currency = useCurrency();
  const { products, error, loading, reload } = useCatalog(currency);
  const brands = useMemo(() => (products ? groupBrands(products) : []), [products]);
  const [q, setQ] = useState('');
  const recent = brandsByKeys(brands, useRecent());
  const best = useBestSellers(brands, products);

  useEffect(() => noteCatalog(brands), [brands]);

  const top = [...new Map([...topBrands(brands), ...brandsByKeys(brands, ['sub-shahid', 'sub-anghami'])].map((b) => [b.key, b])).values()];
  const sections = bySection(brands);

  return (
    <div className="pb-16">
      <div className="mx-auto max-w-page px-4 pt-4 md:pt-6">
        <section className="patron-hero">
          <div className="patron-hero-visual" aria-hidden />
          <h1>{t('اشتراكاتك وشحن ألعابك')} <span>{t('في مكان واحد')}</span></h1>
          <div className="patron-hero-tools">
            <SearchSuggest
              brands={brands}
              value={q}
              onChange={setQ}
              onSubmit={v => router.push(v ? '/products?q=' + encodeURIComponent(v) : '/products')}
              placeholder={label('ابحث عن لعبة، بطاقة أو شبكة', 'Jeu, carte ou opérateur', 'Game, card or operator')}
              popular={top}
              missNote
              className="flex min-h-14 items-center gap-1 rounded-2xl p-1.5 ps-3 shadow-float sm:gap-2 sm:ps-4"
              button={<button type="submit" className="btn-brand min-h-11 shrink-0 rounded-xl px-3 text-sm font-bold sm:px-6">{t('بحث')}</button>}
            />
            <StoreStats />
          </div>
        </section>
        <nav className="patron-paths" aria-label={t('الأقسام')}>
          {links.map(([href, title, index]) => (
            <Link key={href} href={href} className="group">
              {index === 5 ? (
                <span aria-hidden className="patron-key-tile" />
              ) : (
                <span aria-hidden className="patron-path-art" style={{ backgroundPosition: ((index % 4) * 100 / 3) + '% ' + (index > 3 ? '100%' : '0%') }} />
              )}
              <span>{title}</span>
            </Link>
          ))}
        </nav>
      </div>

      <Banners brands={brands} />
      <PurchasedAgain />
      {/* بطاقات الدول الأخرى في الواجهة (طلب المالك): الأشهر أولًا، وزر الأقسام */}
      <CardsFront />
      <PaymentCardsEntry />

      {error && (
        <div className="mx-auto mt-6 max-w-page px-4">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad">
            {error}
            <button onClick={reload} className="font-bold underline">
              {t('إعادة المحاولة')}
            </button>
          </div>
        </div>
      )}

      {/* the brands the owner wants seen first, in their order */}
      <section className="mx-auto max-w-page px-4 pt-7">
        <h2 className="text-xl font-extrabold">{t('الأكثر طلبًا')}</h2>
        <div className="mt-4 grid grid-cols-4 gap-x-2.5 gap-y-4 sm:grid-cols-5 md:grid-cols-7">
          {loading
            ? Array.from({ length: 14 }).map((_, i) => <BrandTileSkeleton key={i} />)
            : top.map((b) => <BrandTile key={b.key} brand={b} size="sm" />)}
        </div>
        {/* مفاتيح الألعاب ورصيد الهاتف للدول في صفحاتها الخاصة (آلاف المنتجات لا تدخل شبكة العلامات)؛ بطاقات الدول الأخرى في أعلى الصفحة */}
        <BulkLinks ids={['keys', 'airtime']} className="mt-6" />
      </section>

      {/* where the visitor left off, then what sells: below the owner's list, so
          rows that arrive after their own request never push it down */}
      <BrandRow title={t('شاهدتها مؤخرًا')} icon={<HistoryIcon size={20} />} brands={recent} />
      <BrandRow title={t('الأكثر مبيعًا هذا الشهر')} icon={<TrendIcon size={20} />} brands={best} />

      {/* everything else, one column per section */}
      <div className="mx-auto mt-10 grid max-w-page items-start gap-4 px-4 lg:grid-cols-2">
        {loading &&
          Array.from({ length: 4 }).map((_, i) => (
            <section key={i} aria-hidden className="surface rounded-2xl p-4 shadow-card sm:p-5">
              <div className="skel h-6 w-1/3" />
              <div className="mt-4 grid grid-cols-4 gap-x-2.5 gap-y-4">
                {Array.from({ length: PER_SECTION }).map((__, j) => (
                  <BrandTileSkeleton key={j} />
                ))}
              </div>
            </section>
          ))}
        {sections.map(({ section, brands: list }) => (
          <section key={section.id} className="surface rounded-2xl p-4 shadow-card sm:p-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-lg font-extrabold">{t(section.label)}</h2>
              {list.length > PER_SECTION && (
                <Link
                  href={`/products?s=${section.id}`}
                  className="-my-2 inline-flex min-h-10 items-center text-sm font-bold text-teal hover:underline"
                >
                  {t('عرض الكل ({n})', { n: list.length })}
                </Link>
              )}
            </div>
            <div className="mt-4 grid grid-cols-4 gap-x-2.5 gap-y-4">
              {list.slice(0, PER_SECTION).map((b) => (
                <BrandTile key={b.key} brand={b} size="sm" />
              ))}
            </div>
          </section>
        ))}
      </div>

      {!loading && !error && brands.length === 0 && (
        <div className="mx-auto mt-8 max-w-page px-4">
          <div className="rounded-2xl border border-dashed border-[rgb(var(--line))] p-10 text-center text-muted">
            {t('لا توجد منتجات متاحة بعد.')}
          </div>
        </div>
      )}
    </div>
  );
}

