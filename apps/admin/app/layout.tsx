import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { cairoVariables } from './fonts/cairo';
import './globals.css';

/** Set only by render.staging.yaml: a test copy of the dashboard, never the real one. */
const STAGING = process.env.NEXT_PUBLIC_STAGING === 'true';

export const metadata: Metadata = {
  title: STAGING ? 'نسخة تجريبية — لوحة تحكم patron' : 'لوحة تحكم patron',
  description: 'لوحة إدارة منصة patron للمنتجات الرقمية.',
};

// Apply the stored or system theme before paint to avoid a flash.
const themeInit = `(function(){try{var t=localStorage.getItem('patron-theme');var d=t?t==='dark':matchMedia('(prefers-color-scheme: dark)').matches;if(d)document.documentElement.classList.add('dark');}catch(e){}})();`;

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // مفتاح CSP لهذا الطلب (middleware.ts)؛ قراءة الترويسات تجعل كل صفحة تُبنى عند الطلب
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="ar" dir="rtl" className={cairoVariables} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeInit }} />
      </head>
      <body className="font-sans antialiased">
        {STAGING && (
          <div role="status" className="sticky top-0 z-50 bg-amber-400 px-4 py-1.5 text-center text-sm font-bold text-black">
            نسخة تجريبية: بياناتها منفصلة عن المتجر الحقيقي، وأرقام الاستلام فيها أرقام اختبار.
          </div>
        )}
        {children}
      </body>
    </html>
  );
}
