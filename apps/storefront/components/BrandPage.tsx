'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ApiError, catalog } from '@/lib/api';
import { findBrand, groupBrands, useCatalog, type Brand } from '@/lib/brands';
import { familyId } from '@/lib/families';
import { bulkOf } from '@/lib/bulk';
import { useCurrency } from '@/lib/currency';
import { tNow, useT } from '@/lib/i18n';
import { sectionOf } from '@/lib/sections';
import { noteCatalog } from '@/lib/fresh';
import { useBrandRestriction } from '@/lib/markets';
import { useRegion } from '@/lib/regions';
import { useMe } from '@/lib/session';
import type { Product } from '@/lib/types';
import BrandView from './BrandView';
import { ShieldIcon } from './icons';

const NOTICE = {
  UNAVAILABLE: 'هذا المنتج غير متاح للاستخدام في بلدك. تأكّد قبل الشراء.',
  REGION_ACCOUNT_REQUIRED:
    'هذا المنتج يعمل فقط مع حساب من منطقته (مثل حساب أمريكي لبطاقة أمريكية). تأكّد من منطقة حسابك قبل الشراء.',
} as const;

/**
 * A short notice when the owner approved a rule saying this brand does not work
 * in the customer's region, or needs an account from its own region. Shows
 * nothing while loading, when there is no such rule, or when the call fails.
 */
function MarketNotice({ brandKey }: { brandKey: string }) {
  const t = useT();
  const { me } = useMe();
  const restriction = useBrandRestriction(brandKey, useRegion(me));
  if (!restriction) return null;
  return (
    <div className="mx-auto max-w-page px-4 pt-4">
      <p
        role="note"
        className="flex items-start gap-2 rounded-xl bg-warn/10 px-3 py-2 text-sm font-semibold leading-relaxed text-amber-800 dark:text-warn"
      >
        <ShieldIcon size={16} className="mt-0.5 flex-none" />
        {t(NOTICE[restriction])}
      </p>
    </div>
  );
}

/**
 * منتج ليس في الكتالوج المحمَّل (الأقسام الكبيرة مستبعدة منه لكثرتها) يُجلب وحده
 * بمعرّفه أو SKU. `missing` حين لا يوجد (404)، و`error` لأي فشل آخر.
 */
type Single = { ref: string; currency: string; product: Product | null; missing: boolean; error: string | null };

function useSingleProduct(ref: string | undefined, currency: string, enabled: boolean) {
  const [state, setState] = useState<Single | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!ref || !enabled) return;
    let alive = true;
    setState(null);
    catalog
      .product(ref, currency)
      .then((product) => alive && setState({ ref, currency, product, missing: false, error: null }))
      .catch((err: unknown) => {
        if (!alive) return;
        const missing = err instanceof ApiError && err.status === 404;
        setState({ ref, currency, product: null, missing, error: missing ? null : tNow('تعذّر تحميل المنتجات. حاول مرة أخرى.') });
      });
    return () => {
      alive = false;
    };
  }, [ref, currency, enabled, tick]);

  // نتيجة طلب سابق (مرجع أو عملة أخرى) لا تُعرض
  const current = state && state.ref === ref && state.currency === currency ? state : null;
  return { single: current, retry: () => setTick((n) => n + 1) };
}

/**
 * منتجات لعبة واحدة (/brands/g-<slug>) تُطلب مع الكتالوج: صفحتها تظهر قبل وصول آلاف المنتجات،
 * ثم تكتمل (نسخ المورّد المدموجة والمنتجات المشابهة) حين يصل الكتالوج. أي فشل هنا يُترك للكتالوج.
 */
