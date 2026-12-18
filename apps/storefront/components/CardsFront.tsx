'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { CardBrand } from '@/lib/api';
import { bulkSection } from '@/lib/bulk';
import { loadCardBrands } from '@/lib/card-uses';
import { useLang, useT } from '@/lib/i18n';
import CardUseRows, { CardUseRowsSkeleton } from './CardUseRows';
import { useCardUses } from './CardUsesDrawer';
import UseChips, { UsesButton } from './UseChips';
import { BulkLink } from './BulkEntry';

/**
 * بطاقات الدول الأخرى في واجهة الرئيسية (طلب المالك: «اجعلها الأمام»، ثم «كل الذين داخلين اجعلهم
 * الأمام بنظام»): كل العلامات، صفًّا لكل قسم استخدام بترتيب lib/card-uses.ts، وزر «الأقسام» يفتح
 * القائمة الجانبية.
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
        {/* زر الأقسام أعلى القسم في جهة البداية (اليمين في العربية)، ظاهر دائمًا؛ «عرض الكل» في الجهة الأخرى */}
        <div className="flex items-center justify-between gap-3">
          <UsesButton />
          <Link
            href="/cards"
            className="inline-flex min-h-10 flex-none items-center text-sm font-bold text-teal hover:underline"
          >
            {brands ? t('عرض الكل ({n})', { n: brands.length }) : t('عرض الكل')}
          </Link>
        </div>
        <h2 id="cards-front" className="mt-3 text-xl font-extrabold">
          {t(section.title)}
        </h2>
        <p className="mt-0.5 text-sm text-muted">{t('كل البطاقات بأقسامها، والأكثر استخدامًا أولًا. كل بطاقة تعمل بحساب من دولتها.')}</p>

        {/* الأقسام: رقاقات ملوّنة بارزة بمقاس واحد */}
        <UseChips uses={uses.map((u) => u.use)} className="mt-3 sm:-mx-5 sm:px-5 md:mx-0 md:px-0" />

        <div className="mt-5">
          {brands ? <CardUseRows brands={brands} section={section} /> : <CardUseRowsSkeleton />}
        </div>
      </div>
    </section>
  );
}
