/**
 * يكمّل محاكاة Prisma لمحرّك المورّدين بما يحتاجه طلب الشراء المفتوح (الأمر 002): نية شراء تُكتب قبل
 * الإرسال تحت قفل الطلب (إعادة قراءة البند)، وسطر provider_calls له معرّف، وإغلاقه بالنتيجة، والأكواد
 * المحجوزة. يُستدعى بعد بناء المحاكاة؛ ما يضبطه الاختبار بعده يتقدّم عليه.
 */
export function supplierOrderMocks<T extends Record<string, any>>(prisma: T): T {
  let n = 0;
  const head = prisma.orderItem.findUnique.getMockImplementation?.();
  prisma.orderItem.findUnique.mockImplementation(async (args: { where?: unknown; select?: Record<string, unknown> } | undefined) => {
    // إعادة قراءة البند قبل نية الشراء: ما زال «قيد المعالجة» ومحجوزًا بالمحاولة نفسها
    if (args?.select?.attemptCount) {
      const current = await prisma.orderItem.findUniqueOrThrow.getMockImplementation()?.({ where: args.where });
      return { status: 'PROCESSING', attemptCount: current?.attemptCount ?? 1, order: { status: 'PAID' } };
    }
    // تبنّي طلب قديم تحت القفل: البند ما زال «قيد المعالجة»
    if (args?.select?.status && !args.select.orderId) return { status: 'PROCESSING' };
    return head ? head(args) : { orderId: 'o-1' };
  });
  // إعادة الإرسال عند المسوّي تقرأ حالة الطلب
  const db = prisma as Record<string, any>;
  db.order ??= {};
  db.order.findUnique ??= jest.fn().mockResolvedValue({ status: 'PAID' });
  prisma.providerCall.create.mockImplementation(() => Promise.resolve({ id: `call-${++n}` }));
  (prisma.providerCall as Record<string, unknown>).findUnique ??= jest.fn().mockResolvedValue(null);
  (prisma.providerCall as Record<string, unknown>).updateMany ??= jest.fn().mockResolvedValue({ count: 1 });
  (prisma.providerCall as Record<string, unknown>).update ??= jest.fn().mockResolvedValue({ checks: 1, notFoundCount: 1 });
  // التنبيهات «مرة واحدة»: لا تنبيه سابق بالمفتاح نفسه
  db.staffNotification ??= { findUnique: jest.fn().mockResolvedValue(null), updateMany: jest.fn().mockResolvedValue({ count: 0 }) };
  (prisma as Record<string, unknown>).supplierHeldResult ??= { createMany: jest.fn().mockResolvedValue({ count: 1 }) };
  return prisma;
}

/** ما حُدِّث به سطر الطلب المفتوح (النتيجة بعد الإرسال)، بالترتيب. */
export const callUpdates = (prisma: { providerCall: { updateMany: jest.Mock } }) =>
  prisma.providerCall.updateMany.mock.calls.map(([a]: [{ where: unknown; data: Record<string, unknown> }]) => a);
