// مصنّف نوايا محلي. نرتّب أمثلة الأسئلة بتشابه جيب التمام بين الكلمات ومقاطع الحروف.
// لا نرسل السؤال إلى أي خدمة، ولا نضيفه إلى عناوين الروابط أو بيانات التتبّع.
type Lang = 'ar' | 'fr' | 'en';
type Translation = Record<Lang, string>;
type Topic = { examples: string; answer: Translation; link: Translation; href: string };

function text(ar: string, fr: string, en: string): Translation {
  return { ar, fr, en };
}

const support = text('تواصل مع الدعم', 'Contacter le support', 'Contact support');
const orders = text('طلباتي', 'Mes commandes', 'My orders');
const products = text('تصفّح المنتجات', 'Voir les produits', 'Browse products');
const help = text('دليل الشراء', 'Guide d’achat', 'Buying guide');

const topics = {
  buy: {
    examples: 'كيف اشتري|كيفية الشراء|اشتري من التطبيق|كم سعر بطاقه|اريد اشتري بطاقه|اشترى|اشري|كيف اطلب|طريقة الشراء|استخدام التطبيق|comment acheter|passer une commande|how to buy|place an order|buy',
    answer: text('اختر المنتج ثم الفئة. راجع البلد والبيانات المطلوبة، وأضفه إلى السلّة. انتقل للدفع واتبع التعليمات، ثم تابع التسليم في «طلباتي».',
      'Choisissez le produit et sa valeur. Vérifiez le pays et les informations demandées avant de l’ajouter au panier. Suivez les étapes de paiement puis ouvrez « Mes commandes ».',
      'Choose a product and value. Check the country and required details before adding it to your cart. Follow the checkout instructions, then open My orders.'),
    link: products, href: '/products',
  },
  pay: {
    examples: 'كيف ادفع|الدفع|التحويل|طرق الدفع|دفع بنكيلي|مصرفي|سداد|ادخل رقم العمليه|bankily|masrvi|sedad|payer|paiement|virement|how to pay|payment methods|bank transfer',
    answer: text('افتح السلّة وتابع إلى الدفع لترى الوسائل المتاحة. عند التحويل، استخدم المبلغ والحساب المعروضين هناك وأدخل رقم العملية في صفحة الدفع فقط.',
      'Ouvrez le panier puis le paiement pour voir les moyens disponibles. Pour un virement, vérifiez le montant et le compte affichés et saisissez la référence uniquement sur la page de paiement.',
      'Go from your cart to checkout to see available options. For a transfer, use the amount and account shown there. Enter the reference only on the payment page.'),
    link: text('فتح السلّة', 'Ouvrir le panier', 'Open cart'), href: '/cart',
  },
  track: {
    examples: 'طلبي|طلباتي|وين وصل طلبي|تتبع الطلب|حالة الطلب|متى يصل|مدة التسليم|متا يصل طلبي|دفعت ولم يصل|دفعت ولم يتاكد طلبي|تاخر|لم استلم|قيد التجهيز|تم الدفع|ما وصلني|mes commandes|suivre commande|retard|livraison|pas recu|deja paye|delai|track my order|where is my order|already paid|not received|pending|delivery|order status',
    answer: text('افتح «طلباتي» واضغط على الطلب لتعرف حالته والمهلة المعروضة. إذا دفعت وتأخّر التأكيد، تواصل مع الدعم من صفحة الطلب قبل إعادة الدفع.',
      'Ouvrez la commande dans « Mes commandes » pour voir son état et le délai indiqué. Si la confirmation tarde après paiement, contactez le support avant de payer de nouveau.',
      'Select the order in My orders to check its status and estimated delivery. If payment confirmation is delayed, contact support before paying again.'),
    link: orders, href: '/orders',
  },
  code: {
    examples: 'اين اجد الكود|الكود|اكواد|رمز البطاقه|اظهار الرمز|اظهار الكود|رمز الشراء|وين الكود|voir mon code|afficher le code|mes codes|retrouver le code|code|show code|find gift card code|my codes',
    answer: text('افتح «طلباتي»، اختر الطلب المكتمل، واضغط «إظهار الكود». احتفظ به لنفسك. إذا اخترت شحنًا مباشرًا، راجع رصيد الحساب الذي شحنته.',
      'Dans « Mes commandes », ouvrez la commande terminée et affichez le code. Gardez-le privé. Pour une recharge directe, consultez le solde du compte rechargé.',
      'In My orders, open the completed order and select Show code. Keep it private. For a direct top-up, check the balance of the account you topped up.'),
    link: orders, href: '/orders',
  },
  refund: {
    examples: 'استرداد|استرجاع|ارجاع|فلوسي|الغاء الطلب|رمز لا يعمل|الكود لا يعمل|بطاقه ما تشتغل|ارجع فلوسي|رمز غير صالح|code invalide|code ne marche pas|rembourser|remboursement|annuler|refund|invalid code|code does not work|cancel order',
    answer: text('إذا لم يعمل الكود، أبلغ الدعم خلال 24 ساعة وأرفق صورة للخطأ بعد إخفاء الكود. راجع شروط الاسترجاع إذا تعذّر التسليم أو أردت إلغاء الطلب.',
      'Si le code ne fonctionne pas, contactez le support sous 24 h. Masquez le code sur la capture de l’erreur. Consultez les conditions pour les annulations et les problèmes de livraison.',
      'If the code fails, contact support within 24 hours with a screenshot of the error. Hide the code first. Check the terms for cancellations and undelivered orders.'),
    link: text('سياسة الاسترجاع', 'Conditions de remboursement', 'Refund policy'), href: '/terms',
  },
  mistake: {
    examples: 'رقم خطا|كتبت رقم اللاعب غلط|رقم اللاعب خطا|البيانات خاطئه|غلطت في الرقم|رقم غير صحيح|تعديل الرقم|شحن بالخطا|mauvais numero|erreur identifiant|wrong number|wrong player id|mistake',
    answer: text('تواصل مع الدعم فورًا قبل تنفيذ الشحن. إذا نُفّذ الشحن بالفعل على رقم أدخلته خطأً، فقد لا يمكن استعادته.',
      'Contactez vite le support avant l’exécution. Une recharge envoyée à un numéro erroné peut être irréversible.',
      'Contact support right away before the top-up is sent. A top-up sent to a wrong number may be irreversible.'),
    link: support, href: '/support',
  },
  wallet: {
    examples: 'المحفظه|محفظتي|رصيدي|شحن رصيد المحفظه|معاملاتي|كشف حساب|mon solde|portefeuille|wallet|my balance|wallet top up',
    answer: text('سجّل الدخول وافتح المحفظة لمراجعة الرصيد والحركات. إذا ظهر زر الشحن، اختره واتبع التعليمات بالعملة المحددة.',
      'Connectez-vous et ouvrez le portefeuille pour vérifier le solde et les opérations. Si la recharge est disponible, suivez les instructions dans la devise sélectionnée.',
      'Sign in and open your wallet to see balances and transactions. If top-up is available, follow the steps for the selected currency.'),
    link: text('فتح المحفظة', 'Mon portefeuille', 'Open wallet'), href: '/wallet',
  },
  login: {
    examples: 'كلمه المرور|نسيت الباسورد|نسيت كلمه السر|استعاده الحساب|تسجيل الدخول|رمز الدخول|رمز التحقق|توثيق رقمي|تغيير كلمه المرور|mot de passe oublie|connexion|verification|login|forgot password|sign in|verification code|otp',
    answer: text('افتح تسجيل الدخول واختر استعادة كلمة المرور إن نسيتها. أدخل رمز التحقق داخل صفحة الحساب المخصصة فقط. لا ترسل الرمز في المحادثة.',
      'Ouvrez la connexion et choisissez l’option de réinitialisation si nécessaire. Saisissez le code de vérification uniquement sur la page prévue. Ne l’envoyez pas dans le chat.',
      'Open Sign in and use the password reset option if needed. Enter verification codes only on the designated account page. Never post them in chat.'),
    link: text('تسجيل الدخول', 'Se connecter', 'Sign in'), href: '/login',
  },
  airtime: {
    examples: 'رصيد|اشتري كروت رصيد|رصيد هاتف|شحن رصيد|شريحه|شبكات تونس|اتصالات تونس|تونس|شبكه|جوال|رصيد الدول|recharge telephonique|mobile|forfait|airtime|top up my phone|phone credit|sim card|mobile top up|tunisia|tunisie',
    answer: text('في «رصيد الدول» ابحث باسم الشبكة أو البلد. طابق البلد والمشغّل مع الشريحة، ثم راجع الرقم وقيمة الشحن قبل الدفع.',
      'Recherchez le pays ou l’opérateur dans les recharges internationales. Vérifiez le pays, le réseau de la SIM, le numéro et la valeur avant de payer.',
      'Search international airtime by operator or country. Match the SIM country and network, then check the number and top-up value before paying.'),
    link: text('رصيد الدول', 'Recharges internationales', 'International airtime'), href: '/airtime',
  },
  game: {
    examples: 'شحن الالعاب|اشحن لعبه|رقم اللاعب|معرف اللاعب|شدات|جواهر|سيرفر|player id|recharge jeu|identifiant joueur|game top up|game server|uid',
    answer: text('اختر اللعبة والباقة، ثم انسخ معرّف اللاعب من ملفك داخل اللعبة إذا طُلب. راجع الخادم والمنطقة. لا ترسل كلمة مرور اللعبة.',
      'Choisissez le jeu et la formule. Si demandé, copiez votre identifiant depuis le profil du jeu. Vérifiez le serveur et la région. Ne communiquez pas votre mot de passe.',
      'Choose the game and pack. If asked, copy the player ID from your in-game profile. Check the server and region. Keep your password private.'),
    link: text('شحن الألعاب', 'Recharger un jeu', 'Game top-ups'), href: '/products?s=games',
  },
  gift: {
    examples: 'بطاقات الهدايا|بطاقه هديه|بطاقات الدول|اختيار الدوله|منطقه البطاقه|كرت هديه|gift card|cartes cadeaux|carte cadeau|region lock',
    answer: text('قبل اختيار القيمة، تأكّد أن بلد البطاقة وعملتها يطابقان حساب المتجر الذي ستستخدمها فيه. راجع تعليمات التفعيل في صفحة المنتج.',
      'Vérifiez que le pays et la devise de la carte correspondent au compte où elle sera utilisée. Lisez les instructions sur la fiche du produit.',
      'Match the card country and currency to the account where you will redeem it. Check the instructions on the product page.'),
    link: text('بطاقات الدول', 'Cartes par pays', 'Cards by country'), href: '/cards',
  },
  prepaid: {
    examples: 'فيزا|ماستر كارد|ماستركارد|بطاقات الدفع|بطاقه افتراضيه|visa|mastercard|master card|virtual card|carte virtuelle|american express|rewarble',
    answer: text('افتح بطاقات الدفع وراجع حالة العرض وشروط البلد والتفعيل. القسيمة تحتاج إلى الاستبدال عند المصدر. العروض قيد التحقق لا يمكن شراؤها.',
      'Vérifiez le statut de l’offre, le pays et les conditions d’activation. Le bon doit être échangé auprès de l’émetteur. Les offres en vérification ne sont pas disponibles à l’achat.',
      'Check the offer status, country and activation rules. Redeem vouchers with the issuer. Offers under review are unavailable for purchase.'),
    link: text('بطاقات الدفع', 'Cartes de paiement', 'Payment cards'), href: '/payment-cards',
  },
  photo: {
    examples: 'ابحث بالصوره|صوره|كيف ابحث|البحث بالصوره|كاميرا|بحث بالصور|بحث|recherche par photo|image|camera|photo search|scan|how to search',
    answer: text('استخدم زر الكاميرا بجوار البحث واختر صورة واضحة يظهر فيها اسم اللعبة أو الشبكة. أخفِ الأرقام والأكواد، ثم راجع الاسم المقترح قبل البحث.',
      'Utilisez la caméra à côté de la recherche et choisissez une image où le nom du jeu ou du réseau est lisible. Cachez les codes et les numéros, puis vérifiez le nom proposé.',
      'Use the camera next to search and choose a clear image showing the game or operator name. Cover numbers and codes, then check the suggested name.'),
    link: products, href: '/products',
  },
  assistance: {
    examples: 'الدعم|المساعده|كيف اتواصل|واتساب|اتصل|مشكله|شكوى|خدمه العملاء|support|contact|whatsapp|conseiller|agent|service client|problem|complaint',
    answer: text('افتح طلبات الدعم ثم اختر «طلب جديد» واشرح ما حدث. إذا كان لديك طلب سابق، أضف رقم الطلب فقط دون كلمات مرور أو أكواد.',
      'Ouvrez le support, créez une demande et expliquez le problème. Pour une commande existante, indiquez son numéro sans mot de passe ni code.',
      'Open support, create a ticket and describe the issue. For an existing order, include its reference without passwords or codes.'),
    link: support, href: '/support',
  },
  greeting: {
    examples: 'سلام|اهلا|مرحبا|السلام عليكم|اشتاري|شكرا|hello|hi|bonjour|merci|help|thanks',
    answer: text('أهلًا بك! أستطيع إرشادك في الشراء والشحن وتتبع الطلبات. جرّب «كيف أشحن رصيد هاتفي؟» أو اكتب اسم لعبة.',
      'Bonjour ! Je peux vous guider pour acheter, recharger ou suivre une commande. Essayez « Comment recharger mon téléphone ? » ou saisissez un jeu.',
      'Hi! I can guide you through shopping, top-ups and order tracking. Try “How do I top up my phone?” or enter a game name.'),
    link: help, href: '/help',
  },
} satisfies Record<string, Topic>;

