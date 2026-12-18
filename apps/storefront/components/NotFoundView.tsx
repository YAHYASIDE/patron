'use client';

import Link from 'next/link';
import { useT } from '@/lib/i18n';
import { SearchIcon } from './icons';

/**
 * صفحة «غير موجودة»: رابط خاطئ أو منتج لم يعد في المتجر. تُستعمل داخل تخطيط المتجر
 * (app/(shop)/not-found.tsx) وخارجه (app/not-found.tsx)، ونصّها يمرّ بـ t().
 */
export default function NotFoundView() {
  const t = useT();
  return (
    <div className="mx-auto max-w-md px-4 py-20 text-center">
      <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-teal/10 text-teal">
        <SearchIcon size={26} />
      </div>
      <h1 className="mt-4 text-xl font-extrabold">{t('لم نجد هذه الصفحة')}</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        {t('ربما تغيّر الرابط أو لم يعد هذا المنتج متاحًا. ابحث عمّا تريد في المتجر.')}
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <Link href="/products" className="btn-brand inline-flex min-h-10 items-center rounded-xl px-5 py-2.5 text-sm font-bold">
          {t('تصفّح المتجر')}
        </Link>
        <Link href="/" className="inline-flex min-h-10 items-center rounded-xl px-4 py-2.5 text-sm font-bold text-teal hover:underline">
          {t('الرئيسية')}
        </Link>
      </div>
    </div>
  );
}
