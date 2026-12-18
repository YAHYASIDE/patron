import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import { join } from 'path';
import { PrismaService } from '../../src/common/prisma/prisma.service';

/**
 * نسخة الإيصالات والصور على خادم 512MB (ذاكرة JavaScript في الإنتاج نحو 320MB). يملأ الاختبار جدول
 * uploads بـ 36 صورة من 4MB (أقصى حجم مسموح، بايتات عشوائية لا تنضغط): 144MB من الصور، ونحو 150MB
 * في الملف المضغوط المشفّر. ثم يصدّر النسخة ويفحصها ويستعيدها في عملية حدّ ذاكرة JavaScript فيها
 * 128MB، أي أقل من الملف. قراءة الجدول كاملًا أو بناء الملف نصًا واحدًا تتجاوز ذلك؛ الصور تُقرأ في
 * دفعات لا تتجاوز 4MB وتُكتب قطعًا، والاستعادة تفكّ نص كل صورة قطعة قطعة، فلا يكون في الذاكرة إلا صورة
 * أو اثنتان.
 *
 * لكل مرحلة حدّان مذكوران أدناه: ما بقي حيًّا بعد جمع المهملات (peakLive، لا يتأثر بتوقيت الجامع)، وأعلى
 * ما رُصد قبل الجمع (peakUsed). كلاهما heap مع Buffers، فوق ما كانت عليه العملية قبل المرحلة.
 */
const IMAGES = 36;
const IMAGE_BYTES = 4 * 1024 * 1024;
const HEAP_MB = 128;
const MB = 1024 * 1024;
/** الحدود المقيسة (5 تشغيلات متتالية) مع هامش: حيّ بعد الجمع، وأعلى رصد. */
const LIVE_BOUND_MB = { sealed: 24, verify: 24, restore: 40 } as const;
const PEAK_BOUND_MB = 80;

describe('Receipts backup memory (Postgres, 36 images of 4 MB)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });
  afterAll(() => prisma.$disconnect());

  it('exports, checks and restores 144 MB of images with memory bounded far below the file size', async () => {
    for (let i = 0; i < IMAGES; i++) {
      // صورة JPEG كما يقبلها الرفع (أول بايتاتها FF D8 FF)، والباقي عشوائي لا ينضغط
      const data = randomBytes(IMAGE_BYTES);
      data.set([0xff, 0xd8, 0xff]);
      await prisma.upload.create({ data: { kind: 'payment_proof', mime: 'image/jpeg', size: data.length, data } });
    }

    const child = spawnSync(
      process.execPath,
      ['--expose-gc', `--max-old-space-size=${HEAP_MB}`, '-r', 'ts-node/register/transpile-only', join(__dirname, 'backup-uploads-memory.child.ts')],
      { cwd: join(__dirname, '..', '..'), env: process.env, encoding: 'utf8', timeout: 240_000 },
    );
    expect(child.stderr).toBe('');
    expect(child.status).toBe(0);
    type Phase = { baseUsed: number; peakUsed: number; peakLive: number; baseRss: number; peakRss: number; ms: number; bytes?: number };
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
        `(+${mb(p.peakUsed - p.baseUsed)}), live +${mb(p.peakLive - p.baseUsed)} MB, rss ${mb(p.baseRss)} → ${mb(p.peakRss)} MB, ${p.ms} ms\n`,
      );
    }

    expect(out.sealed.counts).toEqual({ upload: IMAGES });
    // الملف المشفّر أكبر من كل ذاكرة JavaScript المسموحة للعملية
    expect(out.sealed.bytes).toBeGreaterThan(HEAP_MB * MB);
    expect(out.verify).toMatchObject({ ok: true, kind: 'uploads', counts: { upload: IMAGES } });
    expect(out.restore).toMatchObject({ total: IMAGES, inserted: IMAGES, same: true });
    // كل مرحلة تحمل صورة أو اثنتين، لا الجدول: الحيّ بعد الجمع تحت حدّه، وأعلى رصد تحت PEAK_BOUND_MB
    const over: string[] = [];
    for (const name of ['sealed', 'verify', 'restore'] as const) {
      const live = (out[name].peakLive - out[name].baseUsed) / MB;
      const peak = (out[name].peakUsed - out[name].baseUsed) / MB;
      if (live >= LIVE_BOUND_MB[name]) over.push(`${name}: live +${live.toFixed(1)} MB ≥ ${LIVE_BOUND_MB[name]} MB`);
      if (peak >= PEAK_BOUND_MB) over.push(`${name}: peak +${peak.toFixed(1)} MB ≥ ${PEAK_BOUND_MB} MB`);
    }
    expect(over).toEqual([]);
  }, 300_000);
});
