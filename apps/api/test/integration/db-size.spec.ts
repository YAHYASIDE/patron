import { randomBytes } from 'crypto';

import { PrismaService } from '../../src/common/prisma/prisma.service';
import { AuditService } from '../../src/common/audit/audit.service';
import { StaffNotificationsService } from '../../src/modules/staff-notifications/staff-notifications.service';
import { RetentionService } from '../../src/modules/maintenance/retention.service';
import {
  CAPACITY_KEY, DB_SIZE_NOTICE, DbSizeService, LAST_CHECK_KEY,
} from '../../src/modules/maintenance/db-size.service';

const MB = 1024 * 1024;

/** مراقبة مساحة قاعدة البيانات على Postgres حقيقي: الاستعلام، الإعداد، وإشعار واحد لا يتكرر. */
describe('Database size watch (Postgres)', () => {
  let prisma: PrismaService;
  let service: DbSizeService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new DbSizeService(
      prisma, new RetentionService(prisma), new StaffNotificationsService(prisma), new AuditService(prisma),
    );
  });

  afterAll(() => prisma.$disconnect());

  afterEach(() => jest.restoreAllMocks());

  it('يقرأ حجم القاعدة الحقيقي وأكبر الجداول بالبايت', async () => {
    // مرفق بحجم 2 م.ب كي يكون جدول uploads بين الأكبر
    await prisma.upload.create({ data: { kind: 'payment_proof', mime: 'image/png', size: 2 * MB, data: randomBytes(2 * MB) } });
    await prisma.$executeRawUnsafe('ANALYZE "uploads"');

    const bytes = await service.databaseBytes();
    expect(typeof bytes).toBe('number');
    expect(bytes).toBeGreaterThan(2 * MB);

    const o = await service.overview();
    expect(o.capacityMb).toBe(4096);
    expect(o.sizeBytes).toBeGreaterThan(0);
    expect(o.percent).toBeGreaterThanOrEqual(0);
    expect(o.percent).toBeLessThan(70);
    expect(o.level).toBe('ok');
    expect(o.tables.length).toBeGreaterThan(0);
    expect(o.tables.length).toBeLessThanOrEqual(10);
    for (const t of o.tables) {
      expect(typeof t.bytes).toBe('number');
      expect(typeof t.rows).toBe('number');
      expect(t.size).toEqual(expect.any(String));
    }
    // مرتبة من الأكبر
    expect(o.tables.map((t) => t.bytes)).toEqual([...o.tables.map((t) => t.bytes)].sort((a, b) => b - a));
    const uploads = o.tables.find((t) => t.table === 'uploads');
    expect(uploads).toMatchObject({ label: 'المرفقات والإيصالات', rows: 1 });
    expect(uploads!.bytes).toBeGreaterThanOrEqual(2 * MB);
  });

  it('السعة تُحفظ كإعداد نظام، والفحص يُسجَّل', async () => {
    await service.setCapacity(8192, undefined);
    const row = await prisma.systemSetting.findUniqueOrThrow({ where: { key: CAPACITY_KEY } });
    expect(row).toMatchObject({ value: 8192, group: 'ops' });
    expect(await prisma.auditLog.count({ where: { action: 'ops.db_capacity.update' } })).toBe(1);

    const last = await prisma.systemSetting.findUniqueOrThrow({ where: { key: LAST_CHECK_KEY } });
    expect(last.value).toMatchObject({ capacityMb: 8192, level: 'ok' });
    expect(await prisma.staffNotification.count()).toBe(0);
  });

  it('امتلاء 90% يرفع إشعارًا عاجلًا واحدًا، وتكرار الفحص لا يضيف صفًا، والنزول تحت 65% يُغلقه', async () => {
    const size = jest.spyOn(service, 'databaseBytes');
    size.mockResolvedValue(0.9 * 4096 * MB);
    await service.check();
    await service.check();
    await Promise.all([service.check(), service.check()]);

    const rows = await prisma.staffNotification.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'ops.db_size', priority: 'URGENT', dedupeKey: DB_SIZE_NOTICE, resolvedAt: null });
    expect(rows[0].title).toBe('قاعدة البيانات ممتلئة بنسبة 90% (3.6 من 4 غ.ب)');

    size.mockResolvedValue(0.5 * 4096 * MB);
    await service.check();
    const after = await prisma.staffNotification.findUniqueOrThrow({ where: { dedupeKey: DB_SIZE_NOTICE } });
    expect(after.resolvedAt).not.toBeNull();
    expect(await prisma.staffNotification.count()).toBe(1);
  });
});
