/**
 * صور المتاجر الخارجية بحجم البطاقة. أيقونات Apple (mzstatic) تصل بمقاس 1024px أو 1200px بصيغة PNG
 * (حتى 2 ميغابايت للصورة)؛ خادمها يعطي أي مقاس وصيغة من الرابط نفسه، فنطلب 400px بصيغة WebP (نحو 20 كيلوبايت).
 */
const MZSTATIC = /^(https:\/\/is\d-ssl\.mzstatic\.com\/image\/thumb\/.+)\/\d+x\d+[a-z]*\.(?:png|jpe?g|webp)$/i;

export function cardImage(url: string): string {
  return url.replace(MZSTATIC, '$1/400x400bb.webp');
}
