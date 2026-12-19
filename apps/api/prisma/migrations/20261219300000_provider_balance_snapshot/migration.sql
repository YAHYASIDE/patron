-- لقطة رصيد المورّد (19 ديسمبر 2026): عملة الرصيد ووقت قراءته، يكتبها فحص الصحة ويقرؤها توفّر المنتج وحارس الشراء.
-- AlterTable
ALTER TABLE "providers" ADD COLUMN     "balanceAt" TIMESTAMP(3),
ADD COLUMN     "balanceCurrency" VARCHAR(3);

