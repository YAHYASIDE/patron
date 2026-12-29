-- طلب المالك (18 ديسمبر 2026): المتجر قيد التجربة قبل طرحه، ويريد أن تظهر كل منتجات الموردين بلا استثناء.
-- بيانات فقط: يُفعَّل «وضع التجربة: إظهار كل منتجات الموردين» (store.trial_show_all). يُطفأ من إعدادات
-- لوحة الإدارة قبل الطرح، فيُخفى ما أظهره (ما أُضيف من GamesDrop أثناءه يبقى ظاهرًا كالعادة).
-- إن وُجد الإعداد من قبل فلا يُغيَّر (قرار المالك يبقى).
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

-- إخفاء المالك القديم: قبل هذا الترحيل لم يكن الإخفاء اليدوي يمحو علامة المسودة (gamesdropDraft) ولا علامة
-- المفتاح المخفي آليًا (keyPruned)، فقد يبدو منتج أخفاه المالك بيده «مخفيًا آليًا» فيُظهره وضع التجربة.
-- كل منتج مخفي عليه إحداهما وكان آخر تغيير يدوي لظهوره (سجل التدقيق) إخفاءً يُعلَّم ownerHidden فلا يظهر أبدًا.
UPDATE "products" p
SET "metadata" = COALESCE(p."metadata", '{}'::jsonb) || '{"ownerHidden": true}'::jsonb, "updatedAt" = NOW()
WHERE p."isActive" = false
  AND p."deletedAt" IS NULL
  AND COALESCE(p."metadata", '{}'::jsonb) ?| ARRAY['gamesdropDraft', 'keyPruned']
  AND (
    SELECT (a."after"->>'isActive') = 'false'
    FROM "audit_logs" a
    WHERE a."entityType" = 'Product' AND a."entityId" = p."id"::text AND a."action" = 'catalog.product.update'
      AND (a."before"->>'isActive') IS DISTINCT FROM (a."after"->>'isActive')
    ORDER BY a."createdAt" DESC
    LIMIT 1
  ) IS TRUE;
