import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import { join } from 'path';
import { PrismaService } from '../../src/common/prisma/prisma.service';

/**
 * نسخة الإيصالات والصور على خادم 512MB. يملأ الاختبار جدول uploads بـ 32 صورة من 4MB (أقصى حجم
 * مسموح، بايتات عشوائية لا تنضغط): 128MB من الصور، ونحو 130MB في الملف المضغوط المشفّر. ثم يصدّر
 * النسخة ويفحصها ويستعيدها في عملية ذاكرة JavaScript فيها 64MB، أي أقل من نصف الملف. قراءة الجدول
 * كاملًا (أو بناء الملف نصًا واحدًا) تتجاوز ذلك بكثير؛ الصور تُقرأ في دفعات صغيرة (UPLOADS_PAGING:
 * 4MB في القراءة الواحدة) وتُكتب قطعًا، فلا يكون في الذاكرة إلا صورة أو اثنتان.
 */
const IMAGES = 32;
const IMAGE_BYTES = 4 * 1024 * 1024;
const HEAP_MB = 64;
const MB = 1024 * 1024;

describe('Receipts backup memory (Postgres, 32 images of 4 MB)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });
  afterAll(() => prisma.$disconnect());

  it('exports, checks and restores 128 MB of images with memory bounded far below the file size', async () => {
    for (let i = 0; i < IMAGES; i++) {
      const data = randomBytes(IMAGE_BYTES);
      await prisma.upload.create({ data: { kind: 'payment_proof', mime: 'image/jpeg', size: data.length, data } });
    }

    const child = spawnSync(
      process.execPath,
      ['--expose-gc', `--max-old-space-size=${HEAP_MB}`, '-r', 'ts-node/register/transpile-only', join(__dirname, 'backup-uploads-memory.child.ts')],
      { cwd: join(__dirname, '..', '..'), env: process.env, encoding: 'utf8', timeout: 240_000 },
    );
    expect(child.stderr).toBe('');
    expect(child.status).toBe(0);
    type Phase = { baseUsed: number; peakUsed: number; baseRss: number; peakRss: number; ms: number; bytes?: number };
    const out = JSON.parse(child.stdout.trim().split('\n').pop() ?? '{}') as {
      sealed: Phase & { bytes: number; counts: Record<string, number> };
      verify: Phase & { ok: boolean; kind: string; counts: Record<string, number> };
      restore: Phase & { total: number; inserted: number; same: boolean };
    };
    const mb = (n: number) => Math.round(n / MB);
    // يظهر في سجل الاختبار: الحجم وأعلى الذاكرة (heap + Buffers) والزمن لكل مرحلة
    for (const [name, p] of Object.entries(out)) {
      process.stdout.write(
        `uploads ${name}: ${p.bytes === undefined ? '' : `${mb(p.bytes)} MB file, `}heap+buffers ${mb(p.baseUsed)} → peak ${mb(p.peakUsed)} MB ` +
        `(+${mb(p.peakUsed - p.baseUsed)}), rss ${mb(p.baseRss)} → ${mb(p.peakRss)} MB, ${p.ms} ms\n`,
      );
    }

    expect(out.sealed.counts).toEqual({ upload: IMAGES });
    // الملف المشفّر أكبر بكثير من كل ذاكرة JavaScript المسموحة للعملية
    expect(out.sealed.bytes).toBeGreaterThan(1.5 * HEAP_MB * MB);
    expect(out.verify).toMatchObject({ ok: true, kind: 'uploads', counts: { upload: IMAGES } });
    expect(out.restore).toMatchObject({ total: IMAGES, inserted: IMAGES, same: true });
    // كل مرحلة رفعت الذاكرة بجزء صغير من الملف: صورة أو اثنتان، لا الجدول كله. الاستعادة أعلى: Prisma
    // يحوّل كل صورة إلى نص base64 في طلبه إلى المحرّك، ومهملات الصورة السابقة تُجمع متأخرة (قيس 40–60MB)
    for (const p of [out.sealed, out.verify]) expect(p.peakUsed - p.baseUsed).toBeLessThan(32 * MB);
    expect(out.restore.peakUsed - out.restore.baseUsed).toBeLessThan(96 * MB);
  }, 300_000);
});
