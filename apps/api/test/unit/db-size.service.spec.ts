import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  arBytes, CAPACITY_KEY, CHECK_EVERY_MS, DB_SIZE_FAILED_NOTICE, DB_SIZE_NOTICE, dbSizeText, DbSizeService,
  DEFAULT_CAPACITY_MB, LAST_CHECK_KEY, levelOf, nextLevel, percentOf, shouldNotify,
} from '../../src/modules/maintenance/db-size.service';
import { DbCapacityDto } from '../../src/modules/maintenance/db-size.dto';
import { DbSizeController } from '../../src/modules/maintenance/db-size.controller';
import { MaintenanceProcessor } from '../../src/modules/queues/processors/maintenance.processor';
import { JOBS } from '../../src/modules/queues/queue.constants';

const MB = 1024 * 1024;

/** صندوق إشعارات في الذاكرة بنفس سلوك الحقيقي: مفتاح واحد = صف واحد يُحدَّث ويُعاد فتحه. */
function inbox() {
  const rows = new Map<string, { type: string; priority: string; title: string; body: string; link?: string; resolved: boolean }>();
  return {
    rows,
    notify: jest.fn((n: { dedupeKey: string; type: string; priority: string; title: string; body: string; link?: string }) => {
      rows.set(n.dedupeKey, { type: n.type, priority: n.priority, title: n.title, body: n.body, link: n.link, resolved: false });
      return Promise.resolve({});
    }),
    resolve: jest.fn((key: string) => {
      const r = rows.get(key);
      if (r) r.resolved = true;
      return Promise.resolve();
    }),
  };
}

function setup(opts: { capacity?: unknown } = {}) {
  const settings = new Map<string, unknown>();
  if (opts.capacity !== undefined) settings.set(CAPACITY_KEY, opts.capacity);
  let sizeBytes = 1000 * MB;
  let fail: Error | null = null;
  const prisma = {
    $queryRaw: jest.fn((): Promise<unknown> => (fail ? Promise.reject(fail) : Promise.resolve([{ size: BigInt(sizeBytes) }]))),
    systemSetting: {
      findUnique: jest.fn(({ where }: { where: { key: string } }) =>
        Promise.resolve(settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null)),
      upsert: jest.fn(({ where, create, update }: { where: { key: string }; create: { value: unknown }; update: { value: unknown } }) => {
        settings.set(where.key, settings.has(where.key) ? update.value : create.value);
        return Promise.resolve({});
      }),
    },
  };
  const retention = {
    tableSizes: jest.fn(() => Promise.resolve([
      { table: 'uploads', rows: 900n, bytes: BigInt(1200 * MB), size: '1200 MB' },
      { table: 'orders', rows: 50000n, bytes: BigInt(300 * MB), size: '300 MB' },
      { table: 'weird_table', rows: -1n, bytes: BigInt(200 * 1024), size: '200 kB' },
      { table: 'audit_logs', rows: 10n, bytes: BigInt(100 * MB), size: '100 MB' },
    ])),
  };
  const notices = inbox();
  const audit = { recordAsync: jest.fn(() => Promise.resolve()) };
  const service = new DbSizeService(prisma as never, retention as never, notices as never, audit as never);
  return {
    service, prisma, settings, notices, audit, retention,
    /** يضبط الحجم كنسبة من 4096 م.ب. */
    fill: (percent: number) => { sizeBytes = Math.round((percent / 100) * 4096 * MB); },
    failWith: (e: Error | null) => { fail = e; },
  };
}

