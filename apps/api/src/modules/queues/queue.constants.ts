/**
 * One queue per failure domain. A provider outage backing up fulfilment must
 * not stop password-reset emails from going out.
 */
export const QUEUES = {
  FULFILMENT: 'fulfilment',
  NOTIFICATIONS: 'notifications',
  MAINTENANCE: 'maintenance',
} as const;

export const JOBS = {
  // fulfilment
  FULFIL_ORDER: 'fulfil-order',
  FULFIL_ITEM: 'fulfil-item',
  POLL_ITEM: 'poll-item',
  // كل دقيقة: يسأل المورّد عن البنود التي قَبِلها ولم يسلّمها بعد
  POLL_PENDING: 'poll-pending',
  // كل دقيقة: التسليم المؤجَّل — تسليم ما كفى رصيد مورّده، واسترجاع ما انتهت مهلته إلى المحفظة
  DEFERRED_SWEEP: 'deferred-sweep',

  // notifications
  SEND_NOTIFICATION: 'send-notification',

  // maintenance
  EXPIRE_QUOTES: 'expire-quotes',
  EXPIRE_ORDERS: 'expire-orders',
  SYNC_FX: 'sync-fx',
  PROVIDER_HEALTH: 'provider-health',
  PURGE_IDEMPOTENCY: 'purge-idempotency',
  RECONCILE_WALLETS: 'reconcile-wallets',
  ROLLUP_DAILY: 'rollup-daily',
  RETENTION: 'retention',
  TABLE_SIZES: 'table-sizes',
  // كل ساعة: يفحص مساحة قاعدة البيانات إن مرّت 6 ساعات على آخر فحص، وينبّه المالك قبل الامتلاء
  DB_SIZE_CHECK: 'db-size-check',
  // كل 5 دقائق: محو بيانات دخول الزبون بعد التسليم أو الإلغاء أو الاسترجاع أو 7 أيام
  PURGE_SENSITIVE: 'purge-sensitive-inputs',
  // مرة في اليوم: فحص أسعار المورّد، رفع سعر البيع عند الغلاء ليحفظ الربح (والمجمّد سعره يتوقف عند بلوغ التكلفة سعر البيع)
  PRICE_WATCH: 'price-watch',
  BULK_CATALOG: 'bulk-catalog',
  // رصيد الهاتف للدول (Reloadly): مزامنة يومية، وبوابة الظهور بحسب الرصيد كل نصف ساعة
  INTL_AIRTIME: 'intl-airtime',
  INTL_AIRTIME_GATE: 'intl-airtime-gate',
  // بطاقات Reloadly كمورّد ثانٍ: ربط ما يطابق منتجات GamesDrop وتحديث حدّ الشراء، يوميًا
  RELOADLY_GIFTCARDS: 'reloadly-giftcards',
  // كل منتجات الشحن من Bulk Epin وFazerCards: إضافة وروابط واختفاء وأسعار، ليلًا (أول تشغيل بزر المالك فقط)
  SUPPLIER_TOPUPS: 'supplier-topups',
  // استئناف استيراد الشحن الذي قطعته إعادة تشغيل الخادم: فحص كل 10 دقائق
  SUPPLIER_TOPUPS_RESUME: 'supplier-topups-resume',
} as const;

/**
 * Defaults chosen per the failure mode:
 *  - fulfilment retries slowly and few times; each attempt may cost real money
 *  - notifications retry more, they are cheap and idempotent
 *  - failed jobs are kept for inspection; completed ones are aged out so Redis
 *    does not grow without bound
 */
export const DEFAULT_JOB_OPTS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 7 * 24 * 3_600 },
};

export const FULFILMENT_JOB_OPTS = {
  ...DEFAULT_JOB_OPTS,
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 15_000 },
};
