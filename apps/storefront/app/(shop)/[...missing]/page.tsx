import { notFound } from 'next/navigation';

/**
 * أي مسار لا صفحة له يمرّ من هنا ليُعرض app/(shop)/not-found.tsx داخل تخطيط المتجر
 * (برأس الصفحة وتذييلها) بدل صفحة Next.js العارية خارج التخطيط.
 * المسارات المعروفة وملفات public تسبق هذا المسار دائمًا.
 * ملاحظة: بوابة الدخول (AuthGate) لا تعرض الصفحات في الخادم، فيصل الرد بحالة 200 وتظهر
 * الصفحة في المتصفح، ويضع Next.js معها وسم noindex.
 */
export default function Missing() {
  notFound();
}
