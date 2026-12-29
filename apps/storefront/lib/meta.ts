import type { Metadata } from 'next';
import type { Lang } from './i18n/core';
import { serverLang } from './i18n/server';
import type { Game, Product } from './types';

/**
 * عنوان صفحة المنتج والعلامة في الخادم، لتسمّي معاينة الرابط (واتساب، فيسبوك…) المنتج.
 * Next.js يبثّ البيانات الوصفية بعد الصفحة للمتصفحات فلا يتأخّر عرضها، وينتظرها لروبوتات
 * المعاينة وحدها. أي فشل أو بطء (أكثر من ثانيتين ونصف) يُبقي العنوان العام للمتجر.
 */
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000/api/v1';

async function getJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${API}${path}`, { next: { revalidate: 600 }, signal: AbortSignal.timeout(2500) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

const nameIn = (lang: Lang, x: { nameAr: string; nameEn: string }) => (lang === 'ar' ? x.nameAr : x.nameEn || x.nameAr);

function titled(name: string | null | undefined, description?: string | null): Metadata {
  if (!name) return {};
  return {
    title: name,
    openGraph: { title: `${name} · patron`, siteName: 'patron', type: 'website', ...(description ? { description } : {}) },
  };
}

/** /products/<id أو SKU>: اسم المنتج بلغة الزائر. */
export async function productMetadata(ref: string): Promise<Metadata> {
  const [lang, product] = await Promise.all([
    serverLang(),
    getJson<Product>(`/catalog/products/${encodeURIComponent(ref)}`),
  ]);
  if (!product) return {};
  // الوصف مكتوب بالعربية فقط
  const description = lang === 'ar' && product.description ? product.description.slice(0, 200) : null;
  return titled(nameIn(lang, product), description);
}

/** /brands/g-<لعبة>: اسم اللعبة. العلامات الأخرى (gc-apple-us…) لا اسم لها دون الكتالوج كله، فتبقى بالعنوان العام. */
export async function brandMetadata(key: string): Promise<Metadata> {
  if (!key.startsWith('g-')) return {};
  const [lang, game] = await Promise.all([
    serverLang(),
    getJson<Game>(`/catalog/games/${encodeURIComponent(key.slice(2))}`),
  ]);
  return game ? titled(nameIn(lang, game)) : {};
}
