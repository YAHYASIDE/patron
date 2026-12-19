import type { Dict } from '.';

/** رصيد الهاتف للدول (/airtime، lib/bulk.ts وcomponents/AirtimeSection.tsx). */
const dict: Dict = {
  fr: {
    'رصيد الهاتف للدول': 'Recharge mobile internationale',
    'اشحن رصيد هاتف أو باقة إنترنت لأي رقم في أكثر من مئة دولة. اختر الدولة ثم الشبكة، واكتب الرقم: يُشحن تلقائيًا بعد تأكيد الدفع.':
      'Rechargez du crédit ou un forfait internet sur n’importe quel numéro dans plus de cent pays. Choisissez le pays, puis l’opérateur, et saisissez le numéro : la recharge part automatiquement après la confirmation du paiement.',
    'رصيد وباقات إنترنت لأرقام في أكثر من مئة دولة، يُشحن تلقائيًا.':
      'Crédit et forfaits internet pour des numéros dans plus de cent pays, rechargés automatiquement.',
    'ابحث عن دولة: السنغال، تركيا، فرنسا…': 'Rechercher un pays : Sénégal, Turquie, France…',
    'ابحث في رصيد الهاتف للدول': 'Rechercher dans la recharge mobile internationale',
    'تعذّر تحميل عروض الرصيد. حاول مرة أخرى.': 'Impossible de charger les offres de recharge. Réessayez.',
    'لا توجد عروض رصيد لـ «{search}»': 'Aucune offre de recharge pour « {search} »',
    'لا توجد عروض رصيد متاحة الآن. عد قريبًا.': 'Aucune offre de recharge disponible pour le moment. Revenez bientôt.',
    'جرّب اسم الدولة بالعربية أو الإنجليزية.': 'Essayez le nom du pays en français ou en anglais.',
    'اختر شبكة الرقم الذي تريد شحنه. الشحن لا يُسترجع بعد وصوله، فتأكّد من الشبكة والرقم.':
      'Choisissez l’opérateur du numéro à recharger. Une recharge livrée n’est pas remboursable : vérifiez l’opérateur et le numéro.',
    'ابحث بالشبكة أو القيمة…': 'Rechercher par opérateur ou montant…',
    'عرض واحد': 'Une offre',
    'عرضان': 'Deux offres',
    '{n} عروض': '{n} offres',
    '{n} عرضًا': '{n} offres',
    '{n} عرض': '{n} offres',
    'الدول: {n}': 'Pays : {n}',
    'العروض: {n}': 'Offres : {n}',
    'كل الدول': 'Tous les pays',
    'كل الشبكات': 'Tous les opérateurs',
    'اختر الشبكة': 'Choisissez l’opérateur',
    'اختر القيمة': 'Choisissez le montant',
    'اختر القيمة أولًا.': 'Choisissez d’abord un montant.',
    'اكتب رقم الهاتف أولًا.': 'Saisissez d’abord le numéro de téléphone.',
    'رقم الهاتف غير صحيح لهذه الدولة. اكتبه مع مفتاح الدولة، أرقامًا فقط.':
      'Numéro invalide pour ce pays. Saisissez-le avec l’indicatif du pays, chiffres uniquement.',
    'اكتب الرقم مع مفتاح الدولة، أرقامًا فقط. تأكّد أن الرقم تابع لهذه الشبكة؛ الشحن لا يُسترجع بعد وصوله.':
      'Saisissez le numéro avec l’indicatif du pays, chiffres uniquement. Vérifiez qu’il appartient à cet opérateur : une recharge livrée n’est pas remboursable.',
    'بطاقة برمز: يصلك الرمز بعد تأكيد الدفع، ولا حاجة لرقم هاتف.':
      'Carte à code : vous recevez le code après la confirmation du paiement, aucun numéro n’est nécessaire.',
  },
  en: {
    'رصيد الهاتف للدول': 'International mobile top-up',
    'اشحن رصيد هاتف أو باقة إنترنت لأي رقم في أكثر من مئة دولة. اختر الدولة ثم الشبكة، واكتب الرقم: يُشحن تلقائيًا بعد تأكيد الدفع.':
      'Top up airtime or a data bundle on any number in more than a hundred countries. Pick the country, then the operator, and enter the number: it is topped up automatically once the payment is confirmed.',
    'رصيد وباقات إنترنت لأرقام في أكثر من مئة دولة، يُشحن تلقائيًا.':
      'Airtime and data bundles for numbers in more than a hundred countries, topped up automatically.',
    'ابحث عن دولة: السنغال، تركيا، فرنسا…': 'Search a country: Senegal, Turkey, France…',
    'ابحث في رصيد الهاتف للدول': 'Search international mobile top-up',
    'تعذّر تحميل عروض الرصيد. حاول مرة أخرى.': 'Could not load the top-up offers. Please try again.',
    'لا توجد عروض رصيد لـ «{search}»': 'No top-up offers for “{search}”',
    'لا توجد عروض رصيد متاحة الآن. عد قريبًا.': 'No top-up offers are available right now. Check back soon.',
    'جرّب اسم الدولة بالعربية أو الإنجليزية.': 'Try the country name in English or French.',
    'اختر شبكة الرقم الذي تريد شحنه. الشحن لا يُسترجع بعد وصوله، فتأكّد من الشبكة والرقم.':
      'Choose the operator of the number to top up. A delivered top-up cannot be refunded, so check the operator and the number.',
    'ابحث بالشبكة أو القيمة…': 'Search by operator or amount…',
    'عرض واحد': 'One offer',
    'عرضان': 'Two offers',
    '{n} عروض': '{n} offers',
    '{n} عرضًا': '{n} offers',
    '{n} عرض': '{n} offers',
    'الدول: {n}': 'Countries: {n}',
    'العروض: {n}': 'Offers: {n}',
    'كل الدول': 'All countries',
    'كل الشبكات': 'All operators',
    'اختر الشبكة': 'Choose the operator',
    'اختر القيمة': 'Choose the amount',
    'اختر القيمة أولًا.': 'Choose an amount first.',
    'اكتب رقم الهاتف أولًا.': 'Enter the phone number first.',
    'رقم الهاتف غير صحيح لهذه الدولة. اكتبه مع مفتاح الدولة، أرقامًا فقط.':
      'This number is not valid for this country. Enter it with the country code, digits only.',
    'اكتب الرقم مع مفتاح الدولة، أرقامًا فقط. تأكّد أن الرقم تابع لهذه الشبكة؛ الشحن لا يُسترجع بعد وصوله.':
      'Enter the number with the country code, digits only. Make sure it belongs to this operator: a delivered top-up cannot be refunded.',
    'بطاقة برمز: يصلك الرمز بعد تأكيد الدفع، ولا حاجة لرقم هاتف.':
      'PIN card: you receive the code once the payment is confirmed; no phone number is needed.',
  },
};

export default dict;
