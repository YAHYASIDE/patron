-- سقف مطلق لجلسات الموظفين: 14 يومًا من الدخول مهما جُدِّدت (جلسات الزبائن بلا سقف).
ALTER TABLE "refresh_tokens" ADD COLUMN "sessionExpiresAt" TIMESTAMP(3);

-- جلسات الموظفين المفتوحة الآن تأخذ السقف من اليوم، فلا تبقى جلسة قديمة بلا نهاية.
UPDATE "refresh_tokens" rt
SET "sessionExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '14 days',
    "expiresAt" = LEAST(rt."expiresAt", CURRENT_TIMESTAMP + INTERVAL '14 days')
WHERE rt."revokedAt" IS NULL
  AND EXISTS (
    SELECT 1 FROM "user_roles" ur JOIN "roles" r ON r."id" = ur."roleId"
    WHERE ur."userId" = rt."userId" AND r."name" NOT IN ('customer', 'agent')
  );