type Intent = keyof typeof topics;
export type GuideReply = { answer: string; link: string; href: string };
const brands: [string, string, Intent][] = [
  ['Ooredoo', 'orido|ooredoo|ooredo|oredoo|اوريدو|اريدو|اوريدوو', 'airtime'],
  ['Orange', 'orange|اورنج|اورانج|اورونج', 'airtime'],
  ['Tunisie Telecom', 'اتصالات تونس|تونسي تلكوم|تونس تيليكوم|tunisie telecom|tunisia telecom', 'airtime'],
  ['PUBG', 'ببجي|بوبجي|pubg', 'game'],
  ['Free Fire', 'فري فاير|فريفاير|free fire|freefire', 'game'],
  ['Roblox', 'روبلوكس|roblox', 'game'],
  ['GTA', 'gta|قراند|جراند|grand theft auto', 'gift'],
  ['TikTok', 'تيك توك|تيكتوك|tiktok|tik tok', 'buy'],
  ['Netflix', 'نتفلكس|نتفليكس|netflix', 'buy'],
  ['Shahid', 'شاهد|shahid', 'buy'],
  ['Anghami', 'انغامي|anghami', 'buy'],
  ['Steam', 'ستيم|steam', 'gift'],
  ['Google Play', 'جوجل بلاي|غوغل بلاي|google play', 'gift'],
  ['PlayStation', 'بلايستيشن|بلاي ستيشن|playstation|psn', 'gift'],
];

