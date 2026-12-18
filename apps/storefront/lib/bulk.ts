/**
 * الأقسام الكبيرة: آلاف المنتجات من المورّد (مفاتيح الألعاب، بطاقات الدول الأخرى).
 * لا تدخل الكتالوج المحمَّل في الذاكرة (lib/brands.ts)، ولكل منها صفحة ببحث في الخادم
 * (components/BulkSection.tsx). النصوص عربية، وتُترجم بـ t() عند العرض.
 */
/** صيغ العدد في العربية كما يعيدها Intl.PluralRules('ar') (الصفر يُعامل كـ other). */
type PluralForm = 'one' | 'two' | 'few' | 'many' | 'other';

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
  /** عدد المنتجات بصيغ الجمع العربية (Intl.PluralRules)، وتُترجم كل صيغة إلى الفرنسية والإنجليزية. */
  counts: Record<PluralForm, string>;
  /** عدد العلامات أعلى القائمة. */
  groupsCount: string;
};

// بطاقات الدول الأخرى أولًا (طلب المالك: «اجعلها الأمام»)
export const BULK_SECTIONS: BulkSection[] = [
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
    counts: { one: 'بطاقة واحدة', two: 'بطاقتان', few: '{n} بطاقات', many: '{n} بطاقة', other: '{n} بطاقة' },
    groupsCount: 'العلامات: {n}',
  },
  {
    id: 'keys',
    category: 'pc-keys',
    path: '/keys',
    title: 'مفاتيح الألعاب',
    intro: 'مفاتيح تفعيل ألعاب ستيم وإكس بوكس وEA ويوبيسوفت. يصلك الرمز بعد الدفع؛ تحقّق من المنطقة المكتوبة في اسم المفتاح.',
    teaser: 'مفاتيح ستيم وإكس بوكس وEA ويوبيسوفت. ابحث باسم اللعبة.',
    // أسماء لها مفاتيح فعلًا في الكتالوج (بحث «GTA» أو «Cyberpunk» لا يجد شيئًا)
    placeholder: 'ابحث باسم اللعبة: Starfield، Forza، Grand Theft Auto…',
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
    counts: { one: 'مفتاح واحد', two: 'مفتاحان', few: '{n} مفاتيح', many: '{n} مفتاحًا', other: '{n} مفتاح' },
    groupsCount: 'الألعاب: {n}',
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

const AR_PLURAL = new Intl.PluralRules('ar');

/**
 * النص العربي لعدد منتجات القسم بالصيغة الصحيحة: مفتاح واحد، مفتاحان، 3 مفاتيح، 11 مفتاحًا، 100 مفتاح.
 * يُمرَّر الناتج إلى t() مع { n }، وفي القاموس ترجمة كل صيغة.
 */
export function countText(section: BulkSection, n: number): string {
  const form = AR_PLURAL.select(n) as PluralForm | 'zero';
  return section.counts[form === 'zero' ? 'other' : form];
}
