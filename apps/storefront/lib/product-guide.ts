import type { Localized, Product, ProductGuide } from './types';

/** Guidance is based on this SKU and its actual fields, never a neighbouring SKU. */
export function purchaseGuide(product: Product): ProductGuide {
  const fields = product.game?.inputSchema ?? [];
  const line = (ar: string, en: string, fr: string): Localized => ({ ar, en, fr });
  const check = line('تحقق من اسم المنتج والفئة والمنطقة والمنصة إن ذُكرت قبل الدفع.', 'Check the product, amount, region and platform (if specified) before paying.', 'Vérifiez le produit, le montant, la région et la plateforme (si indiquée) avant de payer.');
  const before: Localized[] = [check];
  if (product.type === 'GAME_TOPUP' && fields.length) {
    before.push(line('هذا شحن مباشر. أدخل فقط البيانات المطلوبة لهذا المنتج كما تظهر في حسابك، وتحقق منها قبل الدفع.', 'This is a direct top-up. Enter only the fields requested for this product and check them before paying.', 'Recharge directe : renseignez uniquement les champs demandés pour ce produit et vérifiez-les avant de payer.'));
    if (fields.some((f) => f.key === 'username') && /tiktok/i.test(product.game?.slug ?? '')) {
      before.push(line('افتح ملفك الشخصي في TikTok وانسخ اسم المستخدم الذي يبدأ بـ @، وليس اسم العرض أو معرّف لاعب.', 'Copy the @username from your TikTok profile, not the display name or a player ID.', "Copiez le @nom d’utilisateur de votre profil TikTok, pas le nom affiché ni un identifiant de joueur."));
    } else if (fields.some((f) => f.key === 'player_id')) {
      before.push(line('انسخ معرّف اللاعب من ملفك داخل اللعبة المحددة؛ لا تستخدم معرّف لعبة أخرى.', 'Copy the player ID from the selected game profile, not another game.', 'Copiez l’identifiant joueur depuis le profil du jeu sélectionné, pas celui d’un autre jeu.'));
    }
  } else if (product.type === 'GIFT_CARD' || product.type === 'LICENSE') {
    before.push(line('هذه بطاقة أو مفتاح رقمي، وليست شحناً مباشراً لمعرّف اللاعب. اتبع تعليمات الاستعمال الخاصة بالمنتج المستلم.', 'This is a digital card or key, not a direct player-ID top-up. Follow the instructions for the delivered product.', 'Carte ou clé numérique, pas une recharge directe par identifiant joueur. Suivez les instructions du produit livré.'));
    if (/rewarble/i.test(product.nameEn)) before.push(line('هذه قسيمة وسيطة؛ لا تدخلها مباشرة في التطبيق قبل التحقق من تعليمات القسيمة.', 'This is an intermediary voucher; check its instructions before entering it in the app.', 'Bon intermédiaire : vérifiez ses instructions avant de le saisir dans l’application.'));
  } else if (product.type === 'SUBSCRIPTION') {
    before.push(line('تحقق من مدة الاشتراك وطريقة التفعيل المعروضة لهذا المنتج. لا تفترض أنه كود أو شحن مباشر.', 'Check the subscription period and activation method for this product. Do not assume it is a code or direct top-up.', 'Vérifiez la durée et le mode d’activation de cet abonnement. Ne présumez pas qu’il s’agit d’un code ou d’une recharge directe.'));
  }
  const raw = product.metadata?.guide;
  const own = raw && typeof raw === 'object' ? raw as ProductGuide : null;
  return { before: [...before, ...(Array.isArray(own?.before) ? own.before : [])], warning: own?.warning };
}

