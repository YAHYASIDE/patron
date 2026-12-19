-- مراجعة الدفع الثانية (الأمر 002): طلب مورّد أُغلق دون أن يثبت أن المورّد لم ينفّذه («غير موجود»، إغلاق
-- الموظف، تسليم يدوي مع الإغلاق) يُراقَب حتى "watchUntil". إضافي فقط: عمود فارغ، ولا تُمسّ أي قيمة أخرى.
ALTER TABLE "provider_calls" ADD COLUMN "watchUntil" TIMESTAMP(3);

-- مراقبة الطلبات المغلقة: صفوف قليلة، والفهرس جزئي فلا يثقل الجدول
CREATE INDEX "provider_calls_watch_idx" ON "provider_calls" ("watchUntil") WHERE "watchUntil" IS NOT NULL;
