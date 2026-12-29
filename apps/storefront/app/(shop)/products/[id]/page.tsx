import type { Metadata } from 'next';
import BrandPage from '@/components/BrandPage';
import { productMetadata } from '@/lib/meta';

type Props = { params: Promise<{ id: string }> };

/** عنوان الصفحة باسم المنتج، لمعاينة الرابط عند مشاركته. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return productMetadata(decodeURIComponent(id));
}

/** A product link (by id or SKU) opens its brand page with that denomination selected. */
export default async function ProductRoute({ params }: Props) {
  const { id } = await params;
  return <BrandPage productRef={decodeURIComponent(id)} />;
}
