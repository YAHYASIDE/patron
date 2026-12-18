/* eslint-disable no-console */
/**
 * يُشغَّل في عملية منفصلة بذاكرة محدودة (backup-uploads-memory.spec.ts): نسخة الإيصالات مشفّرة بمفتاح
 * الخادم إلى ملف مؤقت كما تفعل النسخة المجدولة، ثم فحصها كما يفعل «تحقق من نسخة»، ثم حذف الصور
 * من القاعدة واستعادتها من الملف كما تفعل أداة الاستعادة. يطبع لكل مرحلة أعلى ما بلغته الذاكرة: heap
 * مع Buffers (الصور تُحمَّل في Buffers خارج الـ heap)، قبل جمع المهملات وبعده، وrss.
 *
 *   node --expose-gc --max-old-space-size=<MB> -r ts-node/register/transpile-only test/integration/backup-uploads-memory.child.ts
 */
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { BackupService } from '../../src/modules/admin-tools/backup.service';
import { BackupRunsService } from '../../src/modules/admin-tools/backup-runs.service';
import { scanBackupFile } from '../../src/modules/admin-tools/backup-scan';

const used = () => {
  const m = process.memoryUsage();
  return { used: m.heapUsed + m.external, rss: m.rss };
};

/**
 * أعلى استهلاك أثناء `work`، بعد جمع المهملات قبلها. مقياسان: `peakUsed` أعلى ما رُصد كل 5ms (يشمل
 * مهملات لم تُجمع بعد، فيكبر مع حدّ الذاكرة)، و`peakLive` أعلى ما بقي حيًّا بعد جمع المهملات قسرًا كل
 * 100ms: ما تحمله المرحلة فعلًا، ولا يتغير بحدّ الذاكرة ولا بتوقيت جامع المهملات.
 */
async function measure<T>(work: () => Promise<T>) {
  const gc = (global as { gc?: () => void }).gc ?? (() => undefined);
  gc();
  const base = used();
  let peakUsed = base.used;
  let peakRss = base.rss;
  let peakLive = base.used;
  const timer = setInterval(() => {
    const m = used();
    peakUsed = Math.max(peakUsed, m.used);
    peakRss = Math.max(peakRss, m.rss);
  }, 5);
  const live = setInterval(() => {
    gc();
    peakLive = Math.max(peakLive, used().used);
  }, 100);
  const started = Date.now();
  try {
    const result = await work();
    return { result, baseUsed: base.used, peakUsed, peakLive, baseRss: base.rss, peakRss, ms: Date.now() - started };
  } finally {
    clearInterval(timer);
    clearInterval(live);
  }
}

/** بصمة كل الصور بترتيب المعرّف، صورة صورة. */
async function digest(prisma: PrismaService) {
  const hash = createHash('sha256');
  const ids = await prisma.upload.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
  for (const { id } of ids) {
    const row = await prisma.upload.findUniqueOrThrow({ where: { id }, select: { data: true } });
    hash.update(id).update(row.data);
  }
  return hash.digest('hex');
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const key = randomBytes(32);
    const backups = new BackupService(prisma);
    // produce() يحتاج خدمة النسخ فقط؛ البقية لا تُلمس هنا
    const runs = new BackupRunsService(prisma, backups, null as never, null as never, null as never, null as never);
    const before = await digest(prisma);
    const sealed = await measure(() => runs.produce({ key }, 'uploads'));
    const artifact = sealed.result;
    try {
      const secrets = { keyHex: key.toString('hex') };
      const checked = await measure(() => scanBackupFile(artifact.path, secrets));
      await prisma.upload.deleteMany();
      const restored = await measure(() => backups.restoreUploads(artifact.path, secrets));
      const phase = (m: { baseUsed: number; peakUsed: number; peakLive: number; baseRss: number; peakRss: number; ms: number }) => ({
        baseUsed: m.baseUsed, peakUsed: m.peakUsed, peakLive: m.peakLive, baseRss: m.baseRss, peakRss: m.peakRss, ms: m.ms,
      });
      console.log(JSON.stringify({
        sealed: { ...phase(sealed), bytes: artifact.sizeBytes, counts: artifact.summary.counts },
        verify: { ...phase(checked), ok: checked.result.check.ok, kind: checked.result.check.kind, counts: checked.result.check.counts },
        restore: { ...phase(restored), total: restored.result.total, inserted: restored.result.inserted, same: (await digest(prisma)) === before },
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
