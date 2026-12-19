import { SupplierTopupsService } from '../../src/modules/providers/supplier-topups.service';
import { SupplierTopupsController } from '../../src/modules/providers/supplier-topups.controller';
import { TOPUPS_KEY, TOPUPS_LOCK_KEY } from '../../src/modules/providers/supplier-topups';

/** حرّاس التشغيل فقط (القراءة والكتابة الفعليتان جُرّبتا على PostgreSQL حقيقي). */
describe('SupplierTopupsService guards', () => {
  let settings: Record<string, { value: unknown; updatedAt: Date }>;
  let prisma: any;
  let svc: SupplierTopupsService;

  beforeEach(() => {
    settings = {};
    prisma = {
      systemSetting: { findUnique: jest.fn(({ where }) => Promise.resolve(settings[where.key] ? { key: where.key, ...settings[where.key] } : null)) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(0),
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      provider: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    svc = new SupplierTopupsService(prisma, {} as any, { notify: jest.fn() } as any);
  });

  it('the nightly run waits for the owner to press the button once', async () => {
    expect(await svc.run('schedule')).toEqual({ skipped: 'never_started' });
  });

  it('the nightly run does not repeat within 20 hours', async () => {
    settings[TOPUPS_KEY] = { value: { at: new Date().toISOString() }, updatedAt: new Date() };
    expect(await svc.run('schedule')).toEqual({ skipped: 'recent' });
  });

  it('never runs while the price export reads the same suppliers', async () => {
    settings['supplier.price_export'] = { value: { state: 'running', heartbeatAt: new Date().toISOString() }, updatedAt: new Date() };
    expect(await svc.run('manual')).toEqual({ skipped: 'price_export_running' });
  });

  it('one run at a time (shared lease)', async () => {
    expect(await svc.run('manual')).toEqual({ skipped: 'running' });
  });

  it('with no supplier connected it records an empty run and unlocks', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ key: TOPUPS_LOCK_KEY }]);
    prisma.systemSetting.upsert = jest.fn().mockResolvedValue({});
    const s: any = await svc.run('manual');
    expect(s.suppliers).toEqual({
      bulkepin: expect.objectContaining({ state: 'skipped' }), fazercards: expect.objectContaining({ state: 'skipped' }),
    });
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });

  it('status says running while a fresh lease exists, and start then refuses', async () => {
    settings[TOPUPS_LOCK_KEY] = { value: {}, updatedAt: new Date() };
    expect((await svc.status()).running).toBe(true);
    expect(await new SupplierTopupsController(svc).start('u1')).toEqual({ started: false, running: true });
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('start audits and runs in the background', async () => {
    const run = jest.spyOn(svc, 'run').mockResolvedValue({ skipped: 'running' });
    expect(await svc.start('u1')).toEqual({ started: true, running: true });
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'providers.supplier_topups.start' }) }));
    expect(run).toHaveBeenCalledWith('manual', 'u1');
    expect((await new SupplierTopupsController(svc).status()).lastRun).toBeNull();
  });
});
