-- التسليم المؤجَّل (قرار المالك، 19 ديسمبر 2026): منتج لا يملك أي مورّد له رصيدًا يكفي يُباع ويُسلَّم خلال
-- المهلة، وإلا يعود ثمنه إلى محفظة الزبون تلقائيًا مرة واحدة. أعمدة جديدة فقط (بقيم افتراضية)، وتخفيف قيد واحد.

-- AlterTable
ALTER TABLE "quote_items" ADD COLUMN "deferred" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN "deferred" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "awaitingBalanceAt" TIMESTAMP(3),
ADD COLUMN "deferredDeadline" TIMESTAMP(3),
ADD COLUMN "deferredRefundId" UUID;

-- الاسترجاع التلقائي الواحد لكل بند
-- CreateIndex
CREATE UNIQUE INDEX "order_items_deferredRefundId_key" ON "order_items"("deferredRefundId");

-- CreateIndex
CREATE INDEX "order_items_awaitingBalanceAt_idx" ON "order_items"("awaitingBalanceAt");

-- الاسترجاع الآلي لا يطلبه ولا ينفّذه موظف: يُنسب إلى النظام صراحةً (automatic)، ويبقى كل استرجاع آخر منسوبًا إلى موظف
-- AlterTable
ALTER TABLE "refunds" ADD COLUMN "automatic" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "requestedById" DROP NOT NULL;

ALTER TABLE "refunds" DROP CONSTRAINT "refunds_processed_has_actor";
ALTER TABLE "refunds"
  ADD CONSTRAINT "refunds_processed_has_actor"
  CHECK ("status" <> 'PROCESSED' OR ("processedAt" IS NOT NULL AND ("processedById" IS NOT NULL OR "automatic")));
ALTER TABLE "refunds"
  ADD CONSTRAINT "refunds_requested_has_actor"
  CHECK ("requestedById" IS NOT NULL OR "automatic");
-- الاسترجاع الآلي يعود إلى المحفظة فقط، أبدًا إلى بطاقة أو بتحويل
ALTER TABLE "refunds"
  ADD CONSTRAINT "refunds_automatic_to_wallet"
  CHECK (NOT "automatic" OR "toWallet");
