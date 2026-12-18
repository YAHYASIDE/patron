-- أمر المالك 002 (P0-1): منع الدفع المزدوج للمورّدين. إضافي فقط: أعمدة جديدة بقيم افتراضية، وجدول جديد،
-- وفهرس فريد جزئي. لا يُحذف شيء ولا تتغيّر قيمة قائمة إلا علامة «طلب مفتوح» الجديدة (انظر آخر الملف).

-- وقت آخر حجز للبند من محرّك المورّدين (حجزٌ بلا نية شراء بعده طويلًا يُحرَّر للموظف)
ALTER TABLE "order_items" ADD COLUMN "claimedAt" TIMESTAMP(3);

-- طلب شراء مفتوح عند المورّد لم يُحسم، ومحاولات حسمه
ALTER TABLE "provider_calls"
  ADD COLUMN "openOrder" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "checks" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "checkedAt" TIMESTAMP(3),
  ADD COLUMN "notFoundCount" INTEGER NOT NULL DEFAULT 0;

-- أكواد مورّد وصلت بعد حسم البند بطريق آخر: مشفّرة ومحجوزة للموظف. providerId بلا مفتاح أجنبي لأن
-- جدول المورّدين لا يدخل النسخة الاحتياطية (تُستعاد هذه الصفوف بدونه)
CREATE TABLE "supplier_held_results" (
    "id" UUID NOT NULL,
    "orderItemId" UUID NOT NULL,
    "providerId" UUID NOT NULL,
    "providerRef" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "resultType" TEXT NOT NULL,
    "valueEnc" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "revealedAt" TIMESTAMP(3),
    "revealedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_held_results_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "supplier_held_results_createdAt_idx" ON "supplier_held_results"("createdAt");
CREATE UNIQUE INDEX "supplier_held_results_orderItemId_providerRef_position_key" ON "supplier_held_results"("orderItemId", "providerRef", "position");

ALTER TABLE "supplier_held_results" ADD CONSTRAINT "supplier_held_results_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "order_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- الطلبات المفتوحة الحالية (كتبها الكود السابق): بند «قيد المعالجة» آخر سطر له شراءٌ قَبِله المورّد ولم
-- يُسجَّل بعده حسم. تُعلَّم مفتوحة بالقاعدة نفسها التي كان الكود يقرؤها (openSupplierOrder)، فتحميها
-- الضمانة الجديدة من أول لحظة. لا تُمسّ أي قيمة أخرى.
UPDATE "provider_calls" pc
SET "openOrder" = true
FROM (
  SELECT DISTINCT ON (c."orderItemId") c."id", c."endpoint", c."success"
  FROM "provider_calls" c
  JOIN "order_items" i ON i."id" = c."orderItemId"
  WHERE i."status" = 'PROCESSING'
  ORDER BY c."orderItemId", c."createdAt" DESC, c."id" DESC
) last
WHERE pc."id" = last."id" AND last."endpoint" = 'fulfil' AND last."success" = true;

-- الضمانة: طلب مفتوح واحد على الأكثر لكل بند، عند أي مورّد
CREATE UNIQUE INDEX "provider_calls_one_open_per_item" ON "provider_calls"("orderItemId") WHERE "openOrder";
