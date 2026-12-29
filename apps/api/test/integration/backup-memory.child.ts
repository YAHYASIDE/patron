/* eslint-disable no-console */
/**
 * يُشغَّل في عملية منفصلة بذاكرة محدودة (backup-memory.spec.ts). يمرّ بالمسار الذي تسلكه النسخة
 * المجدولة كاملًا: تصدير كمجرى ← ضغط ← تشفير AES-GCM ← ملف مؤقت، ثم فحص الملف كما يفعل
 * «تحقق من نسخة» (فكّ تشفير وفكّ ضغط وتحليل كمجرى). يطبع لكل مرحلة أعلى ما بلغته الذاكرة.
 *
 *   node --expose-gc --max-old-space-size=<MB> -r ts-node/register/transpile-only test/integration/backup-memory.child.ts
 */
import { randomBytes } from 'crypto';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { BackupService } from '../../src/modules/admin-tools/backup.service';
import { BackupRunsService } from '../../src/modules/admin-tools/backup-runs.service';
import { scanBackupFile } from '../../src/modules/admin-tools/backup-scan';

/** أعلى heap وrss أثناء `work`، بعد جمع المهملات قبلها. */
async function measure<T>(work: () => Promise<T>) {
  (global as { gc?: () => void }).gc?.();
  const { heapUsed: baseHeap, rss: baseRss } = process.memoryUsage();
  let peakHeap = baseHeap;
  let peakRss = baseRss;
  const timer = setInterval(() => {
    const m = process.memoryUsage();
    peakHeap = Math.max(peakHeap, m.heapUsed);
    peakRss = Math.max(peakRss, m.rss);
  }, 5);
  const started = Date.now();
  try {
    const result = await work();
    return { result, baseHeap, peakHeap, baseRss, peakRss, ms: Date.now() - started };
  } finally {
    clearInterval(timer);
  }
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const key = randomBytes(32);
    // produce() يحتاج خدمة النسخ فقط؛ البقية لا تُلمس هنا
    const runs = new BackupRunsService(prisma, new BackupService(prisma), null as never, null as never, null as never, null as never);
    const plain = await measure(() => runs.produce(null));
    await plain.result.dispose();
    const sealed = await measure(() => runs.produce({ key }));
    const artifact = sealed.result;
    try {
      const checked = await measure(() => scanBackupFile(artifact.path, { keyHex: key.toString('hex') }));
      const phase = <T>(m: Awaited<ReturnType<typeof measure<T>>>) => ({
        baseHeap: m.baseHeap, peakHeap: m.peakHeap, baseRss: m.baseRss, peakRss: m.peakRss, ms: m.ms,
      });
      console.log(JSON.stringify({
        plain: { ...phase(plain), bytes: plain.result.sizeBytes, counts: plain.result.summary.counts },
        sealed: { ...phase(sealed), bytes: artifact.sizeBytes },
        verify: { ...phase(checked), ok: checked.result.check.ok, problems: checked.result.check.problems, counts: checked.result.check.counts },
      }));
    } finally {
      await artifact.dispose();
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
