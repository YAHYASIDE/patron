-- صلاحية مستقلة لقراءة رموز دخول الزبائن المعلّقة وإرسالها (كانت users.write).
-- لا تُمنح لأي دور: المالك (super_admin) يملكها تلقائيًا، ويمنحها لموظف موثوق من صفحة الأدوار إن شاء.
INSERT INTO "permissions" ("id", "key", "module", "description") VALUES
  (gen_random_uuid(), 'verifications.relay', 'users', 'Read customers'' pending sign-in codes to relay them (owner by default)')
ON CONFLICT ("key") DO NOTHING;
