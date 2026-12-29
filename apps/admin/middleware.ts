import { NextResponse, type NextRequest } from 'next/server';

/**
 * سياسة أمان المحتوى بمفتاح عشوائي (nonce) لكل طلب: لا يعمل في لوحة التحكم إلا سكربت
 * أصدره الخادم نفسه لهذه الصفحة، فلا يسرق سكربتٌ محقون رموز الجلسة من المتصفح.
 * Next يضع المفتاح على سكربتاته تلقائيًا حين يجده في ترويسة الطلب؛ والتخطيط الجذري
 * يضعه على سكربت السمة. الصور والخطوط والاتصال بالـ API غير مقيّدة هنا.
 */
export function middleware(req: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV !== 'production';
  const csp = [
    // 'strict-dynamic': ما يحمّله سكربت موثوق موثوقٌ أيضًا (أجزاء Next)، و'self' للمتصفحات القديمة
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set('Content-Security-Policy', csp);
  return res;
}

export const config = {
  matcher: [
    {
      source: '/((?!_next/static|_next/image|favicon.ico|icon|apple-icon).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
