import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * التسليم المؤجَّل (قرار المالك، 19 ديسمبر 2026): منتج له رابط مفعّل عند مورّد نشط سليم، لكن لا يملك أي مورّد له
 * رصيدًا يكفي الآن، يبقى ظاهرًا ويُشترى «تسليمًا مؤجَّلًا»: يُدفع من المحفظة أو بالتحويل فقط، ولا يُرسل إلى أي مورّد
 * قبل أن يُشحن رصيده، ويُسلَّم خلال المهلة وإلا يعود ثمنه إلى محفظة الزبون تلقائيًا مرة واحدة.
 *
 * هنا: الإعداد (systemSetting، يعدّله المالك مع سجل تدقيق) وحدود المخاطرة (عدد البنود المفتوحة وقيمتها)، وبوابة عامة
 * واحدة للكتالوج («هل يُقبل تأجيل جديد الآن؟»)، فلا تختلف بين زبون وآخر ولا تُكسر ذاكرة الكتالوج العامة.
 */
export const DEFERRED_KEY = 'orders.deferred_delivery';

export interface DeferredSettings {
  /** يُباع المنتج غير المموّل تسليمًا مؤجَّلًا؛ مطفأ = «غير متوفر حاليًا» كما قبل. */
  enabled: boolean;
  /** المهلة من الدفع حتى الاسترجاع التلقائي (بالدقائق). */
  timeoutMinutes: number;
  /** أقصى عدد بنود مؤجَّلة مفتوحة معًا. */
  maxOpenItems: number;
  /** أقصى قيمة بنود مؤجَّلة مفتوحة معًا (بالدولار، بسعر البيع). */
  maxOpenValueUsd: number;
}

export const DEFERRED_DEFAULTS: DeferredSettings = { enabled: true, timeoutMinutes: 60, maxOpenItems: 20, maxOpenValueUsd: 300 };

/** حدود معقولة لكل إعداد: لا مهلة أقصر من 10 دقائق ولا أطول من يومين. */
const LIMITS = {
  timeoutMinutes: [10, 2_880],
  maxOpenItems: [0, 1_000],
  maxOpenValueUsd: [0, 100_000],
} as const;

const clampNum = (v: unknown, [min, max]: readonly [number, number], fallback: number) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/** الإعداد المحفوظ (أو المُرسل) بعد التحقق؛ ما غاب أو فسد يأخذ القيمة الافتراضية. */
export function readDeferred(value: unknown): DeferredSettings {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : DEFERRED_DEFAULTS.enabled,
    timeoutMinutes: clampNum(v.timeoutMinutes, LIMITS.timeoutMinutes, DEFERRED_DEFAULTS.timeoutMinutes),
    maxOpenItems: clampNum(v.maxOpenItems, LIMITS.maxOpenItems, DEFERRED_DEFAULTS.maxOpenItems),
    maxOpenValueUsd: clampNum(v.maxOpenValueUsd, LIMITS.maxOpenValueUsd, DEFERRED_DEFAULTS.maxOpenValueUsd),
  };
}

/** ما هو مفتوح الآن من البنود المؤجَّلة: عددها وقيمتها بالدولار. */
export interface DeferredLoad {
  items: number;
  valueUsd: number;
  /**
   * منها: بنود بيعت فورية (كان للمورّد رصيد عند التسعير) ثم أوقفها المحرّك لنفاد الرصيد عند الشراء. تُحسب في الحدّين
   * عن قصد: هي مال زبائن ينتظر الرصيد مثل غيرها، والحدّان يقيسان ما ينتظر فعلًا. تُعرض منفصلة في اللوحة.
   */
  pausedItems?: number;
}

export type DeferredRefusal = 'disabled' | 'cap_items' | 'cap_value';

/** رسالة الزبون حين لا يُقبل تأجيل جديد (المتجر يترجمها بالرمز). */
export const DEFERRED_REFUSAL_AR: Record<DeferredRefusal, string> = {
  disabled: 'هذا المنتج غير متوفر حاليًا',
  cap_items: 'هذا المنتج غير متوفر حاليًا: طلبات كثيرة تنتظر التجهيز، جرّب بعد قليل',
  cap_value: 'هذا المنتج غير متوفر حاليًا: طلبات كثيرة تنتظر التجهيز، جرّب بعد قليل',
};

/**
 * هل يُقبل تأجيل جديد بإضافة `add` إلى المفتوح؟ null = نعم، وإلا السبب. الحدّان شاملان: 20 بندًا تعني أن البند
 * العشرين يُقبل والحادي والعشرين لا.
 */
