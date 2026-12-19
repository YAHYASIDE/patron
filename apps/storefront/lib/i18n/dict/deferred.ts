import type { Dict } from '.';

/** التسليم المؤجَّل: شارة المنتج، والتنبيه، والدفع، وحالة البند في الطلب. المفاتيح بالعربية كما في lib/deferred.ts. */
const dict: Dict = {
  fr: {
    'تسليم فوري': 'Livraison immédiate',
    'يُسلَّم خلال ساعة': 'Livré sous une heure',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال ساعة. إن تأخّر، يعود مبلغك كاملًا إلى محفظتك تلقائيًا.':
      'Ce produit est préparé spécialement pour vous et arrive généralement sous une heure. En cas de retard, votre montant est remboursé intégralement et automatiquement sur votre portefeuille.',
    'في طلبك منتج يُسلَّم خلال ساعة: الدفع من المحفظة أو بالتحويل اليدوي فقط.':
      'Votre commande contient un produit livré sous une heure : paiement par portefeuille ou par virement manuel uniquement.',
    'قيد التجهيز': 'En préparation',
    'قيد التجهيز · يصلك خلال {n} دقيقة على الأكثر': 'En préparation · arrive dans {n} min au plus',
    'قيد التجهيز · إن لم يصل قريبًا يعود مبلغك إلى محفظتك تلقائيًا':
      'En préparation · s’il n’arrive pas bientôt, votre montant revient automatiquement sur votre portefeuille',
    '{name}: طلبات كثيرة تنتظر التجهيز الآن، جرّب بعد قليل. أزلناه من سلّتك.':
      '{name} : beaucoup de commandes sont en préparation, réessayez dans un moment. Nous l’avons retiré de votre panier.',
    'في طلبك منتج يُسلَّم خلال ساعة؛ ادفعه من المحفظة أو بالتحويل اليدوي.':
      'Votre commande contient un produit livré sous une heure ; payez-la avec le portefeuille ou par virement manuel.',
    'لم يكتمل تجهيزه خلال المهلة، فأعدنا ثمنه كاملًا إلى محفظتك.':
      'Il n’a pas pu être préparé à temps : nous avons remboursé son prix intégralement sur votre portefeuille.',
  },
  en: {
    'تسليم فوري': 'Instant delivery',
    'يُسلَّم خلال ساعة': 'Delivered within an hour',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال ساعة. إن تأخّر، يعود مبلغك كاملًا إلى محفظتك تلقائيًا.':
      'This product is prepared especially for you and usually arrives within an hour. If it is late, your money goes back to your wallet in full, automatically.',
    'في طلبك منتج يُسلَّم خلال ساعة: الدفع من المحفظة أو بالتحويل اليدوي فقط.':
      'Your order has a product delivered within an hour: pay with your wallet or by manual transfer only.',
    'قيد التجهيز': 'Being prepared',
    'قيد التجهيز · يصلك خلال {n} دقيقة على الأكثر': 'Being prepared · arrives within {n} min at most',
    'قيد التجهيز · إن لم يصل قريبًا يعود مبلغك إلى محفظتك تلقائيًا':
      'Being prepared · if it does not arrive soon, your money goes back to your wallet automatically',
    '{name}: طلبات كثيرة تنتظر التجهيز الآن، جرّب بعد قليل. أزلناه من سلّتك.':
      '{name}: many orders are being prepared right now, try again shortly. We removed it from your cart.',
    'في طلبك منتج يُسلَّم خلال ساعة؛ ادفعه من المحفظة أو بالتحويل اليدوي.':
      'Your order has a product delivered within an hour; pay with your wallet or by manual transfer.',
    'لم يكتمل تجهيزه خلال المهلة، فأعدنا ثمنه كاملًا إلى محفظتك.':
      'It could not be prepared in time, so we refunded its price in full to your wallet.',
  },
};

export default dict;
