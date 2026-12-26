'use client';

import Link from 'next/link';
import type { CardBrand } from '@/lib/api';
import type { BulkSection } from '@/lib/bulk';
import { cardsHref, groupCardBrands } from '@/lib/card-uses';
import { useT } from '@/lib/i18n';
import { BrandCard, ItemCardSkeleton } from './BulkCards';
import { ChevronIcon } from './icons';

/**
 * كل علامات بطاقات الدول الأخرى مجمَّعة بأقسام الاستخدام (طلب المالك: «كل الذين داخلين اجعلهم
 * الأمام بنظام»): صف معنون لكل قسم، عنوانه يفتح القسم (/cards?use=…) بعدده.
 * الهاتف: الصف يُمرَّر أفقيًا مع التثبيت، وتظهر حافة البطاقة التالية تلميحًا؛ الشاشات العريضة: شبكة تلتفّ.
 */

/** عرض البطاقة في الصف على الهاتف والشاشات المتوسطة (جزء من التالية يبقى ظاهرًا). */
/** بطاقات الصف قبل «عرض الكل»: كانت الصفوف ترسم كل العلامات (نحو عشرة آلاف عنصر في الصفحة). */
const ROW_MAX = 16;

const ITEM = 'w-[38%] flex-none snap-start min-[480px]:w-[27%] sm:w-[21%] md:w-[17%] lg:w-auto';

export default function CardUseRows({
  brands,
  section,
  heading: H = 'h3',
  wideCols = 'lg:grid-cols-8',
}: {
  brands: CardBrand[];
  section: BulkSection;
  heading?: 'h2' | 'h3';
  /** أعمدة الشبكة على الشاشات العريضة (أضيق بجانب عمود الأقسام في /cards). */
  wideCols?: string;
}) {
  const t = useT();
  return (
    // min-w-0: صف يُمرَّر أفقيًا لا يوسّع الصفحة (عنصر الشبكة يأخذ عرض محتواه افتراضيًا)
    <div className="grid grid-cols-1 gap-6">
      {groupCardBrands(brands).map(({ use, brands: list }) => (
        <section key={use.id} aria-labelledby={`use-${use.id}`} className="min-w-0">
          <H id={`use-${use.id}`} className="text-base font-extrabold">
            <Link href={cardsHref(use.id)} className="group -my-1 inline-flex min-h-10 items-center gap-2 hover:text-teal">
              <span aria-hidden>{use.emoji}</span>
              {t(use.label)}
              <span className="tnum text-sm font-bold text-muted">({list.length})</span>
              <ChevronIcon size={16} className="text-teal ltr:rotate-180" />
            </Link>
          </H>
          <div
            className={`no-scrollbar -mx-4 mt-2 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 lg:mx-0 lg:grid lg:gap-x-3 lg:gap-y-5 lg:overflow-visible lg:px-0 ${wideCols}`}
          >
            {list.slice(0, ROW_MAX).map((b) => (
              <div key={b.key} className={ITEM}>
                <BrandCard b={b} section={section} use={use} />
              </div>
            ))}
            {list.length > ROW_MAX && (
              <div className={ITEM}>
                <Link href={cardsHref(use.id)} className="grid aspect-[4/3] place-items-center rounded-xl border border-dashed border-teal/40 bg-teal/5 p-2 text-center text-sm font-bold text-teal hover:bg-teal/10">
                  <span>{t('عرض الكل')} <span className="tnum">({list.length})</span></span>
                </Link>
              </div>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}

/** هيكل التحميل: صفّان بشكل الصفوف نفسه. */
export function CardUseRowsSkeleton({ wideCols = 'lg:grid-cols-8' }: { wideCols?: string }) {
  return (
    <div aria-hidden className="grid grid-cols-1 gap-6">
      {[0, 1].map((r) => (
        <div key={r} className="min-w-0">
          <div className="skel h-6 w-40" />
          <div className={`-mx-4 mt-3 flex gap-3 overflow-hidden px-4 lg:mx-0 lg:grid lg:px-0 ${wideCols}`}>
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className={ITEM}>
                <ItemCardSkeleton />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