function clean(value: string) {
  return value.toLowerCase().normalize('NFKD').replace(/[\p{M}ـ]/gu, '').replace(/[ىئ]/gu, 'ي').replace(/ة/gu, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
const stop = new Set('كيف طريقة اريد ان من في علي اين وين هل هو هي لي ابي هو بدي هل ممكن لو سمحت how do i what where the to a is can you my le la les du de je ou ma comment me un une mon'.split(' ').map(clean));
function features(s: string) {
  const v = new Map<string, number>();
  for (const word of s.split(' ')) {
    if (!word || stop.has(word)) continue;
    const stem = word.replace(/^ال(?=.{3})/u, '');
    v.set('w.' + stem, 2);
    const padded = '^' + stem + '$';
    for (let i = 0; i + 3 <= padded.length; i++) v.set('c.' + padded.slice(i, i + 3), 1);
  }
  const length = Math.sqrt([...v.values()].reduce((sum, f) => sum + f * f, 0));
  if (length) v.forEach((n, key) => v.set(key, n / length));
  return v;
}
type Example = [Intent, Map<string, number>];
let model: Example[] | undefined;

function predict(question: string): Intent | undefined {
  if (!model) {
    model = [];
    for (const kind of Object.keys(topics) as Intent[]) {
      for (const sample of topics[kind].examples.split('|')) model.push([kind, features(clean(sample))]);
    }
  }
  const query = features(question);
  let best = 0.385;
  let intent: Intent | undefined;
  for (const [kind, example] of model) {
    let score = 0;
    for (const [key, weight] of example) score += weight * (query.get(key) ?? 0);
    if (score > best) { best = score; intent = kind; }
  }
  return intent;
}

export function guideReply(raw: string, lang: Lang): GuideReply {
  const question = clean(raw.slice(0, 180));
  const brand = brands.find(([, keys]) => keys.split('|').some(alias => (' ' + question + ' ').includes(' ' + alias + ' ')));
  const intent = predict(question);
  if (brand && (!intent || ['buy', 'game', 'gift', 'airtime', 'photo', 'greeting'].includes(intent))) {
    const [brandName, , kind] = brand;
    // نحافظ على بلد الشبكة المذكور دون تسريب كلمات حرة من السؤال إلى رابط البحث.
    const country = /(?:^| )(?:mali|مالي)(?: |$)/.test(question) ? 'Mali'
      : /(?:^| )(?:algeria|algerie|الجزاير|جزاير)(?: |$)/.test(question) ? 'Algeria'
      : /(?:^| )(?:tunisia|tunisie|تونس)(?: |$)/.test(question) ? 'Tunisia' : '';
    const name = kind === 'airtime' && country && brandName !== 'Tunisie Telecom' ? brandName + ' ' + country : brandName;
    const path = kind === 'airtime' ? '/airtime' : name === 'GTA' ? '/keys' : '/products';
    const message = kind === 'gift' && name === 'GTA'
      ? text('راجع المنصة، ومنطقة تفعيل المفتاح، ونسخة اللعبة قبل الشراء.', 'Vérifiez la plateforme, la région d’activation et l’édition avant d’acheter.', 'Check the platform, activation region and edition before buying.')
      : topics[kind].answer;
    // أسماء منتجات محددة فقط حتى لا يُمرَّر أي جزء من رسالة الزبون إلى روابط البحث.
    return { answer: message[lang], href: path + '?q=' + encodeURIComponent(name), link: text('ابحث عن', 'Rechercher', 'Search for')[lang] + ' ' + name };
  }
  if (intent) {
    const topic = topics[intent];
    return { answer: topic.answer[lang], link: topic.link[lang], href: topic.href };
  }
  return {
    answer: text('لم أفهم سؤالك بعد. جرّب اسم اللعبة أو اسأل عن الدفع أو متابعة الطلب. للمساعدة في مشكلة خاصة بحسابك، تواصل مع الدعم.',
      'Pouvez-vous préciser le jeu, le paiement ou la commande concernés ? Pour une question sur votre compte, contactez le support.',
      'Try a game name, a payment question or order tracking. For issues specific to your account, contact support.')[lang],
    link: support[lang], href: '/support',
  };
}

export function containsPrivateData(value: string): boolean {
  return /(?:\p{N}[ .\-]*){4}|@|https?:\/\/|[A-Z\d]{3,}-[A-Z\d]{3,}-[A-Z\d]{3,}/iu.test(value);
}
