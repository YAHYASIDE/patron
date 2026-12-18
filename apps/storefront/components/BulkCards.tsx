'use client';

import Link from 'next/link';
import type { CardBrand } from '@/lib/api';
import { countText, type BulkSection } from '@/lib/bulk';
import type { CardUse } from '@/lib/card-uses';
import { useT } from '@/lib/i18n';

/** بطاقات القسم الكبير المشتركة بين صفحته (BulkSection) والواجهة (CardsFront، CardUseRows). */

/** بطاقة علامة: تفتح كل بطاقاتها (كل الفئات والدول) بدل تكرارها في القائمة. use: القسم المختار يبقى للرجوع. */
export function BrandCard({ b, section, use }: { b: CardBrand; section: BulkSection; use?: CardUse }) {
  const t = useT();
  const href = `${section.path}?brand=${encodeURIComponent(b.key)}${use ? `&use=${use.id}` : ''}`;
  return (
    <Link href={href} className="group flex min-w-0 flex-col gap-2">
      <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-[rgb(var(--surface-2))] shadow-card transition group-hover:shadow-float">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={b.imageUrl || section.fallbackImage}
          alt=""
          loading="lazy"
          className={`h-full w-full ${b.imageUrl ? 'object-contain p-2' : 'object-cover opacity-80'}`}
        />
      </div>
      <div className="px-0.5">
        <div className="line-clamp-2 text-[13px] font-bold leading-[1.25] [overflow-wrap:anywhere] sm:text-sm">
          <bdi>{b.nameAr}</bdi>
        </div>
        <div className="mt-1 text-xs text-muted">{t(countText(section, b.count), { n: b.count })}</div>
      </div>
    </Link>
  );
}

export function ItemCardSkeleton() {
  return (
    // شكل البطاقة نفسه: الصورة، سطرا الاسم، السعر
    <div aria-hidden className="flex flex-col gap-2">
      <div className="skel aspect-[4/3] rounded-xl" />
      <div className="skel h-3.5 w-3/4" />
      <div className="skel h-3.5 w-1/2" />
      <div className="skel h-3 w-1/3" />
    </div>
  );
}
