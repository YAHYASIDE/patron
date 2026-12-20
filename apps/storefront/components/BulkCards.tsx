'use client';

import Link from 'next/link';
import { useState } from 'react';
import { cardArtwork } from '@/lib/brand-artwork';
import type { CardBrand } from '@/lib/api';
import { countText, type BulkSection } from '@/lib/bulk';
import type { CardUse } from '@/lib/card-uses';
import { useT } from '@/lib/i18n';

/** بطاقات القسم الكبير المشتركة بين صفحته (BulkSection) والواجهة (CardsFront، CardUseRows). */

/** بطاقة علامة: تفتح كل بطاقاتها (كل الفئات والدول) بدل تكرارها في القائمة. use: القسم المختار يبقى للرجوع. */
export function BrandCard({ b, section, use }: { b: CardBrand; section: BulkSection; use?: CardUse }) {
  const t = useT();
  const image = cardArtwork(b.key, b.imageUrl);
  const [failed, setFailed] = useState<string | null>(null);
  const hasImage = image !== null && image !== failed;
  const href = `${section.path}?brand=${encodeURIComponent(b.key)}${use ? `&use=${use.id}` : ''}`;
  return (
    <Link href={href} className="group flex min-w-0 flex-col gap-2">
      <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-[rgb(var(--surface-2))] shadow-card transition group-hover:shadow-float">
        {hasImage && image ? (
          // eslint-disable-next-line @next/next/no-img-element -- curated artwork and supplier images
          <img src={image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
            onError={() => setFailed(image)} className="h-full w-full object-contain p-2" />
        ) : (
          <div aria-hidden className="flex h-full w-full items-center justify-center bg-gradient-to-br from-teal/15 to-teal/5 p-3 text-center text-sm font-extrabold text-teal">
            <span className="line-clamp-3 [overflow-wrap:anywhere]">{b.nameAr}</span>
          </div>
        )}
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