describe('حساب النسبة والمستوى', () => {
  it('النسبة بخانة عشرية واحدة', () => {
    expect(percentOf(2.9 * 1024 * MB, 4096)).toBe(72.5);
    expect(percentOf(0, 4096)).toBe(0);
  });

  it('المستوى: تحذير عند 70%، عاجل عند 85%', () => {
    expect(levelOf(69.9)).toBe('ok');
    expect(levelOf(70)).toBe('warning');
    expect(levelOf(84.9)).toBe('warning');
    expect(levelOf(85)).toBe('urgent');
  });

  it('بين 65% و70% يبقى الإشعار المفتوح، وينزل العاجل إلى تحذير؛ تحت 65% يُغلق', () => {
    expect(nextLevel(67, null)).toBe('ok');
    expect(nextLevel(67, 'ok')).toBe('ok');
    expect(nextLevel(67, 'warning')).toBe('warning');
    expect(nextLevel(67, 'urgent')).toBe('warning');
    expect(nextLevel(64.9, 'urgent')).toBe('ok');
    expect(nextLevel(90, 'ok')).toBe('urgent');
  });

  it('إشعار جديد عند تغيّر المستوى أو نموّ 5 نقاط فقط', () => {
    const last = { at: '', sizeBytes: 0, capacityMb: 4096, percent: 72, level: 'warning' as const, notifiedPercent: 72 };
    expect(shouldNotify('ok', 50, last)).toBe(false);
    expect(shouldNotify('warning', 72, null)).toBe(true);
    expect(shouldNotify('warning', 76.9, last)).toBe(false);
    expect(shouldNotify('warning', 77, last)).toBe(true);
    expect(shouldNotify('urgent', 85, last)).toBe(true);
    expect(shouldNotify('warning', 72, { ...last, notifiedPercent: null })).toBe(true);
  });

  it('الأحجام بالعربية', () => {
    expect(arBytes(2.9 * 1024 * MB)).toBe('2.9 غ.ب');
    expect(arBytes(4 * 1024 * MB)).toBe('4 غ.ب');
    expect(arBytes(350 * MB)).toBe('350 م.ب');
    expect(arBytes(200 * 1024)).toBe('200 ك.ب');
    expect(arBytes(10)).toBe('1 ك.ب');
  });

  it('نص الإشعار: النسبة، الحجم من السعة، أكبر ثلاثة جداول، وما يفعله المالك', () => {
    const tables = [
      { table: 'uploads', label: 'المرفقات والإيصالات', bytes: 1200 * MB, size: '', rows: 0 },
      { table: 'orders', label: 'الطلبات', bytes: 300 * MB, size: '', rows: 0 },
      { table: 'x_table', label: null, bytes: 100 * MB, size: '', rows: 0 },
      { table: 'fourth', label: null, bytes: 1, size: '', rows: 0 },
    ];
    const t = dbSizeText(72.4, 2.9 * 1024 * MB, 4096, tables, 'warning');
    expect(t.title).toBe('قاعدة البيانات ممتلئة بنسبة 72% (2.9 من 4 غ.ب)');
    expect(t.body).toContain('المرفقات والإيصالات 1.2 غ.ب، الطلبات 300 م.ب، x_table 100 م.ب');
    expect(t.body).not.toContain('fourth');
    expect(t.body).toContain('زد مساحة القرص من Northflank أو احذف المرفقات القديمة');
    expect(dbSizeText(90, 0, 4096, [], 'urgent').body).toContain('يتوقف المتجر عن قبول الطلبات');
    expect(dbSizeText(90, 0, 4096, [], 'urgent').body).not.toContain('أكبر الجداول');
  });
});

