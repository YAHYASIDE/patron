-- قاعدة المالك (19 ديسمبر 2026): «لا تفعّل المنتجات التي تتطلب كلمات المرور أو رموز الدخول». استيراد الشحن من
-- المورّدين أضاف علامات تطلب من الزبون بريد حسابه وكلمة مروره (bf-…-login) ومنتجاتها ظاهرة.
-- بيانات فقط، ولا يُحذف شيء: كل منتج لعبته تطلب كلمة مرور أو رمز دخول يُخفى بعلامة ownerHidden (فلا تُظهره
-- مزامنة المورّدين ولا وضع التجربة)، وتُخفى اللعبة نفسها. القاعدة نفسها في الكود: requiresSecretLogin
-- (src/modules/providers/sensitive-inputs.ts): حقل نوعه password، أو مفتاحه أو اسمه يدل على كلمة مرور أو رمز
-- دخول أو تحقق. معرّف خادم معلّم sensitive وحده ليس كلمة مرور فلا يُحجب.

-- 1) المنتجات
UPDATE "products" p
SET "isActive" = false,
    "metadata" = COALESCE(p."metadata", '{}'::jsonb) || '{"ownerHidden": true}'::jsonb,
    "updatedAt" = NOW()
FROM "games" g
WHERE p."gameId" = g."id"
  AND p."deletedAt" IS NULL
  AND (p."isActive" = true OR NOT (COALESCE(p."metadata", '{}'::jsonb) ? 'ownerHidden'))
  AND jsonb_typeof(g."inputSchema") = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(g."inputSchema") f
    WHERE jsonb_typeof(f) = 'object' AND (
      f->>'type' = 'password'
      OR EXISTS (
        SELECT 1 FROM unnest(ARRAY[f->>'key', f->>'label', f->>'labelAr', f->>'labelEn']) AS t(v)
        WHERE t.v ~* 'pass(?:word|wd|code|phrase)|mot\s*de\s*passe|(?<![a-z])(?:pwd|otp|2fa|mfa)(?![a-z])|one[\s_-]?time|two[\s_-]?factor|(?:log[\s_-]?in|sign[\s_-]?in|auth|verification|verify|security|access|sms|backup)[\s_-]?(?:code|pin)|كلمة\s*(?:ال)?(?:مرور|سر)|رمز\s*(?:ال)?(?:تحقق|دخول|تأكيد)'
      )
    )
  );

-- 2) ألعابها (صفحة علامة بلا منتج يُباع)
UPDATE "games" g
SET "isActive" = false, "updatedAt" = NOW()
WHERE g."isActive" = true
  AND jsonb_typeof(g."inputSchema") = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(g."inputSchema") f
    WHERE jsonb_typeof(f) = 'object' AND (
      f->>'type' = 'password'
      OR EXISTS (
        SELECT 1 FROM unnest(ARRAY[f->>'key', f->>'label', f->>'labelAr', f->>'labelEn']) AS t(v)
        WHERE t.v ~* 'pass(?:word|wd|code|phrase)|mot\s*de\s*passe|(?<![a-z])(?:pwd|otp|2fa|mfa)(?![a-z])|one[\s_-]?time|two[\s_-]?factor|(?:log[\s_-]?in|sign[\s_-]?in|auth|verification|verify|security|access|sms|backup)[\s_-]?(?:code|pin)|كلمة\s*(?:ال)?(?:مرور|سر)|رمز\s*(?:ال)?(?:تحقق|دخول|تأكيد)'
      )
    )
  );
