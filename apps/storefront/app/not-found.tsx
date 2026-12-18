import type { Metadata } from 'next';
import { translate } from '@/lib/i18n/core';
import { serverLang } from '@/lib/i18n/server';
import NotFoundView from '@/components/NotFoundView';

export async function generateMetadata(): Promise<Metadata> {
  return { title: translate(await serverLang(), 'لم نجد هذه الصفحة') };
}

/** احتياط لمسار خارج مجموعة المتجر: الصفحة نفسها دون رأس المتجر وتذييله. */
export default function RootNotFound() {
  return (
    <main className="grid min-h-[100dvh] place-items-center">
      <NotFoundView />
    </main>
  );
}
