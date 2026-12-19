import { Prisma } from '@prisma/client';

/**
 * «تحويل يدوي قيد المراجعة» بتعريف واحد لكل المسارات: أبلغ الزبون عنه (AUTHORIZED)، أو أرفق
 * إيصاله وهو ما زال INITIATED لم يُرسل المرجع بعد. في الحالين ربما خرج المال فعلًا، فلا دفع
 * ثانٍ من المحفظة ولا إلغاء للطلب قبل أن يحسمه الموظف. شرط SQL على جدول payments باسم `p`.
 */
export const TRANSFER_UNDER_REVIEW_SQL = Prisma.sql`p."gateway" = 'MANUAL' AND (
  p."status" = 'AUTHORIZED'
  OR (p."status" = 'INITIATED' AND EXISTS (
    SELECT 1 FROM "uploads" u WHERE u."paymentId" = p."id" AND u."kind" = 'payment_proof'
  ))
)`;

/** هل لهذا الطلب تحويل يدوي قيد المراجعة؟ يُستدعى داخل المعاملة بعد قفل الطلب. */
export async function transferUnderReview(tx: Prisma.TransactionClient, orderId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT p."id" FROM "payments" p
    WHERE p."orderId" = ${orderId}::uuid AND ${TRANSFER_UNDER_REVIEW_SQL}
    LIMIT 1`;
  return rows.length > 0;
}
