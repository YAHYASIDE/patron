import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { UNCONFIRMED_REF_PREFIX } from './adapters/provider-adapter.interface';

/**
 * طلب الشراء المفتوح عند المورّد (أمر المالك 002، P0-1).
 *
 * قبل أي إرسال إلى المورّد يُكتب في provider_calls سطرٌ بعلامة `openOrder` ويُثبَّت في معاملته وحده
 * (نية الشراء، responseBody فارغ). يبقى مفتوحًا بعد القبول أو المهلة حتى يُحسم: تسليم، أو رفض صريح، أو
 * تأكيد المورّد عدم التنفيذ، أو إغلاق الموظف. الفهرس الفريد الجزئي `provider_calls_one_open_per_item`
 * يمنع على مستوى القاعدة وجود طلبين مفتوحين للبند نفسه عند أي مورّد. ما دام مفتوحًا: لا شراء من مورّد
 * آخر، ولا تسليم يدوي ولا من المخزون، ولا استرجاع كامل.
 */
export const OPEN_ORDER_INDEX = 'provider_calls_one_open_per_item';

/** حسم الموظف «نفّذه المورّد وسلّمتُه يدويًا»: سطر status بهذا الرمز، لا يجدّد مفتاح المورّد. */
export const STAFF_DELIVERED_CODE = 'supplier_order_closed_staff_delivered';

/**
 * سطر الشراء نفسه بعد «سلّم يدويًا وأغلق طلب المورّد»: نفّذ المورّد الطلب (أكواد ناقصة أو عالقة) وسلّم الموظف.
 * يميّزه عن «المورّد أكّد عدم التنفيذ» (errorCode فارغ): بقاء طلبه نفسه «قيد التنفيذ» بمرجعه ليس شراءً ثانيًا،
 * أمّا بعد تأكيد عدم التنفيذ فهو تنبيه عاجل. يبقى ضمن صرف اليوم (ProviderEngine.spentToday) كما كان قبل الوسم.
 */
export const CLOSED_STAFF_DELIVERED_CODE = 'closed_staff_delivered';

/** «غير موجود» حرّر الطلب: الشراء التالي عند المورّد نفسه فقط ما دام تحت المراقبة. */
export const RELEASED_CODE = 'order_not_found';
/** حرّر الموظف الحصر بعد «غير موجود» (يبقى الطلب تحت المراقبة، ويبقى خارج صرف اليوم). */
export const RELEASE_UNPINNED_CODE = 'order_not_found_unpinned';
/** مدة مراقبة طلب أُغلق دون أن يثبت أن المورّد لم ينفّذه. */
export const CLOSED_WATCH_MS = 72 * 3_600_000;

/** نهاية مراقبة طلب يُغلق الآن. */
export const watchUntilFromNow = () => new Date(Date.now() + CLOSED_WATCH_MS);

/**
 * آخر طلب لهذا البند حرّره «غير موجود» وما زال تحت المراقبة: الشراء التالي عند مورّده فقط (بالمفتاح نفسه).
 */
export async function findReleasedOrder(db: Db, orderItemId: string): Promise<{ id: string; providerId: string } | null> {
  return db.providerCall.findFirst({
    where: { orderItemId, endpoint: 'fulfil', openOrder: false, errorCode: RELEASED_CODE, watchUntil: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, providerId: true },
  });
}

export interface OpenSupplierOrder {
  /** سطر provider_calls الذي يمثّل الطلب المفتوح. */
  id: string;
  providerId: string;
  /** المفتاح الذي أُرسل (أو سيُرسل) به الطلب، ليعيد المورّد الطلب نفسه بدل شراء ثانٍ. */
  key: string | null;
  /** مرجع المورّد كما سُجّل (order_id / txn_id)، أو null إن لم يصل ردّ بعد (نية لم يُعرف ما بعدها). */
  ref: string | null;
  /**
   * عرض المورّد الذي أُرسل به الطلب (requestBody.sku). إعادة الإرسال تحمله هو لا ربط المنتج الحالي: إن غيّر
   * المالك أو «ربط العروض الأرخص» عرض المنتج عند المورّد نفسه أثناء الانتظار، فالمفتاح نفسه بعرض آخر قد
   * يُنشئ عند المورّد طلبًا ثانيًا. null لسطر قديم بلا هذا الحقل.
   */
  sku: string | null;
  /** حدّ سعر القطعة الذي أُرسل به الطلب (requestBody.maxUnitCost)، فتُعاد بالحدّ نفسه. null لسطر قديم. */
  maxUnitCost: number | null;
  createdAt: Date;
  checks: number;
  notFoundCount: number;
  /** سطر كتبه الكود السابق (قبل علامة openOrder): مفتوح بقاعدة «آخر سطر شراء ناجح». */
  legacy: boolean;
}

type Db = Pick<Prisma.TransactionClient, 'providerCall'>;

