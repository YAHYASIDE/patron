-- طلب المالك (18 ديسمبر 2026): المتجر قيد التجربة قبل طرحه، ويريد أن تظهر كل منتجات الموردين بلا استثناء.
-- بيانات فقط: يُفعَّل «وضع التجربة: إظهار كل منتجات الموردين» (store.trial_show_all). يُطفأ من إعدادات
-- لوحة الإدارة قبل الطرح، فيعود المتجر كما كان. إن وُجد الإعداد من قبل فلا يُغيَّر (قرار المالك يبقى).
INSERT INTO "system_settings" ("key", "value", "group", "description", "isPublic", "updatedAt")
VALUES (
  'store.trial_show_all',
  '{"enabled": true, "at": "2026-12-18T00:00:00.000Z", "by": null}'::jsonb,
  'store',
  'وضع التجربة: إظهار كل منتجات الموردين (يُطفأ قبل الطرح)',
  false,
  NOW()
)
ON CONFLICT ("key") DO NOTHING;
