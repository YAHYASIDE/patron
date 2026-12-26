import type { Dict } from '.';

/** سعر الجملة للمندوبين: صفحة المنتج والسلة والدفع وصفحة المندوب. المفاتيح بالعربية كما في الكود. */
const dict: Dict = {
  fr: {
    'سعر الجملة': 'Prix de gros',
    'سعر البيع المقترح': 'Prix de vente conseillé',
    'الإجمالي بسعر الجملة': 'Total au prix de gros',
    'ربحك المتوقّع: {amount}': 'Votre marge prévue : {amount}',
    'أكواد الخصم لا تُستعمل مع سعر الجملة.': 'Les codes promo ne s’appliquent pas au prix de gros.',
    'طلبات سعر الجملة تُدفع من المحفظة فقط، ورصيدك لا يكفي لهذا الطلب.':
      'Les commandes au prix de gros se paient uniquement avec le portefeuille, et votre solde ne suffit pas pour cette commande.',
    'سعر الجملة: الدفع من المحفظة فقط، وبلا أكواد خصم.': 'Prix de gros : paiement par portefeuille uniquement, sans code promo.',
    'تشتري بسعر الجملة وتدفع من محفظتك، ثم تبيع بسعر البيع المقترح. لا عمولة ولا أكواد خصم على مشترياتك بالجملة.':
      'Vous achetez au prix de gros en payant avec votre portefeuille, puis vous revendez au prix conseillé. Pas de commission ni de code promo sur vos achats en gros.',
    'ربحك المتوقّع هذا الشهر': 'Votre marge prévue ce mois-ci',
    '{n} طلب جملة بقيمة {amount}': '{n} commande(s) en gros pour {amount}',
    'مشترياتي': 'Mes achats',
    'لم يعد سعر الجملة متاحًا لحسابك، فحدّثنا السعر. راجع الإجمالي ثم أكمل.':
      'Le prix de gros n’est plus disponible pour votre compte : nous avons mis le prix à jour. Vérifiez le total puis continuez.',
  },
  en: {
    'سعر الجملة': 'Wholesale price',
    'سعر البيع المقترح': 'Suggested retail price',
    'الإجمالي بسعر الجملة': 'Total at wholesale price',
    'ربحك المتوقّع: {amount}': 'Your expected profit: {amount}',
    'أكواد الخصم لا تُستعمل مع سعر الجملة.': 'Discount codes do not apply to wholesale prices.',
    'طلبات سعر الجملة تُدفع من المحفظة فقط، ورصيدك لا يكفي لهذا الطلب.':
      'Wholesale orders are paid from the wallet only, and your balance does not cover this order.',
    'سعر الجملة: الدفع من المحفظة فقط، وبلا أكواد خصم.': 'Wholesale price: wallet payment only, no discount codes.',
    'تشتري بسعر الجملة وتدفع من محفظتك، ثم تبيع بسعر البيع المقترح. لا عمولة ولا أكواد خصم على مشترياتك بالجملة.':
      'You buy at the wholesale price from your wallet, then sell at the suggested retail price. No commission or discount codes on your wholesale purchases.',
    'ربحك المتوقّع هذا الشهر': 'Your expected profit this month',
    '{n} طلب جملة بقيمة {amount}': '{n} wholesale order(s) worth {amount}',
    'مشترياتي': 'My purchases',
    'لم يعد سعر الجملة متاحًا لحسابك، فحدّثنا السعر. راجع الإجمالي ثم أكمل.':
      'The wholesale price is no longer available for your account, so we updated the price. Check the total, then continue.',
  },
};
export default dict;
