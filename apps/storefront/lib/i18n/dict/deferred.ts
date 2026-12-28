import type { Dict } from '.';

/** التسليم المؤجَّل: شارة المنتج، والتنبيه، والدفع، وحالة البند في الطلب. المفاتيح بالعربية كما في lib/deferred.ts. */
const dict: Dict = {
  fr: {
    'تسليم فوري': 'Livraison immédiate',
    'يُسلَّم خلال ساعة': 'Livré sous une heure',
    'يُسلَّم خلال {n} دقيقة': 'Livré sous {n} min',
    'يُسلَّم خلال {n} ساعة': 'Livré sous {n} h',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال ساعة. إذا بقي الطلب بانتظار الرصيد بعد المهلة دون إرساله للمورّد، يعود ثمنه إلى محفظتك تلقائيًا. إذا فشل بعد الإرسال، تواصل مع الدعم برقم الطلب.':
      'Ce produit est préparé spécialement pour vous et arrive généralement sous une heure. Si la commande attend encore des fonds après ce délai sans avoir été transmise au fournisseur, votre portefeuille est recrédité automatiquement. En cas d’échec après transmission, contactez le support avec le numéro de commande.',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال {n} دقيقة. إذا بقي الطلب بانتظار الرصيد بعد المهلة دون إرساله للمورّد، يعود ثمنه إلى محفظتك تلقائيًا. إذا فشل بعد الإرسال، تواصل مع الدعم برقم الطلب.':
      'Ce produit est préparé spécialement pour vous et arrive généralement sous {n} min. Si la commande attend encore des fonds après ce délai sans avoir été transmise au fournisseur, votre portefeuille est recrédité automatiquement. En cas d’échec après transmission, contactez le support avec le numéro de commande.',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال {n} ساعة. إذا بقي الطلب بانتظار الرصيد بعد المهلة دون إرساله للمورّد، يعود ثمنه إلى محفظتك تلقائيًا. إذا فشل بعد الإرسال، تواصل مع الدعم برقم الطلب.':
      'Ce produit est préparé spécialement pour vous et arrive généralement sous {n} h. Si la commande attend encore des fonds après ce délai sans avoir été transmise au fournisseur, votre portefeuille est recrédité automatiquement. En cas d’échec après transmission, contactez le support avec le numéro de commande.',
    'في طلبك منتج يُجهَّز بعد الدفع: الدفع من المحفظة أو بالتحويل اليدوي فقط.':
      'Votre commande contient un produit préparé après le paiement : paiement par portefeuille ou par virement manuel uniquement.',
    'قيد التجهيز': 'En préparation',
    'قيد التجهيز · يصلك عادة خلال {n} دقيقة': 'En préparation · arrive généralement sous {n} min',
    'قيد التجهيز · يُردّ المبلغ تلقائيًا إذا انتهت المهلة وبقي الطلب بانتظار الرصيد دون إرساله للمورّد':
      'En préparation · remboursement automatique si la commande attend encore des fonds après le délai sans avoir été envoyée au fournisseur',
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
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال ساعة. إذا بقي الطلب بانتظار الرصيد بعد المهلة دون إرساله للمورّد، يعود ثمنه إلى محفظتك تلقائيًا. إذا فشل بعد الإرسال، تواصل مع الدعم برقم الطلب.':
      'This product is prepared especially for you and usually arrives within an hour. If the order is still waiting for funds after this period and has not been sent to the supplier, your wallet is automatically refunded. If it fails after submission, contact support with your order number.',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال {n} دقيقة. إذا بقي الطلب بانتظار الرصيد بعد المهلة دون إرساله للمورّد، يعود ثمنه إلى محفظتك تلقائيًا. إذا فشل بعد الإرسال، تواصل مع الدعم برقم الطلب.':
      'This product is prepared especially for you and usually arrives within {n} min. If the order is still waiting for funds after this period and has not been sent to the supplier, your wallet is automatically refunded. If it fails after submission, contact support with your order number.',
    'هذا المنتج يُجهَّز خصيصًا لك ويصلك عادة خلال {n} ساعة. إذا بقي الطلب بانتظار الرصيد بعد المهلة دون إرساله للمورّد، يعود ثمنه إلى محفظتك تلقائيًا. إذا فشل بعد الإرسال، تواصل مع الدعم برقم الطلب.':
      'This product is prepared especially for you and usually arrives within {n} h. If the order is still waiting for funds after this period and has not been sent to the supplier, your wallet is automatically refunded. If it fails after submission, contact support with your order number.',
    'في طلبك منتج يُجهَّز بعد الدفع: الدفع من المحفظة أو بالتحويل اليدوي فقط.':
      'Your order has a product prepared after payment: pay with your wallet or by manual transfer only.',
    'قيد التجهيز': 'Being prepared',
    'قيد التجهيز · يصلك عادة خلال {n} دقيقة': 'Being prepared · usually arrives within {n} min',
    'قيد التجهيز · يُردّ المبلغ تلقائيًا إذا انتهت المهلة وبقي الطلب بانتظار الرصيد دون إرساله للمورّد':
      'Being prepared · automatic refund if still awaiting funds past the deadline and not sent to the supplier',
    '{name}: طلبات كثيرة تنتظر التجهيز الآن، جرّب بعد قليل. أزلناه من سلّتك.':
      '{name}: many orders are being prepared right now, try again shortly. We removed it from your cart.',
    'في طلبك منتج يُجهَّز بعد الدفع؛ ادفعه من المحفظة أو بالتحويل اليدوي.':
      'Your order has a product prepared after payment; pay with your wallet or by manual transfer.',
    'لم يكتمل تجهيزه خلال المهلة، فأعدنا ما دفعته لهذا المنتج إلى محفظتك.':
      'It could not be prepared in time, so we returned what you paid for this product to your wallet.',
  },
};

export default dict;
