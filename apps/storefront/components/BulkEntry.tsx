'use client';

import Link from 'next/link';
import { BULK_SECTIONS, type BulkSection } from '@/lib/bulk';
import { useT } from '@/lib/i18n';
import { ChevronIcon } from './icons';

/**
 * مدخل قسم كبير (/keys، /cards): بطاقة عريضة في الرئيسية وصفحة المنتجات،
 * لأن منتجاته لا تدخل الكتالوج المحمَّل ولا شبكة العلامات.
 */
export function BulkLink({ section }: { section: BulkSection }) {
  const t = useT();
  return (
    <Link
      href={section.path}
      className="surface group flex min-w-0 items-center gap-3 rounded-2xl p-3 shadow-card transition hover:shadow-float active:scale-[0.99] sm:p-4"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={section.tileImage} alt="" width={56} height={56} className="h-14 w-14 flex-none rounded-xl object-cover" />
      <span className="min-w-0 flex-1">
        <span className="block font-extrabold">{t(section.title)}</span>
        <span className="mt-0.5 block text-sm leading-snug text-muted">{t(section.teaser)}</span>
      </span>
      {/* السهم يشير إلى جهة القراءة: يسارًا في العربية، ويُقلب في الفرنسية والإنجليزية */}
      <ChevronIcon size={20} className="flex-none text-teal ltr:rotate-180" />
    </Link>
  );
}

/** مداخل الأقسام الكبيرة جنبًا إلى جنب على الشاشات العريضة، وتحت بعضها على الهاتف. */
export default function BulkLinks({
  ids = BULK_SECTIONS.map((s) => s.id),
  className = '',
}: {
  ids?: BulkSection['id'][];
  className?: string;
}) {
  const shown = BULK_SECTIONS.filter((s) => ids.includes(s.id));
  if (!shown.length) return null;
  return (
    <div className={`grid gap-3 md:grid-cols-2 ${className}`}>
      {shown.map((s) => (
        <BulkLink key={s.id} section={s} />
      ))}
    </div>
  );
}
