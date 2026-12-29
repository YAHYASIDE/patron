-- التحقق بخطوتين (TOTP) الاختياري لحسابات الموظفين والمالك: إضافة فقط.
-- بصمات الرموز الاحتياطية (sha256)، وآخر خطوة TOTP قُبلت لمنع إعادة استعمال الرمز نفسه.
ALTER TABLE "users" ADD COLUMN "twoFaBackupHashes" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "users" ADD COLUMN "twoFaLastStep" INTEGER;
