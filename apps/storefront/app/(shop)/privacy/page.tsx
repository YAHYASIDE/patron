import { translate } from '@/lib/i18n/core';
import { serverLang } from '@/lib/i18n/server';

export async function generateMetadata() {
  const lang = await serverLang();
  return { title: translate(lang, 'سياسة الخصوصية') };
}

// تشترطها Meta لربط واتساب. كل جملة هنا وصف لما يفعله المتجر فعلًا: عدّلها إذا تغيّر.
const SECTIONS = [
  {
    t: 'ما نجمعه',
    p: [
      'اسمك ورقم واتساب، ومدينتك أو بريدك إن كتبتهما.',
      'طلباتك والبيانات التي تكتبها لتنفيذها، مثل رقم اللاعب أو رقم الهاتف المشحون.',
      'صورة إيصال التحويل والرقم الذي حوّلت منه.',
      'بيانات تقنية لحماية الحساب، مثل عنوان الإنترنت ونوع الجهاز.',
    ],
  },
  {
    t: 'لماذا نستعملها',
    p: [
      'لتنفيذ طلبك وتأكيد دفعك، وإرسال رمز الدخول وإشعارات الطلب.',
      'لمساعدتك عند مراسلتنا، ولمنع الاحتيال، وللمحاسبة.',
    ],
  },
  {
    t: 'مع من تُشارَك',
    p: [
      'لا نبيع بياناتك.',
      'يصل المورّد ما يلزم لتنفيذ الشحن فقط، مثل رقم اللاعب أو رقم الهاتف.',
      'نستعين بمزودي خدمة للاستضافة وإرسال الرموز والإشعارات. وبعض صور المنتجات تُحمَّل من مواقع خارجية.',
    ],
  },
  {
    t: 'واتساب',
    p: [
      'إن راسلتنا على واتساب فقد يردّ عليك نظام آلي بالترحيب أو بحالة طلبك، ويمكنك طلب موظف.',
      'لا يحفظ المتجر نص رسائلك للرد الآلي، وتخضع رسائلك أيضًا لسياسة واتساب.',
    ],
  },
  {
    t: 'الحفظ على جهازك',
    p: [
      'نحفظ على متصفحك تسجيل الدخول واللغة والعملة والسلة والمفضلة. لا نستعمل أدوات تتبع إعلانية.',
    ],
  },
  {
    t: 'حقوقك',
    p: [
      'راسلنا عبر واتساب المتجر لتصحيح بياناتك أو طلب حذف حسابك.',
      'قد نحتفظ بسجلات الطلبات والمدفوعات بعد الحذف للمحاسبة ومنع الاحتيال.',
    ],
  },
];

export default async function PrivacyPage() {
  const lang = await serverLang();
  const t = (ar: string) => translate(lang, ar);

  return (
    <div className="mx-auto max-w-[720px] px-4 py-8">
      <h1 className="text-2xl font-extrabold">{t('سياسة الخصوصية')}</h1>
      <p className="mt-1.5 text-sm text-muted">{t('ما الذي نعرفه عنك، ولماذا، ومع من يُشارَك. آخر تحديث: 29 ديسمبر 2026.')}</p>

      <div className="mt-6 space-y-3">
        {SECTIONS.map((s) => (
          <section key={s.t} className="surface rounded-2xl p-4 shadow-card sm:p-5">
            <h2 className="font-extrabold">{t(s.t)}</h2>
            <ul className="mt-2 list-disc space-y-1.5 ps-5 text-sm leading-relaxed text-muted">
              {s.p.map((x) => (
                <li key={x}>{t(x)}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
