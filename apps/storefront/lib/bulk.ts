/**
 * الأقسام الكبيرة: آلاف المنتجات من المورّد (مفاتيح الألعاب، بطاقات الدول الأخرى).
 * لا تدخل الكتالوج المحمَّل في الذاكرة (lib/brands.ts)، ولكل منها صفحة ببحث في الخادم
 * (components/BulkSection.tsx). النصوص عربية، وتُترجم بـ t() عند العرض.
 */
export type BulkSection = {
  id: 'keys' | 'cards';
  /** رابط القسم (slug) في الكتالوج. */
  category: string;
  /** صفحة القسم في المتجر. */
  path: string;
  title: string;
  /** سطر الشرح أعلى الصفحة. */
  intro: string;
  /** وصف قصير في بطاقة المدخل (الرئيسية وصفحة المنتجات). */
  teaser: string;
  placeholder: string;
  /** نص رابط «ابحث في …» حين لا يجد بحث المتجر شيئًا. */
  searchIn: string;
  loadError: string;
  noneFor: string;
  noneAtAll: string;
  emptyHint: string;
  /** صورة بطاقة المدخل (مربعة). */
  tileImage: string;
  /** صورة منتج بلا صورة (4:3). */
  fallbackImage: string;
  /** صور المورّد للبطاقات بأشكال مختلفة: تُعرض كاملة بدل قصّها. */
  imageFit: 'cover' | 'contain';
  /** القسم يُعرض علامات (بطاقة لكل علامة أو لعبة) ثم منتجات العلامة المختارة (?brand=). */
  grouped: boolean;
  /** صفحة العلامة المختارة: سطر الشرح، ونص البحث، وعدد المنتجات تحت بطاقة العلامة. */
  groupIntro: string;
  groupPlaceholder: string;
  countOne: string;
  countMany: string;
  /** عدد العلامات أعلى القائمة. */
  groupsCount: string;
};

export const BULK_SECTIONS: BulkSection[] = [
  {
    id: 'keys',
    category: 'pc-keys',
    path: '/keys',
    title: 'مفاتيح الألعاب',
    intro: 'مفاتيح تفعيل ألعاب ستيم وإكس بوكس وEA ويوبيسوفت. يصلك الرمز بعد الدفع؛ تحقّق من المنطقة المكتوبة في اسم المفتاح.',
    teaser: 'مفاتيح ستيم وإكس بوكس وEA ويوبيسوفت. ابحث باسم اللعبة.',
    placeholder: 'ابحث باسم اللعبة: Cyberpunk، FIFA، GTA…',
    searchIn: 'ابحث في مفاتيح الألعاب',
    loadError: 'تعذّر تحميل المفاتيح. حاول مرة أخرى.',
    noneFor: 'لا توجد مفاتيح لـ «{search}»',
    noneAtAll: 'لا توجد مفاتيح متاحة الآن.',
    emptyHint: 'جرّب اسم اللعبة بالإنجليزية كما يظهر في متجرها، أو جزءًا منه.',
    // بطاقة «مفتاح لعبة» عامة؛ اسم المفتاح نفسه يذكر منصته (ستيم، إكس بوكس…)
    tileImage: '/art/pc-key.svg',
    fallbackImage: '/art/pc-key.svg',
    imageFit: 'cover',
    grouped: true,
    groupIntro: 'كل مفاتيح هذه اللعبة على كل المنصات والمناطق. المنطقة مكتوبة في اسم المفتاح؛ إن لم يكن بلدك منها فقد تحتاج VPN عند التفعيل.',
    groupPlaceholder: 'ابحث بالمنصة أو المنطقة: ستيم، أوروبا…',
    countOne: 'مفتاح واحد',
    countMany: '{n} مفتاح',
    groupsCount: 'الألعاب: {n}',
  },
  {
    id: 'cards',
    category: 'intl-cards',
    path: '/cards',
    title: 'بطاقات الدول الأخرى',
    intro:
      'بطاقات وهدايا واشتراكات من دول أخرى (جوجل بلاي، نتفلكس، أمازون، بلايستيشن، إكس بوكس…). كل بطاقة تعمل بحساب من دولتها؛ تحقّق قبل الشراء.',
    teaser: 'بطاقات وهدايا واشتراكات من دول أخرى. ابحث باسم البطاقة أو الدولة.',
    placeholder: 'ابحث: جوجل بلاي، نتفلكس، أمازون…',
    searchIn: 'ابحث في بطاقات الدول الأخرى',
    loadError: 'تعذّر تحميل البطاقات. حاول مرة أخرى.',
    noneFor: 'لا توجد بطاقات لـ «{search}»',
    noneAtAll: 'لا توجد بطاقات متاحة الآن.',
    emptyHint: 'جرّب اسم البطاقة أو اسم الدولة، بالعربية أو الإنجليزية.',
    tileImage: '/art/brand/intl-cards.svg',
    fallbackImage: '/art/intl-card.svg',
    imageFit: 'contain',
    grouped: true,
    groupIntro: 'كل فئات هذه البطاقة ودولها. كل بطاقة تعمل بحساب من دولتها؛ تحقّق قبل الشراء.',
    groupPlaceholder: 'ابحث بالدولة أو القيمة: تركيا، 50…',
    countOne: 'بطاقة واحدة',
    countMany: '{n} بطاقة',
    groupsCount: 'العلامات: {n}',
  },
];

/** أقسام الكتالوج المستبعدة من التحميل الكامل. */
export const BULK_CATEGORIES = BULK_SECTIONS.map((s) => s.category);

export function bulkSection(id: BulkSection['id']): BulkSection {
  return BULK_SECTIONS.find((s) => s.id === id) ?? BULK_SECTIONS[0];
}

/** القسم الكبير الذي ينتمي إليه منتج أو علامة (برابط قسمها)، إن كان. */
export function bulkOf(categorySlug: string | null | undefined): BulkSection | undefined {
  return categorySlug ? BULK_SECTIONS.find((s) => s.category === categorySlug) : undefined;
}
