'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { CardBrand } from '@/lib/api';
import { bulkSection } from '@/lib/bulk';
import { cardsHref, loadCardBrands } from '@/lib/card-uses';
import { useLang, useT } from '@/lib/i18n';
import { BrandCard, ItemCardSkeleton } from './BulkSection';
import CardUsesButton, { useCardUses } from './CardUsesDrawer';
import { BulkLink } from './BulkEntry';

/** العلامات المعروضة في الرئيسية (تسع على الهاتف). */
const SHOWN = 12;
const PHONE = 9;

/**
 * بطاقات الدول الأخرى في واجهة الرئيسية (طلب المالك: «اجعلها الأمام»): الأشهر أولًا بترتيب
 * lib/card-uses.ts، وأقسام الاستخدام تحتها، وزر «الأقسام» يفتح القائمة الجانبية.
 */
export default function CardsFront() {
  const t = useT();
  const lang = useLang();
  const section = bulkSection('cards');
  const [brands, setBrands] = useState<CardBrand[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { uses } = useCardUses();

  useEffect(() => {
    let alive = true;
    setFailed(false);
    loadCardBrands()
      .then((list) => alive && setBrands(list))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [lang]);

  // تعذّر التحميل: يبقى المدخل العادي إلى الصفحة
  if (failed) {
    return (
      <section className="mx-auto max-w-page px-4 pt-6">
        <BulkLink section={section} />
      </section>
    );
  }

  return (
    <section aria-labelledby="cards-front" className="mx-auto max-w-page px-4 pt-6">
      <div className="surface rounded-2xl p-4 shadow-card sm:p-5">
        <div className="flex items-baseline justify-between gap-3">
          <div className="min-w-0">
            <h2 id="cards-front" className="text-xl font-extrabold">
              {t(section.title)}
            </h2>
            <p className="mt-0.5 text-sm text-muted">{t('الأكثر استخدامًا أولًا. كل بطاقة تعمل بحساب من دولتها.')}</p>
          </div>
          <Link
            href="/cards"
            className="-my-2 inline-flex min-h-10 flex-none items-center text-sm font-bold text-teal hover:underline"
          >
            {brands ? t('عرض الكل ({n})', { n: brands.length }) : t('عرض الكل')}
          </Link>
        </div>

        {/* زر الأقسام الجانبي ثم الأقسام نفسها */}
        <div className="no-scrollbar -mx-4 mt-3 flex items-center gap-2 overflow-x-auto px-4 pb-1 sm:-mx-5 sm:px-5 md:mx-0 md:flex-wrap md:overflow-visible md:px-0">
          <CardUsesButton className="inline-flex min-h-10 flex-none items-center gap-1.5 rounded-full bg-teal px-4 text-sm font-bold text-white" />
          <span aria-hidden className="mx-0.5 h-5 w-px flex-none bg-[rgb(var(--line))]" />
          {uses.map(({ use }) => (
            <Link key={use.id} href={cardsHref(use.id)} className="chip">
              <span aria-hidden>{use.emoji}</span>
              {t(use.label)}
            </Link>
          ))}
        </div>

        <div className="mt-4 grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 md:grid-cols-6">
          {brands
            ? brands.slice(0, SHOWN).map((b, i) => (
                <div key={b.key} className={i >= PHONE ? 'hidden sm:block' : undefined}>
                  <BrandCard b={b} section={section} />
                </div>
              ))
            : Array.from({ length: SHOWN }).map((_, i) => (
                <div key={i} className={i >= PHONE ? 'hidden sm:block' : undefined}>
                  <ItemCardSkeleton />
                </div>
              ))}
        </div>
      </div>
    </section>
  );
}