const OPEN_SELECT = {
  id: true, providerId: true, endpoint: true, success: true, idempotencyKey: true, requestBody: true, responseBody: true,
  createdAt: true, checks: true, notFoundCount: true, openOrder: true, tracked: true, errorCode: true,
} as const;

/**
 * الطلب المفتوح لهذا البند إن وُجد. أولًا العلامة الصريحة، ثم (لسطور كتبها الكود السابق أثناء النشر)
 * القاعدة القديمة: آخر سطر للبند شراءٌ قَبِله المورّد ولم يُسجَّل بعده حسم.
 */
export async function findOpenSupplierOrder(db: Db, orderItemId: string): Promise<OpenSupplierOrder | null> {
  const open = await db.providerCall.findFirst({ where: { orderItemId, openOrder: true }, select: OPEN_SELECT });
  if (open) return toOpen(open, false);
  const last = await db.providerCall.findFirst({
    where: { orderItemId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: OPEN_SELECT,
  });
  // القاعدة القديمة لسطور الكود السابق فقط: سطرٌ كتبه المحرّك الجديد وأُغلق (تسليم، تحرير «غير موجود»)
  // لا يُعاد فتحه بها، ولا سطر يحمل رمز حسم
  if (!last || last.endpoint !== 'fulfil' || !last.success || last.tracked || last.errorCode) return null;
  return toOpen(last, true);
}

function toOpen(row: {
  id: string; providerId: string; idempotencyKey: string | null; requestBody: Prisma.JsonValue; responseBody: Prisma.JsonValue;
  createdAt: Date; checks: number; notFoundCount: number;
}, legacy: boolean): OpenSupplierOrder {
  const body = row.requestBody as { idempotencyKey?: unknown; sku?: unknown; maxUnitCost?: unknown } | null;
  const sent = body?.idempotencyKey;
  let key = row.idempotencyKey ?? (typeof sent === 'string' ? sent : null);
  const ref = refOf(row.responseBody);
  // طلب «غير مؤكد»: يُعاد بالمرجع المحفوظ كما كتبه المحوّل (قد يحمل وقت الإرسال الأول `~t<ms>`)، فلا
  // يُعامل كإرسال أول وتبقى مهلة إعادة الإرسال محسوبة من الطلب الأصلي
  if (key && ref?.startsWith(UNCONFIRMED_REF_PREFIX)) {
    const stored = ref.slice(UNCONFIRMED_REF_PREFIX.length);
    if (stored.startsWith(`${key}~t`)) key = stored;
  }
  return {
    id: row.id,
    providerId: row.providerId,
    key,
    ref,
    sku: typeof body?.sku === 'string' && body.sku ? body.sku : null,
    maxUnitCost: typeof body?.maxUnitCost === 'number' && body.maxUnitCost > 0 ? body.maxUnitCost : null,
    createdAt: row.createdAt,
    checks: row.checks,
    notFoundCount: row.notFoundCount,
    legacy,
  };
}

/** مرجع المورّد المحفوظ في ردّه (كل محوّل يسمّيه باسمه). */
export function refOf(body: Prisma.JsonValue | null | undefined): string | null {
  const b = body as { order_id?: unknown; txn_id?: unknown } | null | undefined;
  const ref = b?.order_id ?? b?.txn_id;
  return ref === undefined || ref === null || ref === '' ? null : String(ref);
}

/** هل ما زال مصير الطلب مجهولًا (نية بلا ردّ، أو مهلة/5xx)؟ */
export function isUnconfirmed(open: Pick<OpenSupplierOrder, 'ref'>): boolean {
  return open.ref === null || open.ref.startsWith(UNCONFIRMED_REF_PREFIX);
}

/** مفتاح تنبيه «طلب عند المورّد لم يُحسم» للبند: يُغلق حين يُحسم الطلب بأي طريق. */
export const unresolvedNoticeKey = (orderItemId: string) => `supplier.unresolved:${orderItemId}`;

/** يغلق تنبيه «لم يُحسم» للبند (داخل معاملة الحسم أو بعدها). لا يرمي. */
export async function resolveUnresolvedNotice(db: Pick<Prisma.TransactionClient, 'staffNotification'>, orderItemId: string) {
  try {
    await db.staffNotification?.updateMany({
      where: { dedupeKey: unresolvedNoticeKey(orderItemId), resolvedAt: null },
      data: { resolvedAt: new Date() },
    });
  } catch {
    // التنبيه لا يوقف الحسم
  }
}

/** خطأ 409 الموحّد: لا تسليم يدوي ولا شراء من مورّد آخر ما دام طلب المورّد مفتوحًا. */
export function supplierOrderOpen(message?: string) {
  return new ConflictException({
    error: 'SUPPLIER_ORDER_OPEN',
    message: message ?? 'لهذا البند طلب شراء مفتوح عند المورّد لم يُحسم بعد. انتظر نتيجته، أو إن أكّد لك المورّد أنه لم ينفّذه فاضغط «المورّد أكّد عدم التنفيذ» أولًا.',
  });
}
