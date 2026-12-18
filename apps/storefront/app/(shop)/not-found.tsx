import type { Metadata } from 'next';
import { translate } from '@/lib/i18n/core';
import { serverLang } from '@/lib/i18n/server';
import NotFoundView from '@/components/NotFoundView';

export async function generateMetadata(): Promise<Metadata> {
  return { title: translate(await serverLang(), 'لم نجد هذه الصفحة') };
}

/** رابط لا صفحة له داخل المتجر (أو منتج لا يعرفه الخادم): الصفحة داخل تخطيط المتجر برأسه وتذييله. */
export default function ShopNotFound() {
  return <NotFoundView />;
}
