import type { Metadata } from 'next';
import BrandPage from '@/components/BrandPage';
import { brandMetadata } from '@/lib/meta';

type Props = { params: Promise<{ key: string }> };

/** عنوان الصفحة باسم اللعبة، لمعاينة الرابط عند مشاركته. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { key } = await params;
  return brandMetadata(decodeURIComponent(key));
}

export default async function BrandRoute({ params }: Props) {
  const { key } = await params;
  return <BrandPage brandKey={decodeURIComponent(key)} />;
}
