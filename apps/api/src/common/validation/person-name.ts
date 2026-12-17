import { Transform } from 'class-transformer';

/**
 * ينظّف الاسم قبل فحصه: لوحات مفاتيح الهاتف تُدخل أحيانًا رموزًا غير مرئية (علامات اتجاه
 * مثل U+200F، ومسافات صفرية العرض) عند التبديل بين العربية واللاتينية، فيبدو الاسم صحيحًا
 * ويُرفض. نوحّد الحروف (NFKC)، ونحذف رموز التنسيق غير المرئية، ونختصر المسافات.
 */
export function cleanPersonName(value: string): string {
  return value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
}

/** يطبّق cleanPersonName على حقل نصي قبل التحقق منه. */
export const CleanPersonName = () =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? cleanPersonName(value) : value));
