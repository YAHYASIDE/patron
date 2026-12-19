/**
 * صفحات الزبون الشخصية: لا تُفتح إلا بعد تسجيل الدخول. كل ما عداها من صفحات
 * الكتالوج (الرئيسية، المنتجات، العلامات، البطاقات، البحث، السلّة…) يتصفّحه
 * الزائر دون حساب (قرار المالك: «ابدأ بتصفح المتجر»).
 */
const PRIVATE = [
  '/checkout',
  '/orders',
  '/account',
  '/wallet',
  '/codes',
  '/notifications',
  '/support',
  '/usdt',
  '/verify-email',
  '/agent',
];

/** هل المسار صفحة شخصية؟ "/orders" و"/orders/123" نعم، و"/ordersx" لا. */
export function isPrivatePath(pathname: string): boolean {
  return PRIVATE.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** رابط صفحة الدخول مع العودة إلى `next` بعده (المسار يُتحقّق منه في صفحة الدخول بـ safeNext). */
export function loginHref(next: string): string {
  return next === '/' || next.startsWith('/login') ? '/login' : `/login?next=${encodeURIComponent(next)}`;
}
