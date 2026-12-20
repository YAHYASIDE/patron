/** كلمة واحدة بمرادفاتها. نربط الكلمات المختلفة بـ AND سواءً في قائمة المنتجات أو تجميع العلامات. */
export type CatalogTerm = { names: string[]; phone?: boolean; countryKey?: string };

/** أحرف الإدخال فقط: النص المخزّن عند المورّد لا يُعدّل. */
function normalize(word: string): string {
  return word.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f\u0640\u064b-\u065f\u0670\u200c-\u200f]/g, '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
}

// تدخل صيغ الكتابة إلى قاموس صغير. ترسل إلى قاعدة البيانات الأسماء المتوقعة في بيانات المورّد فقط.
const dictionary = new Map<string, CatalogTerm>();
function add(names: string[], aliases: string[] = [], phone = false, countryKey?: string) {
  const term: CatalogTerm = phone ? { names, phone } : { names };
  if (countryKey) term.countryKey = countryKey;
  for (const alias of [...names, ...aliases]) dictionary.set(normalize(alias), term);
}

add([], ['رصيد هاتف', 'رصيد الهاتف', 'رصيد جوال', 'رصيد الجوال', 'رصيد موبايل', 'رصيد الموبايل',
  'شحن الهاتف', 'شحن هاتف', 'شحن جوال', 'شحن الرصيد', 'شحن رصيد', 'رصيد الدول', 'شبكات', 'الشبكات',
  'شبكات الهاتف', 'شبكة', 'شريحة', 'شريحه', 'هاتف', 'الهاتف', 'جوال', 'الجوال', 'كرت شحن',
  'mobile recharge', 'mobile top up', 'mobile top-up', 'phone credit', 'airtime', 'recharge mobile',
  'recharge telephone', 'credit mobile', 'credit telephone', 'recharge', 'sim'], true);
add(['رصيد'], ['الرصيد'], true);
add(['Ooredoo', 'أوريدو', 'اوريدو'], ['orido', 'oredo', 'oridoo', 'oredoo', 'oorido', 'ooridoo', 'ooredo',
  'ourido', 'ouridoo', 'اريدو', 'اوريدوا', 'اوريدوو', 'اوريد']);
add(['Orange', 'أورانج', 'اورانج'], ['اورنج', 'ارنج', 'اورونج', 'orang', 'oranje']);
add(['Tunisie Telecom', 'اتصالات تونس'], ['tt tn', 'tunisia telecom', 'telecom tunisie', 'tunisie tel',
  'تونس تيليكوم', 'تيليكوم تونس', 'تونس تليكوم', 'تليكوم تونس', 'اتصالات تونسية', 'الاتصالات التونسية']);
add(['Tunisia', 'Tunisie', 'تونس'], ['tn', 'tunis', 'tunisien', 'tunisienne', 'تونسية', 'تونسيه', 'تونسي', 'التونسية', 'التونسيه', 'التونسي', '+216'], false, 'tn');
add(['Mauritel', 'موريتل'], ['moritel', 'موريتيل', 'موڤ موريتل']);
add(['Mattel', 'ماتل'], ['matel', 'ماتيل']);
add(['Chinguitel', 'شنقيتل'], ['chingitel', 'شنقيتيل', 'شنقيطل']);
add(['Somalia', 'Somalie', 'الصومال'], ['صومال'], false, 'so');
add(['Mali', 'مالي'], ['مالى'], false, 'ml');
add(['Mauritania', 'موريتانيا'], ['mauritanie', 'موريتانيه', 'مورتانيا'], false, 'mr');
add(['Senegal', 'السنغال'], ['سنغال'], false, 'sn');
add(['Algeria', 'الجزائر'], ['algerie', 'جزائر'], false, 'dz');
add(['Internet', 'إنترنت', 'Data'], ['نت', 'انترنت', 'بيانات']);
add(['PUBG', 'ببجي'], ['ببجى', 'بابجي', 'بوبجي', 'pub g']);
add(['Free Fire', 'فري فاير'], ['freefire', 'فريفاير', 'فري فير']);
add(['TikTok', 'تيك توك'], ['تيكتوك', 'tik tok']);
add(['Google Play', 'جوجل بلاي'], ['googleplay', 'غوغل بلاي', 'قوقل بلاي', 'جوجل بلي']);
add(['PlayStation', 'بلايستيشن'], ['play station', 'بلاي ستيشن', 'بلايستايشن', 'psn']);
add(['Xbox', 'إكس بوكس'], ['اكس بوكس', 'اكسبوكس', 'x box']);
add(['Netflix', 'نتفلكس'], ['نتفليكس', 'نيتفليكس']);
add(['Steam', 'ستيم']);
add(['GTA', 'Grand Theft Auto', 'جي تي اي'], ['جي تي ايه']);
add(['Shahid', 'شاهد']);
add(['Anghami', 'أنغامي'], ['انغامي', 'انغامى']);

/** ستة شروط على الأكثر، وتمييز «تونس تيليكوم» عن البحث في جميع شبكات تونس. */
export function catalogTerms(search: string): CatalogTerm[] {
  const raw = search.slice(0, 100).trim().split(/\s+/).filter(Boolean);
  const terms = new Set<CatalogTerm>();
  for (let i = 0; i < raw.length && terms.size < 6;) {
    let term: CatalogTerm | undefined;
    for (let size = Math.min(3, raw.length - i); size >= 1; size--) {
      term = dictionary.get(normalize(raw.slice(i, i + size).join(' ')));
      if (term) { i += size; break; }
    }
    if (term) terms.add(term);
    else {
      const word = raw[i++];
      const folded = normalize(word);
      terms.add({ names: folded && folded !== word.toLowerCase() ? [word, folded] : [word] });
    }
  }
  return Array.from(terms);
}

export function escapeCatalogWord(word: string): string {
  return word.replace(/[\\%_]/g, (c) => '\\' + c);
}