describe('DbSizeService', () => {
  it('السعة الافتراضية 4096، وقيمة تالفة أو خارج الحدود تُهمل', async () => {
    expect(await setup().service.capacityMb()).toBe(DEFAULT_CAPACITY_MB);
    expect(await setup({ capacity: 8192 }).service.capacityMb()).toBe(8192);
    expect(await setup({ capacity: 'abc' }).service.capacityMb()).toBe(DEFAULT_CAPACITY_MB);
    expect(await setup({ capacity: 100 }).service.capacityMb()).toBe(DEFAULT_CAPACITY_MB);
    expect(await setup({ capacity: 4096.5 }).service.capacityMb()).toBe(DEFAULT_CAPACITY_MB);
  });

  it('تحت 70% لا إشعار، ويُسجَّل الفحص', async () => {
    const s = setup();
    s.fill(50);
    expect(await s.service.check(new Date('2026-12-18T00:00:00Z'))).toMatchObject({ ok: true, level: 'ok', notified: false });
    expect(s.notices.notify).not.toHaveBeenCalled();
    expect(s.notices.resolve).toHaveBeenCalledWith(DB_SIZE_NOTICE);
    expect(s.settings.get(LAST_CHECK_KEY)).toMatchObject({ at: '2026-12-18T00:00:00.000Z', level: 'ok', percent: 50, notifiedPercent: null });
  });

  it('عند 72%: إشعار مهم واحد؛ فحص ثانٍ بنفس النسبة لا يكرّره', async () => {
    const s = setup();
    s.fill(72);
    await s.service.check();
    expect(s.notices.notify).toHaveBeenCalledTimes(1);
    const n = s.notices.notify.mock.calls[0][0];
    expect(n).toMatchObject({ type: 'ops.db_size', priority: 'HIGH', dedupeKey: DB_SIZE_NOTICE, link: '/settings#db-size' });
    expect(n.title).toBe('قاعدة البيانات ممتلئة بنسبة 72% (2.9 من 4 غ.ب)');
    expect(n.body).toContain('المرفقات والإيصالات');
    // أكبر ثلاثة جداول فقط
    expect(n.body).not.toContain('سجل العمليات');

    await s.service.check();
    expect(s.notices.notify).toHaveBeenCalledTimes(1);
    expect(s.notices.rows.size).toBe(1);
  });

  it('يصعد إلى عاجل عند 85%، ثم يُغلق تحت 65% فقط', async () => {
    const s = setup();
    s.fill(72);
    await s.service.check();
    s.fill(86);
    await s.service.check();
    expect(s.notices.notify).toHaveBeenCalledTimes(2);
    expect(s.notices.rows.get(DB_SIZE_NOTICE)).toMatchObject({ priority: 'URGENT', resolved: false });

    // بين 65 و70: لا يُغلق، وينزل إلى تحذير
    s.fill(67);
    expect(await s.service.check()).toMatchObject({ level: 'warning', notified: true });
    expect(s.notices.rows.get(DB_SIZE_NOTICE)).toMatchObject({ priority: 'HIGH', resolved: false });

    s.fill(60);
    expect(await s.service.check()).toMatchObject({ level: 'ok' });
    expect(s.notices.rows.get(DB_SIZE_NOTICE)!.resolved).toBe(true);
    expect(s.notices.rows.size).toBe(1);
  });

  it('النموّ 5 نقاط بالمستوى نفسه يحدّث الإشعار بالأرقام الجديدة', async () => {
    const s = setup();
    s.fill(71);
    await s.service.check();
    s.fill(74);
    await s.service.check();
    expect(s.notices.notify).toHaveBeenCalledTimes(1);
    s.fill(76.5);
    await s.service.check();
    expect(s.notices.notify).toHaveBeenCalledTimes(2);
    expect(s.notices.rows.get(DB_SIZE_NOTICE)!.title).toContain('77%');
  });

  it('فشل الفحص يرفع إشعارًا واحدًا ولا يرمي؛ أول فحص ينجح يُغلقه', async () => {
    const s = setup();
    s.failWith(new Error('connection\n refused'));
    expect(await s.service.check()).toEqual({ ok: false, error: 'connection refused' });
    expect(await s.service.check()).toMatchObject({ ok: false });
    expect(s.notices.rows.size).toBe(1);
    expect(s.notices.rows.get(DB_SIZE_FAILED_NOTICE)).toMatchObject({ type: 'ops.db_size_check', resolved: false });
    expect(s.settings.has(LAST_CHECK_KEY)).toBe(false);

    s.failWith(null);
    s.fill(10);
    await s.service.check();
    expect(s.notices.rows.get(DB_SIZE_FAILED_NOTICE)!.resolved).toBe(true);
  });

  it('فشل غير Error يُكتب نصًا', async () => {
    const s = setup();
    s.prisma.$queryRaw.mockRejectedValueOnce('boom');
    expect(await s.service.check()).toEqual({ ok: false, error: 'boom' });
  });

  it('النبضة تفحص أول مرة، ثم لا تفحص قبل 6 ساعات، وتلحق ما فات بعدها', async () => {
    const s = setup();
    s.fill(10);
    const t0 = new Date('2026-12-18T00:41:00Z');
    expect(await s.service.tick(t0)).toMatchObject({ ok: true });
    expect(await s.service.tick(new Date(t0.getTime() + 3600_000))).toEqual({ skipped: 'not_due', lastAt: t0.toISOString() });
    // الخادم نام 20 ساعة: أول نبضة بعد الاستيقاظ تفحص
    expect(await s.service.tick(new Date(t0.getTime() + 20 * 3600_000))).toMatchObject({ ok: true });
    // نبضة الساعة السادسة (مع هامش دقائق) تفحص
    const t2 = new Date(t0.getTime() + 20 * 3600_000 + CHECK_EVERY_MS - 60_000);
    expect(await s.service.tick(t2)).toMatchObject({ ok: true });
  });

  it('سجل فحص تالف يُعامل كأنه لا فحص', async () => {
    const s = setup();
    s.settings.set(LAST_CHECK_KEY, 'garbage');
    expect(await s.service.lastCheck()).toBeNull();
  });

  it('العرض: الحجم والسعة والنسبة وأكبر الجداول بأسماء عربية', async () => {
    const s = setup();
    s.fill(72);
    const o = await s.service.overview();
    expect(o).toMatchObject({ capacityMb: 4096, capacityBytes: 4096 * MB, capacity: '4 غ.ب', percent: 72, level: 'warning', lastCheck: null });
    expect(o.thresholds).toEqual({ warn: 70, urgent: 85, resolve: 65 });
    expect(o.tables[0]).toEqual({ table: 'uploads', label: 'المرفقات والإيصالات', bytes: 1200 * MB, size: '1200 MB', rows: 900 });
    expect(o.tables[2]).toMatchObject({ table: 'weird_table', label: null, rows: 0 });
  });

  it('تغيير السعة يُحفظ ويُدقَّق ويُعيد الفحص فورًا فيُغلق الإشعار', async () => {
    const s = setup();
    s.fill(80);
    await s.service.check();
    expect(s.notices.rows.get(DB_SIZE_NOTICE)!.resolved).toBe(false);

    const o = await s.service.setCapacity(16384, 'owner-1');
    expect(s.settings.get(CAPACITY_KEY)).toBe(16384);
    expect(o.capacityMb).toBe(16384);
    expect(o.percent).toBe(20);
    expect(s.audit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({
      action: 'ops.db_capacity.update', actorId: 'owner-1', before: { capacityMb: 4096 }, after: { capacityMb: 16384 },
    }));
    expect(s.notices.rows.get(DB_SIZE_NOTICE)!.resolved).toBe(true);

    await s.service.setCapacity(8192);
    expect(s.settings.get(CAPACITY_KEY)).toBe(8192);
  });
});

