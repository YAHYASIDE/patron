-- قرار المالك (17 ديسمبر 2026): المتجر لموريتانيا وحدها مؤقتًا، والدفع بالأوقية فقط.
-- بيانات فقط، ولا يُحذف شيء: كل دولة أو وسيلة دفع تعود من لوحة الإدارة بزر واحد.

-- 1) تجميد كل الدول ما عدا موريتانيا (منها مالي). الخادم لا يقبل بعدها إلا عملات الدول المفعّلة.
UPDATE "market_countries" SET "enabled" = false, "updatedAt" = NOW()
WHERE "code" <> 'MR' AND "enabled" = true;

UPDATE "market_countries" SET "enabled" = true, "updatedAt" = NOW()
WHERE "code" = 'MR' AND "enabled" = false;

-- 2) وسائل موريتانيا المتفق عليها فقط: بنكيلي، مصرفي، السداد، كليك.
--    تُوقف BIM Bank وNita وOrange Money دون مسح أرقامها. رقم Orange Money المسجّل
--    (74646158) لا يبدأ ببادئة موريتانية (2 أو 3 أو 4)، فلا يُعرض حتى يؤكد المالك الرقم.
--    ويصحَّح اسم «Klic» إلى «Click» كما في تطبيق البنك الوطني الموريتاني.
UPDATE "system_settings"
SET "value" = (
      SELECT jsonb_agg(
               CASE
                 WHEN a->>'id' IN ('bimbank', 'nita', 'orangemoney') THEN jsonb_set(a, '{enabled}', 'false'::jsonb)
                 WHEN a->>'id' = 'klic' AND a->>'method' = 'Klic' THEN jsonb_set(a, '{method}', '"Click"'::jsonb)
                 ELSE a
               END
               ORDER BY t.ord)
      FROM jsonb_array_elements("value") WITH ORDINALITY AS t(a, ord)
    ),
    "updatedAt" = NOW()
WHERE "key" = 'payments.manual_accounts'
  AND jsonb_typeof("value") = 'array'
  AND jsonb_array_length("value") > 0;
