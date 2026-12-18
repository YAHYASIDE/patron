-- نوع النسخة في سجل النسخ: الكاملة (main) أو نسخة الإيصالات والصور (uploads). عمود جديد بقيمة
-- افتراضية فقط: كل سجل قديم يصبح main كما كان، ولا تُمسّ أي بيانات أخرى.
ALTER TABLE "backup_runs" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'main';

-- CreateIndex
CREATE INDEX "backup_runs_kind_trigger_startedAt_idx" ON "backup_runs"("kind", "trigger", "startedAt");
