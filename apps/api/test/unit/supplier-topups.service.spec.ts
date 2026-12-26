import { SupplierTopupsService } from '../../src/modules/providers/supplier-topups.service';
import { SupplierTopupsController } from '../../src/modules/providers/supplier-topups.controller';
import { TOPUPS_KEY, TOPUPS_LOCK_KEY, TOPUPS_PENDING_KEY } from '../../src/modules/providers/supplier-topups';

/** حرّاس التشغيل فقط (القراءة والكتابة الفعليتان جُرّبتا على PostgreSQL حقيقي). */
describe('SupplierTopupsService guards', () => {
  let settings: Record<string, { value: unknown; updatedAt: Date }>;
  let prisma: any;
  let svc: SupplierTopupsService;
  let staff: any;

  beforeEach(() => {
    settings = {};
    prisma = {
      systemSetting: {
        findUnique: jest.fn(({ where }) => Promise.resolve(settings[where.key] ? { key: where.key, ...settings[where.key] } : null)),
        upsert: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(0),
      auditLog: { create: jest.fn().mockResolvedValue({}), findFirst: jest.fn().mockResolvedValue(null) },
      provider: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    staff = { notify: jest.fn().mockResolvedValue(undefined) };
    svc = new SupplierTopupsService(prisma, {} as any, staff);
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
  describe('resume after a server restart', () => {
    it('does nothing when no run was interrupted', async () => {
      const run = jest.spyOn(svc, 'run');
      expect(await svc.resumeIfInterrupted()).toEqual({ skipped: 'nothing' });
      expect(run).not.toHaveBeenCalled();
    });

    it('resumes a run whose pending mark survived, counting the attempt and keeping who pressed', async () => {
      settings[TOPUPS_PENDING_KEY] = { value: { at: '2026-12-19T17:12:22.000Z', source: 'manual', actorId: 'u1', attempt: 0 }, updatedAt: new Date() };
      const run = jest.spyOn(svc, 'run').mockResolvedValue({ skipped: 'running' });
      await svc.resumeIfInterrupted();
      expect(run).toHaveBeenCalledWith('resume', 'u1', 1);
    });

    it('resumes an owner press that never finished (from before the pending mark existed)', async () => {
      settings[TOPUPS_KEY] = { value: { at: '2026-12-18T06:23:00.000Z' }, updatedAt: new Date() };
      prisma.auditLog.findFirst.mockResolvedValue({ userId: 'u1', createdAt: new Date('2026-12-19T17:12:22Z') });
      const run = jest.spyOn(svc, 'run').mockResolvedValue({ skipped: 'running' });
      await svc.resumeIfInterrupted();
      expect(prisma.auditLog.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { action: 'providers.supplier_topups.start', createdAt: { gt: new Date('2026-12-18T06:23:00.000Z') } },
      }));
      expect(run).toHaveBeenCalledWith('resume', 'u1', 1);
    });

    it('gives up after 3 interrupted attempts, clears the mark and tells the owner', async () => {
      settings[TOPUPS_PENDING_KEY] = { value: { at: '2026-12-19T17:12:22.000Z', source: 'manual', actorId: 'u1', attempt: 3 }, updatedAt: new Date() };
      const run = jest.spyOn(svc, 'run');
      expect(await svc.resumeIfInterrupted()).toEqual({ skipped: 'gave_up' });
      expect(run).not.toHaveBeenCalled();
      expect(prisma.systemSetting.deleteMany).toHaveBeenCalledWith({ where: { key: TOPUPS_PENDING_KEY } });
      expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ priority: 'HIGH' }));
    });

    it('a run marks itself pending first and clears the mark when it finishes', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([{ key: TOPUPS_LOCK_KEY }]);
      await svc.run('resume', 'u1', 2);
      expect(prisma.systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
        where: { key: TOPUPS_PENDING_KEY },
        create: expect.objectContaining({ value: expect.objectContaining({ source: 'resume', actorId: 'u1', attempt: 2 }) }),
      }));
      expect(prisma.systemSetting.deleteMany).toHaveBeenCalledWith({ where: { key: TOPUPS_PENDING_KEY } });
    });

    it('a resume never runs beside a live run (the shared lease refuses it)', async () => {
      settings[TOPUPS_PENDING_KEY] = { value: { at: '2026-12-19T17:12:22.000Z', source: 'manual', actorId: null, attempt: 1 }, updatedAt: new Date() };
      expect(await svc.resumeIfInterrupted()).toEqual({ skipped: 'running' });
      expect(prisma.systemSetting.upsert).not.toHaveBeenCalled();
    });
  });
});
