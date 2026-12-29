-- طلب المالك (19 ديسمبر 2026): إيقاف Orange Money موريتانيا مؤقتًا حتى يتحقق من رقم الاستقبال.
-- يغيّر علامة enabled فقط؛ الرقم يبقى كما هو، والمالك يعيد التفعيل من لوحة «وسائل الدفع».
UPDATE "system_settings"
SET "value" = (
      SELECT jsonb_agg(
               CASE WHEN a->>'id' = 'orangemoney' THEN a || '{"enabled": false}'::jsonb ELSE a END
               ORDER BY i)
      FROM jsonb_array_elements("value") WITH ORDINALITY AS t(a, i)
    ),
    "updatedAt" = NOW()
WHERE "key" = 'payments.manual_accounts'
  AND jsonb_typeof("value") = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements("value") a WHERE a->>'id' = 'orangemoney' AND COALESCE((a->>'enabled')::boolean, true));
