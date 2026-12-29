/**
 * ينظّف الاسم قبل فحصه وإرساله: لوحات مفاتيح الهاتف تُدخل أحيانًا رموزًا غير مرئية
 * (علامات اتجاه، مسافات صفرية العرض) عند التبديل بين العربية واللاتينية، فيبدو الاسم
 * صحيحًا ويُرفض. مطابق لـ cleanPersonName في الخادم.
 */
export function cleanName(value: string): string {
  return value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
}
