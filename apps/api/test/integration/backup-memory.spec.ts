import { spawnSync } from 'child_process';
import { join } from 'path';
import { PrismaService } from '../../src/common/prisma/prisma.service';

/**
 * الخادم في الإنتاج 512MB، والكتالوج يكبر آلاف المنتجات يوميًا. هذا الاختبار يملأ القاعدة بعشرين
 * ألف منتج (نحو 110MB من JSON) ويصدّر النسخة في عملية ذاكرة JavaScript فيها محدودة بـ HEAP_MB،
 * أي أصغر من الملف نفسه. التصدير القديم (الجدول كاملًا ثم JSON.stringify) احتاج لمثل هذا أكثر من
 * 512MB من الذاكرة؛ التصدير كمجرى يتسع ويبقى ارتفاع ذاكرته صغيرًا مهما كبر الملف.
 */
const PRODUCTS = 20_000;
/** مفاتيح ألعاب لم يرتبط بها شيء: لا تدخل النسخة، ولا تُحمَّل. */
const BULK_KEYS = 2_000;
const HEAP_MB = 80;
const META = 'و'.repeat(2500);
const MB = 1024 * 1024;

describe('Backup export memory (Postgres, 20k products)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });
  afterAll(() => prisma.$disconnect());

  it('exports the whole shop with the heap bounded far below the file size', async () => {
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    const cards = await prisma.category.create({ data: { slug: 'gift-cards', nameAr: 'بطاقات', nameEn: 'Cards' } });
    const keys = await prisma.category.create({ data: { slug: 'pc-keys', nameAr: 'مفاتيح الألعاب', nameEn: 'Game keys' } });
    const batch = 2_000;
    for (let start = 0; start < PRODUCTS + BULK_KEYS; start += batch) {
      await prisma.product.createMany({
        data: Array.from({ length: batch }, (_, j) => {
          const i = start + j;
          const bulk = i >= PRODUCTS;
          return {
            sku: bulk ? `KEY-STEAM-${i}` : `GD-${i}`,
            nameAr: `بطاقة رقم ${i}`,
            nameEn: `Card ${i}`,
            type: 'GIFT_CARD' as const,
            delivery: 'AUTO_PROVIDER' as const,
            costPrice: 1,
            sellPrice: 2,
            currency: 'USD',
            categoryId: bulk ? keys.id : cards.id,
            metadata: { supplier: 'gamesdrop', offerId: i, guide: { ar: META } },
          };
        }),
      });
    }

    const child = spawnSync(
      process.execPath,
      ['--expose-gc', `--max-old-space-size=${HEAP_MB}`, '-r', 'ts-node/register/transpile-only', join(__dirname, 'backup-memory.child.ts')],
      { cwd: join(__dirname, '..', '..'), env: process.env, encoding: 'utf8', timeout: 240_000 },
    );
    expect(child.stderr).toBe('');
    expect(child.status).toBe(0);
    type Phase = { baseHeap: number; peakHeap: number; baseRss: number; peakRss: number; ms: number; bytes?: number };
    const out = JSON.parse(child.stdout.trim().split('\n').pop() ?? '{}') as {
      plain: Phase & { bytes: number; counts: Record<string, number> };
      sealed: Phase & { bytes: number };
      verify: Phase & { ok: boolean; problems: string[]; counts: Record<string, number> };
    };
    const mb = (n: number) => Math.round(n / MB);
    // يظهر في سجل الاختبار: الحجم وأعلى الذاكرة والزمن لكل مرحلة
    for (const [name, p] of Object.entries(out)) {
      process.stdout.write(
        `backup ${name}: ${p.bytes === undefined ? '' : `${mb(p.bytes)} MB file, `}heap ${mb(p.baseHeap)} → peak ${mb(p.peakHeap)} MB ` +
        `(+${mb(p.peakHeap - p.baseHeap)}), rss ${mb(p.baseRss)} → ${mb(p.peakRss)} MB, ${p.ms} ms\n`,
      );
    }

    expect(out.plain.counts.product).toBe(PRODUCTS);
    // JSON أكبر من كل ذاكرة JavaScript المسموحة للعملية، وكل مرحلة رفعت الذاكرة بجزء صغير منه
    expect(out.plain.bytes).toBeGreaterThan(HEAP_MB * MB);
    expect(out.verify).toMatchObject({ ok: true, problems: [], counts: { product: PRODUCTS, category: 2 } });
    for (const p of [out.plain, out.sealed, out.verify]) expect(p.peakHeap - p.baseHeap).toBeLessThan(48 * MB);
  }, 300_000);
});