export function admits(settings: DeferredSettings, load: DeferredLoad, add: DeferredLoad = { items: 0, valueUsd: 0 }): DeferredRefusal | null {
  if (!settings.enabled) return 'disabled';
  if (add.items === 0) {
    // بوابة الكتالوج: مفتوحة ما دام في الحدّين متسع
    if (load.items >= settings.maxOpenItems) return 'cap_items';
    if (load.valueUsd >= settings.maxOpenValueUsd) return 'cap_value';
    return null;
  }
  if (load.items + add.items > settings.maxOpenItems) return 'cap_items';
  if (load.valueUsd + add.valueUsd > settings.maxOpenValueUsd + 1e-9) return 'cap_value';
  return null;
}

/** حالات طلب ما زال بنده المؤجَّل مفتوحًا (لم يُدفع بعد، أو دُفع ولم يُسلَّم). */
export const OPEN_ORDER_STATUSES = ['PENDING_PAYMENT', 'PAID', 'PROCESSING', 'PARTIALLY_COMPLETED', 'FAILED'] as const;

/**
 * البنود المؤجَّلة المفتوحة: لم تُرسل إلى مورّد بعد (PENDING)، بيعت مؤجَّلة أو أوقفها المحرّك بانتظار الرصيد، ولم
 * يُسترجع ثمنها. القيمة بسعر البيع بالدولار (سعر البند ÷ سعر صرف الطلب). استعلام تجميعي واحد.
 */
export async function openDeferredLoad(prisma: Pick<PrismaService, '$queryRaw'>): Promise<DeferredLoad> {
  const rows = await prisma.$queryRaw<Array<{ items: number; value: Prisma.Decimal | null; paused: number }>>`
    SELECT count(*)::int AS items, COALESCE(sum(i."lineTotal" / NULLIF(o."fxRate", 0)), 0) AS value,
      count(*) FILTER (WHERE NOT i.deferred)::int AS paused
    FROM order_items i JOIN orders o ON o.id = i."orderId"
    WHERE i.status = 'PENDING' AND (i.deferred OR i."awaitingBalanceAt" IS NOT NULL) AND i."deferredRefundId" IS NULL
      AND o.status::text IN (${Prisma.join([...OPEN_ORDER_STATUSES])})`;
  return { items: Number(rows[0]?.items ?? 0), valueUsd: Number(rows[0]?.value ?? 0), pausedItems: Number(rows[0]?.paused ?? 0) };
}

export async function loadDeferredSettings(prisma: Pick<PrismaService, 'systemSetting'>): Promise<DeferredSettings> {
  const row = await prisma.systemSetting.findUnique({ where: { key: DEFERRED_KEY } });
  return readDeferred(row?.value);
}

/** بوابة الكتالوج تُقرأ مرة كل 15 ثانية على الأكثر: قراءة واحدة للإعداد واستعلام تجميعي واحد. */
const GATE_MS = 15_000;
let gateCache: { open: boolean; timeoutMinutes: number; until: number } | null = null;

/** يُفرغ الذاكرة (بعد تعديل الإعداد، وفي الاختبارات). */
export function resetDeferredGate() {
  gateCache = null;
}

/**
 * هل يُعرض المنتج غير المموّل «يُسلَّم خلال ساعة» الآن؟ عام لكل الزبائن. خطأ في القراءة = مغلقة (السلوك القديم:
 * «غير متوفر حاليًا»)، فلا يُعرض للبيع ما قد يرفضه عرض السعر.
 */
export async function deferredGateOpen(prisma: Pick<PrismaService, 'systemSetting' | '$queryRaw'>): Promise<boolean> {
  return (await deferredGate(prisma)).open;
}

/** البوابة ومهلة التسليم المعلنة للزبون («يُسلَّم خلال ساعة» يتبع المهلة التي ضبطها المالك). */
export async function deferredGate(prisma: Pick<PrismaService, 'systemSetting' | '$queryRaw'>): Promise<{ open: boolean; timeoutMinutes: number }> {
  if (gateCache && gateCache.until > Date.now()) return { open: gateCache.open, timeoutMinutes: gateCache.timeoutMinutes };
  let open = false;
  let timeoutMinutes = DEFERRED_DEFAULTS.timeoutMinutes;
  try {
    const settings = await loadDeferredSettings(prisma);
    timeoutMinutes = settings.timeoutMinutes;
    open = settings.enabled && admits(settings, await openDeferredLoad(prisma)) === null;
  } catch {
    open = false;
  }
  gateCache = { open, timeoutMinutes, until: Date.now() + GATE_MS };
  return { open, timeoutMinutes };
}

/** آخر موعد للتسليم: وقت الدفع + المهلة. */
export function deferredDeadline(paidAt: Date, settings: Pick<DeferredSettings, 'timeoutMinutes'>): Date {
  return new Date(paidAt.getTime() + settings.timeoutMinutes * 60_000);
}

/** سبب الاسترجاع التلقائي كما يُحفظ في الاسترجاع (ويتعرّف به إشعار الزبون). */
export const DEFERRED_REFUND_REASON = 'تسليم مؤجَّل: لم يُشحن رصيد المورّد خلال المهلة، فعاد المبلغ إلى المحفظة تلقائيًا';