function useEarlyGame(brandKey: string | undefined, currency: string, enabled: boolean): Brand | undefined {
  const slug = brandKey?.match(/^g-([a-z0-9-]{1,80})$/)?.[1];
  const [state, setState] = useState<{ key: string; currency: string; brand: Brand } | null>(null);
  useEffect(() => {
    if (!slug || !enabled) return;
    let alive = true;
    catalog
      .products({ game: slug, currency, limit: 100 })
      .then((r) => {
        const found = groupBrands(r.data.filter((p) => !bulkOf(p.category?.slug) && p.game?.slug === slug)).find((b) => b.key === brandKey);
        if (alive && found && brandKey) setState({ key: brandKey, currency, brand: found });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [slug, brandKey, currency, enabled]);
  return state && state.key === brandKey && state.currency === currency ? state.brand : undefined;
}

/**
 * Loads the catalog and shows one brand: by its key (/brands/gc-apple-us), or
 * the brand of a product id or SKU with that denomination selected (/products/:id).
 * منتج غير موجود في الكتالوج المحمَّل (مفتاح لعبة، بطاقة دولة أخرى) يُجلب وحده ويُعرض علامةً من منتج واحد.
 * رابط المنتج يجلب المنتج وحده مع الكتالوج لا بعده: منتج قسم كبير يظهر فور وصوله دون انتظار الكتالوج كله.
 */
export default function BrandPage({ brandKey, productRef }: { brandKey?: string; productRef?: string }) {
  const t = useT();
  const currency = useCurrency();
  const { products, error, loading, reload } = useCatalog(currency);
  const brands: Brand[] = useMemo(() => (products ? groupBrands(products) : []), [products]);
  useEffect(() => noteCatalog(brands), [brands]);
  const product = productRef ? products?.find((p) => p.id === productRef || p.sku === productRef) : undefined;
  const catalogBrand = product ? brands.find((b) => b.products.includes(product)) : findBrand(brands, brandKey);

  // يُطلب مع الكتالوج: منتجات الأقسام الكبيرة ليست فيه أصلًا، فلا داعي لانتظاره
  const { single, retry } = useSingleProduct(productRef, currency, !!productRef);
  const singleBulk = !!bulkOf(single?.product?.category?.slug);
  const singleBrand = useMemo(() => {
    if (!single?.product) return undefined;
    const b = groupBrands([single.product])[0];
    // بطاقة مورّد بلا صورة: صورة قسمها البديلة بدل الحرف الأول
    return { ...b, image: b.image ?? bulkOf(b.categorySlug)?.fallbackImage ?? null };
  }, [single]);
  // يُعرض المنتج وحده إن كان من قسم كبير، أو انتهى تحميل الكتالوج (أو فشل) ولم يكن فيه
  const standaloneReady = !!single?.product && (singleBulk || (!loading && !product));
  const early = useEarlyGame(brandKey, currency, !productRef && loading);
  const brand = catalogBrand ?? (standaloneReady ? singleBrand : undefined) ?? (loading ? early : undefined);

  // الخادم لا يعرف هذا المنتج (404): صفحة «غير موجودة» بدل صفحة فارغة
  if (productRef && single?.missing && !product) notFound();

  if (!brand && (loading || (!!productRef && !single))) {
    return (
      <div className="mx-auto grid max-w-page gap-5 px-4 py-8 lg:grid-cols-[320px_1fr]">
        <div className="h-32 animate-pulse rounded-2xl bg-[rgb(var(--surface-2))] lg:h-96" />
        <div className="space-y-4">
          <div className="h-36 animate-pulse rounded-2xl bg-[rgb(var(--surface-2))]" />
          <div className="h-56 animate-pulse rounded-2xl bg-[rgb(var(--surface-2))]" />
        </div>
      </div>
    );
  }

  const failure = brand ? null : (error ?? (productRef ? (single?.error ?? null) : null));
  if (failure || !brand) {
    return (
      <div className="mx-auto max-w-page px-4 py-20 text-center">
        <p className="text-muted">{failure ?? t('هذا المنتج غير متاح حاليًا.')}</p>
        <div className="mt-4 flex justify-center gap-4">
          {failure && (
            <button
              onClick={() => {
                if (error) reload();
                if (productRef) retry();
              }}
              className="font-bold text-teal hover:underline"
            >
              {t('إعادة المحاولة')}
            </button>
          )}
          <Link href="/products" className="font-bold text-teal hover:underline">
            {t('تصفّح المتجر')}
          </Link>
        </div>
      </div>
    );
  }

  if (!catalogBrand && brand !== early) {
    // منتج منفرد: لا منتجات مشابهة من الكتالوج، ولا صفحة علامة يُشارك رابطها
    return (
      <>
        <MarketNotice brandKey={brand.key} />
        {/* مفاتيح المنصة الواحدة علامتها واحدة (key-steam، key-xbox…، وبطاقات المورّد gd)، فالمفتاح هنا معرّف المنتج حتى لا تنتقل حالة صفحة إلى أخرى */}
        <BrandView key={single?.product?.id ?? brand.key} brand={brand} initialId={single?.product?.id} related={[]} standalone />
      </>
    );
  }

  const section = sectionOf(brand).id;
  // نسخ اللعبة نفسها (Auto، Reserve، المناطق) أولًا، فهي لا تظهر في نتائج البحث إلا عبر لعبتها الأساسية
  const family = familyId(brand);
  const siblings = brands.filter((b) => b.key !== brand.key && familyId(b) === family);
  const related = [...siblings, ...brands.filter((b) => sectionOf(b).id === section && b.key !== brand.key && !siblings.includes(b))].slice(0, Math.max(8, siblings.length));
  return (
    <>
      <MarketNotice brandKey={brand.key} />
      <BrandView key={brand.key} brand={brand} initialId={product?.id} related={related} />
    </>
  );
}
