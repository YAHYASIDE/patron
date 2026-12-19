import type { Dict } from '.';

/** التسليم المؤجَّل: شارة المنتج، والتنبيه، والدفع، وحالة البند في الطلب. المفاتيح بالعربية كما في lib/deferred.ts. */
const dict: Dict = {
  fr: {
    'تسليم فوري': 'Livraison immédiate',
    'يُسلَّم خلال ساعة': 'Livré sous une heure',
    'يُسلَّم خلال {n} دقيقة': 'Livré sous {n} min',
    'يُسلَّم خلال {n} ساعة': 'Livré sous {n} h',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال ساعة. إن تأخّر، يعود ما دفعته له كاملًا إلى محفظتك تلقائيًا.':
      'Ce produit est préparé spécialement pour vous et arrive généralement sous une heure. En cas de retard, ce que vous avez payé pour lui revient intégralement et automatiquement sur votre portefeuille.',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال {n} دقيقة. إن تأخّر، يعود ما دفعته له كاملًا إلى محفظتك تلقائيًا.':
      'Ce produit est préparé spécialement pour vous et arrive généralement sous {n} min. En cas de retard, ce que vous avez payé pour lui revient intégralement et automatiquement sur votre portefeuille.',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال {n} ساعة. إن تأخّر، يعود ما دفعته له كاملًا إلى محفظتك تلقائيًا.':
      'Ce produit est préparé spécialement pour vous et arrive généralement sous {n} h. En cas de retard, ce que vous avez payé pour lui revient intégralement et automatiquement sur votre portefeuille.',
    'في طلبك منتج يُجهَّز بعد الدفع: الدفع من المحفظة أو بالتحويل اليدوي فقط.':
      'Votre commande contient un produit préparé après le paiement : paiement par portefeuille ou par virement manuel uniquement.',
    'قيد التجهيز': 'En préparation',
    'قيد التجهيز · يصلك عادة خلال {n} دقيقة': 'En préparation · arrive généralement sous {n} min',
    'قيد التجهيز · إن لم يصل قريبًا يعود ما دفعته له إلى محفظتك تلقائيًا':
      'En préparation · s’il n’arrive pas bientôt, ce que vous avez payé pour lui revient automatiquement sur votre portefeuille',
    '{name}: طلبات كثيرة تنتظر التجهيز الآن، جرّب بعد قليل. أزلناه من سلّتك.':
      '{name} : beaucoup de commandes sont en préparation, réessayez dans un moment. Nous l’avons retiré de votre panier.',
    'في طلبك منتج يُجهَّز بعد الدفع؛ ادفعه من المحفظة أو بالتحويل اليدوي.':
      'Votre commande contient un produit préparé après le paiement ; payez-la avec le portefeuille ou par virement manuel.',
    'لم يكتمل تجهيزه خلال المهلة، فأعدنا ما دفعته لهذا المنتج إلى محفظتك.':
      'Il n’a pas pu être préparé à temps : nous avons remis ce que vous avez payé pour ce produit sur votre portefeuille.',
  },
  en: {
    'تسليم فوري': 'Instant delivery',
    'يُسلَّم خلال ساعة': 'Delivered within an hour',
    'يُسلَّم خلال {n} دقيقة': 'Delivered within {n} min',
    'يُسلَّم خلال {n} ساعة': 'Delivered within {n} h',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال ساعة. إن تأخّر، يعود ما دفعته له كاملًا إلى محفظتك تلقائيًا.':
      'This product is prepared especially for you and usually arrives within an hour. If it is late, what you paid for it goes back to your wallet in full, automatically.',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال {n} دقيقة. إن تأخّر، يعود ما دفعته له كاملًا إلى محفظتك تلقائيًا.':
      'This product is prepared especially for you and usually arrives within {n} min. If it is late, what you paid for it goes back to your wallet in full, automatically.',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال {n} ساعة. إن تأخّر، يعود ما دفعته له كاملًا إلى محفظتك تلقائيًا.':
      'This product is prepared especially for you and usually arrives within {n} h. If it is late, what you paid for it goes back to your wallet in full, automatically.',
    'في طلبك منتج يُجهَّز بعد الدفع: الدفع من المحفظة أو بالتحويل اليدوي فقط.':
      'Your order has a product prepared after payment: pay with your wallet or by manual transfer only.',
    'قيد التجهيز': 'Being prepared',
    'قيد التجهيز · يصلك عادة خلال {n} دقيقة': 'Being prepared · usually arrives within {n} min',
    'قيد التجهيز · إن لم يصل قريبًا يعود ما دفعته له إلى محفظتك تلقائيًا':
      'Being prepared · if it does not arrive soon, what you paid for it goes back to your wallet automatically',
    '{name}: طلبات كثيرة تنتظر التجهيز الآن، جرّب بعد قليل. أزلناه من سلّتك.':
      '{name}: many orders are being prepared right now, try again shortly. We removed it from your cart.',
    'في طلبك منتج يُجهَّز بعد الدفع؛ ادفعه من المحفظة أو بالتحويل اليدوي.':
      'Your order has a product prepared after payment; pay with your wallet or by manual transfer.',
    'لم يكتمل تجهيزه خلال المهلة، فأعدنا ما دفعته لهذا المنتج إلى محفظتك.':
      'It could not be prepared in time, so we returned what you paid for this product to your wallet.',
  },
};

export default dict;