describe('DbCapacityDto', () => {
  const errors = async (plain: object) =>
    (await validate(plainToInstance(DbCapacityDto, plain), { whitelist: true, forbidNonWhitelisted: true })).map((e) => e.property);

  it('عدد صحيح بين 256 و1048576', async () => {
    expect(await errors({ capacityMb: 4096 })).toEqual([]);
    expect(await errors({ capacityMb: 256 })).toEqual([]);
    expect(await errors({ capacityMb: 1_048_576 })).toEqual([]);
    expect(await errors({ capacityMb: 255 })).toEqual(['capacityMb']);
    expect(await errors({ capacityMb: 1_048_577 })).toEqual(['capacityMb']);
    expect(await errors({ capacityMb: 4096.5 })).toEqual(['capacityMb']);
    expect(await errors({ capacityMb: '4096' })).toEqual(['capacityMb']);
    expect(await errors({})).toEqual(['capacityMb']);
    expect(await errors({ capacityMb: 4096, extra: 1 })).toEqual(['extra']);
  });
});

describe('DbSizeController', () => {
  it('يمرّر إلى الخدمة مع هوية المالك', async () => {
    const svc = { overview: jest.fn(() => Promise.resolve({ percent: 1 })), setCapacity: jest.fn(() => Promise.resolve({ percent: 2 })) };
    const c = new DbSizeController(svc as never);
    expect(await c.overview()).toEqual({ percent: 1 });
    expect(await c.setCapacity({ capacityMb: 8192 }, 'u1')).toEqual({ percent: 2 });
    expect(svc.setCapacity).toHaveBeenCalledWith(8192, 'u1');
  });

  it('محمي بصلاحية إعدادات المنصّة', () => {
    const perms = (fn: unknown) => Reflect.getMetadata('permissions', fn as object);
    expect(perms(DbSizeController.prototype.overview)).toEqual(['settings.manage']);
    expect(perms(DbSizeController.prototype.setCapacity)).toEqual(['settings.manage']);
  });
});

describe('MaintenanceProcessor: db-size-check', () => {
  it('يشغّل نبضة الفحص', async () => {
    const dbSize = { tick: jest.fn(() => Promise.resolve({ skipped: 'not_due' })) };
    const none = {} as never;
    const p = new MaintenanceProcessor(none, none, none, none, none, none, none, none, dbSize as never);
    expect(await p.process({ name: JOBS.DB_SIZE_CHECK } as never)).toEqual({ skipped: 'not_due' });
    expect(dbSize.tick).toHaveBeenCalledTimes(1);
  });
});
