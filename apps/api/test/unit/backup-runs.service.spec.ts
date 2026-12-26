import { randomBytes, randomUUID } from 'crypto';
import { existsSync } from 'fs';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { buffer } from 'stream/consumers';
import { pipeline } from 'stream/promises';
import { BackupFile, BackupSinks } from '../../src/modules/admin-tools/backup.service';
import {
  BackupRunsService, dailySlot, DEFAULT_SCHEDULE, MAX_TRIES_PER_SLOT, weeklySlot,
} from '../../src/modules/admin-tools/backup-runs.service';
import { decryptBackup, encryptWithPassphrase, sha256Hex } from '../../src/modules/admin-tools/backup-crypto';
import { BACKUP_TICK_JOB, BackupProcessor } from '../../src/modules/queues/processors/backup.processor';

type Run = { id: string; trigger: string; status: string; startedAt: Date; kind?: string; [k: string]: unknown };

/** نسخة الإيصالات كما يكتبها التصدير الحقيقي: سطر لكل صف. */
const UPLOADS_TEXT =
  '{"kind":"patron-uploads","version":1,"exportedAt":"2026-10-20T08:15:30.000Z","counts":{"upload":1},"tables":{"upload":[\n' +
  '{"id":"00000000-0000-4000-8000-000000000001","kind":"payment_proof","mime":"image/png","size":3,"isPublic":false,' +
  '"userId":null,"paymentId":null,"createdAt":"2026-10-20T08:00:00.000Z","data":"AQID"}\n]}}\n';

const FILE: BackupFile = {
  version: 3,
  exportedAt: '2026-10-20T08:15:30.000Z',
  counts: { currency: 1, user: 2 },
  tables: { currency: [{ code: 'USD' }], user: [{ id: 'a' }, { id: 'b' }] },
};

function setup(env: Record<string, string | undefined> = {}) {
  const runs: Run[] = [];
  const settings = new Map<string, unknown>();
  const prisma = {
    backupRun: {
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        const run = { id: `run-${runs.length + 1}`, status: 'RUNNING', startedAt: new Date(), ...data } as Run;
        runs.push(run);
        return Promise.resolve(run);
      }),
      update: jest.fn(({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const run = runs.find((r) => r.id === where.id)!;
        Object.assign(run, data);
        return Promise.resolve(run);
      }),
      findMany: jest.fn(({ where, take }: { where?: { kind: string; trigger: string; startedAt: { gte: Date } }; take?: number }) =>
        Promise.resolve(
          runs
            .filter((r) => !where || ((r.kind ?? 'main') === where.kind && r.trigger === where.trigger && r.startedAt >= where.startedAt.gte))
            .slice(0, take ?? runs.length),
        )),
      findFirst: jest.fn(({ where }: { where?: { status?: string; kind?: string } } = {}) =>
        Promise.resolve(
          [...runs].reverse().find((r) => !where || ((!where.status || r.status === where.status) && (!where.kind || (r.kind ?? 'main') === where.kind))) ?? null,
        )),
    },
    upload: {
      aggregate: jest.fn(() => Promise.resolve({ _count: { _all: 12 }, _sum: { size: 3_500_000 } as { size: number | null } })),
    },
    systemSetting: {
      findUnique: jest.fn(({ where }: { where: { key: string } }) =>
        Promise.resolve(settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null)),
      upsert: jest.fn(({ where, create }: { where: { key: string }; create: { value: unknown } }) => {
        settings.set(where.key, create.value);
        return Promise.resolve({});
      }),
    },
  };
  // التصدير يكتب JSON في المراحل التي تُعطى له، على قطعتين، كما يفعل الحقيقي
  const backups = {
    exportTo: jest.fn(async (sinks: BackupSinks) => {
      const text = JSON.stringify(FILE);
      await pipeline([Readable.from([text.slice(0, 20), text.slice(20)]), ...sinks]);
      return { version: FILE.version, exportedAt: FILE.exportedAt, counts: FILE.counts };
    }),
    exportUploadsTo: jest.fn(async (sinks: BackupSinks) => {
      await pipeline([Readable.from([UPLOADS_TEXT.slice(0, 50), UPLOADS_TEXT.slice(50)]), ...sinks]);
      return { version: 1, exportedAt: FILE.exportedAt, counts: { upload: 1 } };
    }),
  };
  // ما وصل إلى Drive، يُقرأ من الملف المؤقت ما دام موجودًا
  const uploads: Array<{ path: string; bytes: Buffer }> = [];
  const drive = {
    assertConfigured: jest.fn(),
    status: jest.fn(() =>
      Promise.resolve({ configured: true, missing: [] as string[], connected: true, account: { email: 'o@g.test', connectedAt: 'x' } as unknown })),
    uploadFile: jest.fn<Promise<{ id: string; name: string }>, [string, string, string]>(async (_name, path) => {
      uploads.push({ path, bytes: await readFile(path) });
      return { id: 'drive-file-1', name: 'n' };
    }),
    prune: jest.fn(() => Promise.resolve(['old-1'])),
  };
  const notices = { notify: jest.fn(() => Promise.resolve(null)), resolve: jest.fn(() => Promise.resolve()) };
  const audit = { recordAsync: jest.fn(() => Promise.resolve()) };
  const key = randomBytes(32).toString('hex');
  const values: Record<string, string | undefined> = { BACKUP_ENCRYPTION_KEY: key, ...env };
  const config = { get: jest.fn((k: string) => values[k]) };
  const service = new BackupRunsService(prisma as never, backups as never, drive as never, notices as never, audit as never, config as never);
  return { service, runs, settings, prisma, backups, drive, uploads, notices, audit, key };
}

/** ملفات التحقق على القرص، كما يتركها معترض الرفع. */
let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'patron-verify-test-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));
const onDisk = async (bytes: Buffer) => {
  const path = join(dir, randomUUID());
  await writeFile(path, bytes);
  return path;
};

const errCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return ((e as { getResponse?: () => { error?: string } }).getResponse?.() ?? {}).error ?? (e as Error).message;
  }
};

describe('BackupRunsService', () => {
  describe('the run log', () => {
    it('logs a download with its size, SHA-256 and rows, and closes the failure notice', async () => {
      const s = setup();
      const out = await s.service.plainDownload('owner-1');

      expect(out.filename).toBe('patron-backup-2026-10-20T08-15-30.json');
      // يُسلَّم كمجرى من ملف مؤقت حُذف من القرص بعد فتحه
      expect(existsSync(String(out.body.path))).toBe(false);
      const body = await buffer(out.body);
      expect(JSON.parse(body.toString())).toEqual(FILE);
      expect(out.length).toBe(body.length);
      expect(s.runs).toHaveLength(1);
      expect(s.runs[0]).toMatchObject({
        trigger: 'download', destination: 'download', kind: 'main', encrypted: false, triggeredById: 'owner-1', status: 'SUCCEEDED',
        sizeBytes: body.length, sha256: sha256Hex(body), counts: FILE.counts,
      });
      expect(s.runs[0].finishedAt).toBeInstanceOf(Date);
      expect(s.notices.resolve).toHaveBeenCalledWith('backup.failed');
      expect(s.settings.get('backup.last_downloaded_at')).toBe(FILE.exportedAt);
    });

    it('logs a failure, raises one urgent notice and rethrows', async () => {
      const s = setup();
      s.backups.exportTo.mockRejectedValueOnce(new Error('database\nunreachable'));
      await expect(s.service.plainDownload('owner-1')).rejects.toThrow('unreachable');

      expect(s.runs[0]).toMatchObject({ status: 'FAILED', error: 'database unreachable' });
      expect(s.notices.notify).toHaveBeenCalledWith(expect.objectContaining({
        type: 'backup.failed', priority: 'URGENT', dedupeKey: 'backup.failed', link: '/settings#backup', entityId: 'run-1',
      }));
      expect(s.notices.resolve).not.toHaveBeenCalled();
      expect(s.settings.has('backup.last_downloaded_at')).toBe(false);
    });

    it('keeps going when the log row cannot be closed or the notice cannot be resolved', async () => {
      const s = setup();
      s.notices.resolve.mockRejectedValueOnce(new Error('inbox down'));
      await expect(s.service.plainDownload()).resolves.toBeDefined();

      s.backups.exportTo.mockRejectedValueOnce(new Error('boom'));
      s.prisma.backupRun.update.mockRejectedValueOnce(new Error('db gone'));
      await expect(s.service.plainDownload()).rejects.toThrow('boom');
      expect(s.notices.notify).toHaveBeenCalled();
    });

    it('lists the latest runs, at most 100', async () => {
      const s = setup();
      await s.service.runs(500);
      expect(s.prisma.backupRun.findMany).toHaveBeenLastCalledWith({ orderBy: { startedAt: 'desc' }, take: 100 });
      await s.service.runs();
      expect(s.prisma.backupRun.findMany).toHaveBeenLastCalledWith({ orderBy: { startedAt: 'desc' }, take: 30 });
    });
  });

  it('locks a download with the passphrase: the file opens with it and holds no readable data', async () => {
    const s = setup();
    const passphrase = `test-${randomUUID()}`;
    const out = await s.service.encryptedDownload(passphrase, 'owner-1');
    const body = await buffer(out.body);

    expect(out.filename).toBe('patron-backup-2026-10-20T08-15-30.patronbak');
    expect(body.toString('latin1')).not.toContain('currency');
    expect(body.toString('latin1')).not.toContain(passphrase);
    // مرّ بالضغط والتشفير كمجرى، ويفتحه فكّ التشفير القديم دفعة واحدة: الصيغة نفسها
    expect(JSON.parse((await decryptBackup(body, { passphrase })).toString())).toEqual(FILE);
    expect(s.runs[0]).toMatchObject({ encrypted: true, status: 'SUCCEEDED', sha256: sha256Hex(body), sizeBytes: body.length });
    expect(s.audit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({ action: 'backup.download.encrypted' }));
    expect(JSON.stringify(s.audit.recordAsync.mock.calls)).not.toContain(passphrase);
  });

  describe('Google Drive', () => {
    it('uploads a copy encrypted with BACKUP_ENCRYPTION_KEY and trims old ones', async () => {
      const s = setup();
      s.settings.set('backup.schedule', { ...DEFAULT_SCHEDULE, keep: 4 });
      const res = await s.service.toDrive('scheduled_daily');

      const [name, , kind] = s.drive.uploadFile.mock.calls[0];
      expect(name).toBe('patron-backup-daily-2026-10-20T08-15-30.patronbak');
      expect(kind).toBe('daily');
      const { path, bytes } = s.uploads[0];
      expect(JSON.parse((await decryptBackup(bytes, { keyHex: s.key })).toString())).toEqual(FILE);
      // رُفع من ملف مؤقت حُذف بعده
      expect(existsSync(path)).toBe(false);
      expect(s.runs[0]).toMatchObject({ sizeBytes: bytes.length, sha256: sha256Hex(bytes) });
      expect(s.drive.prune).toHaveBeenCalledWith('daily', 4);
      expect(res.trashed).toBe(1);
      expect(s.runs[0]).toMatchObject({ trigger: 'scheduled_daily', destination: 'google_drive', encrypted: true, remoteId: 'drive-file-1', status: 'SUCCEEDED' });
    });

    it('fails (logged and notified) without a usable key, and says which', async () => {
      const missing = setup({ BACKUP_ENCRYPTION_KEY: undefined });
      expect(await errCode(missing.service.toDrive('scheduled_weekly'))).toBe('BACKUP_KEY_NOT_CONFIGURED');
      expect(missing.runs[0]).toMatchObject({ status: 'FAILED', error: 'BACKUP_ENCRYPTION_KEY is not set on the server' });
      expect(missing.notices.notify).toHaveBeenCalled();
      expect(missing.drive.uploadFile).not.toHaveBeenCalled();

      const invalid = setup({ BACKUP_ENCRYPTION_KEY: 'nope' });
      await expect(invalid.service.toDrive('manual_drive')).rejects.toThrow('not 64 hex');
      expect(invalid.service.backupKey()).toEqual({ key: null, problem: 'invalid' });
    });

    it('a failed trim does not undo a good copy', async () => {
      const s = setup();
      s.drive.prune.mockRejectedValueOnce(new Error('quota'));
      await expect(s.service.toDrive('manual_drive')).resolves.toMatchObject({ trashed: 0 });
      expect(s.runs[0].status).toBe('SUCCEEDED');
    });

    it('"send now" is audited', async () => {
      const s = setup();
      await s.service.sendToDriveNow('owner-1');
      expect(s.drive.uploadFile.mock.calls[0][2]).toBe('manual');
      expect(s.audit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({ action: 'backup.drive.run', actorId: 'owner-1', entityId: 'run-1' }));
    });
  });

  describe('schedule', () => {
    it('starts switched off and keeps what is saved', async () => {
      const s = setup();
      await expect(s.service.schedule()).resolves.toEqual(DEFAULT_SCHEDULE);
      s.settings.set('backup.schedule', { daily: true, hourUtc: 23, weekday: 'x', keep: 3 });
      await expect(s.service.schedule()).resolves.toEqual({
        daily: true, weekly: false, hourUtc: 23, weekday: DEFAULT_SCHEDULE.weekday, keep: 3, keepUploads: DEFAULT_SCHEDULE.keepUploads,
      });
      s.settings.set('backup.schedule', { keepUploads: 2 });
      await expect(s.service.schedule()).resolves.toMatchObject({ keep: DEFAULT_SCHEDULE.keep, keepUploads: 2 });
    });

    it('switching a copy on needs the key, Drive settings and a connection; switching off never does', async () => {
      const noKey = setup({ BACKUP_ENCRYPTION_KEY: undefined });
      expect(await errCode(noKey.service.setSchedule({ daily: true }, 'o'))).toBe('BACKUP_KEY_NOT_CONFIGURED');

      const s = setup();
      s.drive.status.mockResolvedValueOnce({ configured: true, missing: [], connected: false, account: null });
      expect(await errCode(s.service.setSchedule({ weekly: true }, 'o'))).toBe('GDRIVE_NOT_CONNECTED');

      await expect(s.service.setSchedule({ daily: true, hourUtc: 4, keep: 10, weekday: undefined }, 'o')).resolves.toEqual({
        ...DEFAULT_SCHEDULE, daily: true, hourUtc: 4, keep: 10,
      });
      expect(s.audit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({ action: 'backup.schedule.update', entityId: 'backup.schedule' }));

      // already on: changing the hour does not re-check
      s.drive.status.mockClear();
      await s.service.setSchedule({ hourUtc: 5 }, 'o');
      expect(s.drive.status).not.toHaveBeenCalled();
      await expect(noKey.service.setSchedule({ daily: false, weekly: false }, 'o')).resolves.toMatchObject({ daily: false });
    });

    it('finds the latest daily and weekly slots', () => {
      const now = new Date('2026-10-20T08:30:00Z'); // a Tuesday
      expect(dailySlot(now, 2).toISOString()).toBe('2026-10-20T02:00:00.000Z');
      expect(dailySlot(now, 9).toISOString()).toBe('2026-10-19T09:00:00.000Z');
      expect(weeklySlot(now, 2, 8).toISOString()).toBe('2026-10-20T08:00:00.000Z');
      expect(weeklySlot(now, 2, 9).toISOString()).toBe('2026-10-13T09:00:00.000Z');
      expect(weeklySlot(now, 5, 2).toISOString()).toBe('2026-10-16T02:00:00.000Z');
      expect(weeklySlot(now, 3, 0).toISOString()).toBe('2026-10-14T00:00:00.000Z');
    });

    it('plans the next copies', () => {
      const s = setup();
      const now = new Date('2026-10-20T08:30:00Z');
      expect(s.service.nextRuns({ ...DEFAULT_SCHEDULE, daily: true, weekly: true, hourUtc: 2, weekday: 5 }, now)).toEqual({
        daily: '2026-10-21T02:00:00.000Z', weekly: '2026-10-23T02:00:00.000Z',
      });
      expect(s.service.nextRuns(DEFAULT_SCHEDULE, now)).toEqual({ daily: null, weekly: null });
    });
  });

  describe('tick', () => {
    const now = new Date('2026-10-20T08:30:00Z');
    const run = (trigger: string, status: string, startedAt: string): Run => ({ id: randomUUID(), trigger, status, startedAt: new Date(startedAt) });

    it('does nothing while the schedule is off', async () => {
      const s = setup();
      await expect(s.service.tick(now)).resolves.toEqual({ ran: [] });
      expect(s.drive.uploadFile).not.toHaveBeenCalled();
    });

    it('runs each copy once per slot, catching up after the server slept', async () => {
      const s = setup();
      s.settings.set('backup.schedule', { daily: true, weekly: true, hourUtc: 2, weekday: 2, keep: 7 });
      s.runs.push(run('scheduled_daily', 'SUCCEEDED', '2026-10-19T02:05:00Z')); // yesterday's
      s.runs.push({ ...run('scheduled_daily', 'SUCCEEDED', '2026-10-19T02:05:00Z'), kind: 'uploads' });
      await expect(s.service.tick(now)).resolves.toEqual({
        ran: ['scheduled_weekly', 'scheduled_daily', 'uploads:scheduled_weekly', 'uploads:scheduled_daily'],
      });
      await expect(s.service.tick(now)).resolves.toEqual({ ran: [] });
      // كل نسخة بوسمها في Drive: الكاملة ثم الإيصالات
      expect(s.drive.uploadFile.mock.calls.map((c) => c[2])).toEqual(['weekly', 'daily', 'uploads-weekly', 'uploads-daily']);
    });

    it('a failing receipts copy does not stop the full one, and each slot is tracked per kind', async () => {
      const s = setup();
      s.settings.set('backup.schedule', { daily: true, weekly: false, hourUtc: 2, weekday: 0, keep: 7 });
      s.backups.exportUploadsTo.mockRejectedValue(new Error('uploads table unreadable'));
      await expect(s.service.tick(now)).resolves.toEqual({ ran: ['scheduled_daily', 'uploads:scheduled_daily:failed'] });
      // الكاملة نجحت فلا تُعاد؛ الإيصالات تُعاد في الدقائق التالية حتى حدّ المحاولات
      await expect(s.service.tick(now)).resolves.toEqual({ ran: ['uploads:scheduled_daily:failed'] });
      expect(s.runs.filter((r) => r.kind === 'main').map((r) => r.status)).toEqual(['SUCCEEDED']);
      // تنبيه الإيصالات مستقل: لا تغلقه النسخة الكاملة الناجحة
      expect(s.notices.notify).toHaveBeenCalledWith(expect.objectContaining({
        dedupeKey: 'backup.uploads.failed', title: 'فشل نسخ الإيصالات والصور', data: expect.objectContaining({ kind: 'uploads' }),
      }));
      expect((s.notices.resolve.mock.calls as unknown as string[][]).map((c) => c[0])).toEqual(['backup.failed']);

      // Drive لم يُربط (أو سُحب الإذن): كلتاهما تفشل وتُسجَّل، والمهمة لا تتوقف
      const off = setup();
      off.settings.set('backup.schedule', { daily: true, weekly: false, hourUtc: 2, weekday: 0, keep: 7 });
      off.drive.assertConfigured.mockImplementation(() => {
        throw new Error('Google Drive is not connected');
      });
      await expect(off.service.tick(now)).resolves.toEqual({ ran: ['scheduled_daily:failed', 'uploads:scheduled_daily:failed'] });
      expect(off.runs.map((r) => [r.kind, r.status])).toEqual([['main', 'FAILED'], ['uploads', 'FAILED']]);
    });

    it('retries a failed slot a few times, not forever, and leaves a running one alone', async () => {
      const s = setup();
      s.settings.set('backup.schedule', { daily: true, weekly: false, hourUtc: 2, weekday: 0, keep: 7 });
      s.drive.uploadFile.mockRejectedValue(new Error('Drive down'));
      for (let i = 0; i < MAX_TRIES_PER_SLOT; i++) {
        await expect(s.service.tick(now)).resolves.toEqual({ ran: ['scheduled_daily:failed', 'uploads:scheduled_daily:failed'] });
      }
      await expect(s.service.tick(now)).resolves.toEqual({ ran: [] });

      const busy = setup();
      busy.settings.set('backup.schedule', { daily: true, weekly: false, hourUtc: 2, weekday: 0, keep: 7 });
      busy.runs.push(run('scheduled_daily', 'RUNNING', '2026-10-20T08:00:00Z'));
      busy.runs.push({ ...run('scheduled_daily', 'RUNNING', '2026-10-20T08:00:00Z'), kind: 'uploads' });
      await expect(busy.service.tick(now)).resolves.toEqual({ ran: [] });
      // cut off by a restart long ago: tried again
      busy.runs[0].startedAt = new Date('2026-10-20T02:01:00Z');
      await expect(busy.service.tick(now)).resolves.toEqual({ ran: ['scheduled_daily'] });
    });

    it('is what the BullMQ job runs', async () => {
      const runs = { tick: jest.fn(() => Promise.resolve({ ran: [] })) };
      const p = new BackupProcessor(runs as never);
      await expect(p.process({ name: BACKUP_TICK_JOB } as never)).resolves.toEqual({ ran: [] });
      expect(() => p.process({ name: 'other' } as never)).toThrow('Unknown backups job "other"');
    });
  });

  it('gives the dashboard one overview', async () => {
    const s = setup({ BACKUP_ENCRYPTION_KEY: undefined });
    s.settings.set('backup.last_downloaded_at', '2026-10-19T00:00:00.000Z');
    s.runs.push({ id: 'r1', trigger: 'download', status: 'SUCCEEDED', startedAt: new Date('2026-10-19T00:00:00Z'), finishedAt: new Date('2026-10-19T00:00:05Z') });
    s.runs.push({ id: 'r2', trigger: 'scheduled_daily', status: 'FAILED', startedAt: new Date('2026-10-20T02:00:00Z') });
    const o = await s.service.overview();
    expect(o).toMatchObject({
      backupKey: { configured: false, problem: 'missing' },
      drive: { connected: true },
      schedule: DEFAULT_SCHEDULE,
      nextRuns: { daily: null, weekly: null },
      lastRun: { id: 'r2' },
      lastSuccessAt: new Date('2026-10-19T00:00:05Z'),
      lastDownloadAt: '2026-10-19T00:00:00.000Z',
      uploads: { files: 12, bytes: 3_500_000, lastRun: null, lastSuccessAt: null, lastSizeBytes: null },
    });

    // سجل الإيصالات منفصل: لا يغيّر «آخر نسخة ناجحة» للنسخة الكاملة
    s.runs.push({
      id: 'r3', kind: 'uploads', trigger: 'download', status: 'SUCCEEDED', sizeBytes: 4_000_000,
      startedAt: new Date('2026-10-20T03:00:00Z'), finishedAt: new Date('2026-10-20T03:01:00Z'),
    });
    s.prisma.upload.aggregate.mockResolvedValueOnce({ _count: { _all: 0 }, _sum: { size: null } });
    expect(await s.service.overview()).toMatchObject({
      lastRun: { id: 'r2' },
      lastSuccessAt: new Date('2026-10-19T00:00:05Z'),
      uploads: { files: 0, bytes: 0, lastRun: { id: 'r3' }, lastSuccessAt: new Date('2026-10-20T03:01:00Z'), lastSizeBytes: 4_000_000 },
    });
  });

  describe('receipts and images backup', () => {
    it('downloads it locked with the passphrase only, logged as its own kind', async () => {
      const s = setup();
      const passphrase = `test-${randomUUID()}`;
      const out = await s.service.uploadsDownload(passphrase, 'owner-1');
      const body = await buffer(out.body);

      expect(out.filename).toBe('patron-uploads-2026-10-20T08-15-30.patronbak');
      expect(body.toString('latin1')).not.toContain('payment_proof');
      expect((await decryptBackup(body, { passphrase })).toString()).toBe(UPLOADS_TEXT);
      expect(s.backups.exportTo).not.toHaveBeenCalled();
      expect(s.runs[0]).toMatchObject({
        kind: 'uploads', trigger: 'download', encrypted: true, status: 'SUCCEEDED', counts: { upload: 1 }, sizeBytes: body.length,
      });
      expect(s.audit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({ action: 'backup.uploads.download.encrypted', entityId: 'run-1' }));
      // وقت «آخر تنزيل» يخص النسخة الكاملة وحدها
      expect(s.settings.has('backup.last_downloaded_at')).toBe(false);
      expect(s.notices.resolve).toHaveBeenCalledWith('backup.uploads.failed');
    });

    it('goes to Drive under its own name and tag, trimmed by its own count', async () => {
      const s = setup();
      s.settings.set('backup.schedule', { ...DEFAULT_SCHEDULE, keep: 9, keepUploads: 2 });
      await s.service.toDrive('scheduled_weekly', null, 'uploads');
      const [name, , tag] = s.drive.uploadFile.mock.calls[0];
      expect(name).toBe('patron-uploads-weekly-2026-10-20T08-15-30.patronbak');
      expect(tag).toBe('uploads-weekly');
      expect((await decryptBackup(s.uploads[0].bytes, { keyHex: s.key })).toString()).toBe(UPLOADS_TEXT);
      expect(s.drive.prune).toHaveBeenCalledWith('uploads-weekly', 2);
      expect(s.runs[0]).toMatchObject({ kind: 'uploads', trigger: 'scheduled_weekly', destination: 'google_drive', status: 'SUCCEEDED' });

      await s.service.sendToDriveNow('owner-1', 'uploads');
      expect(s.drive.uploadFile.mock.calls[1][2]).toBe('uploads-manual');
      expect(s.audit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({ action: 'backup.uploads.drive.run', actorId: 'owner-1' }));
    });

    it('checks a receipts file in the same dry run, and says which kind it is', async () => {
      const s = setup();
      await s.service.toDrive('manual_drive', null, 'uploads');
      const res = await s.service.verify(await onDisk(s.uploads[0].bytes));
      expect(res).toMatchObject({ ok: true, kind: 'uploads', encrypted: true, version: 1, counts: { upload: 1 }, totalRows: 1, problems: [] });
      await expect(s.service.verify(await onDisk(Buffer.from(JSON.stringify(FILE))))).resolves.toMatchObject({ kind: 'main' });
    });
  });

  it('removes the temp file when the upload fails', async () => {
    const s = setup();
    let path = '';
    s.drive.uploadFile.mockImplementationOnce((_name, p) => {
      path = p;
      return Promise.reject(new Error('Drive down'));
    });
    await expect(s.service.toDrive('manual_drive')).rejects.toThrow('Drive down');
    expect(path).not.toBe('');
    expect(existsSync(path)).toBe(false);
  });

  describe('verify', () => {
    it('checks a plain file and counts its rows, writing nothing', async () => {
      const s = setup();
      const bytes = Buffer.from(JSON.stringify(FILE));
      await expect(s.service.verify(await onDisk(bytes))).resolves.toMatchObject({
        ok: true, encrypted: false, version: 3, totalRows: 3, sizeBytes: bytes.length, sha256: sha256Hex(bytes), problems: [],
      });
      expect(s.prisma.backupRun.create).not.toHaveBeenCalled();
      expect(s.prisma.systemSetting.upsert).not.toHaveBeenCalled();
    });

    it('opens a passphrase file, and a scheduled copy with this server key', async () => {
      const s = setup();
      const passphrase = `test-${randomUUID()}`;
      const locked = await onDisk(await encryptWithPassphrase(Buffer.from(JSON.stringify(FILE)), passphrase, { N: 2 ** 14, r: 8, p: 1 }));
      await expect(s.service.verify(locked, passphrase)).resolves.toMatchObject({ ok: true, encrypted: true, counts: { user: 2 } });
      expect(await errCode(s.service.verify(locked, `${passphrase}!`))).toBe('WRONG_PASSPHRASE_OR_DAMAGED');
      expect(await errCode(s.service.verify(locked))).toBe('PASSPHRASE_REQUIRED');

      await s.service.toDrive('manual_drive');
      const scheduled = await onDisk(s.uploads[0].bytes);
      await expect(s.service.verify(scheduled)).resolves.toMatchObject({ ok: true, encrypted: true });
      expect(await errCode(setup().service.verify(scheduled))).toBe('WRONG_KEY');
      const badKey = setup({ BACKUP_ENCRYPTION_KEY: 'zz' });
      await expect(badKey.service.verify(scheduled)).rejects.toThrow('on this server is not 64 hex');
    });

    it('calls a damaged or cut encrypted file damaged', async () => {
      const s = setup();
      await s.service.toDrive('manual_drive');
      const good = s.uploads[0].bytes;
      const flipped = Buffer.from(good);
      flipped[flipped.length - 30] ^= 0xff;
      expect(await errCode(s.service.verify(await onDisk(flipped)))).toBe('WRONG_PASSPHRASE_OR_DAMAGED');
      const cut = good.subarray(0, good.indexOf(0x0a) + 8);
      expect(await errCode(s.service.verify(await onDisk(cut)))).toBe('WRONG_PASSPHRASE_OR_DAMAGED');
    });

    it('reports what is wrong with a file that would not restore', async () => {
      const s = setup();
      const res = await s.service.verify(await onDisk(Buffer.from(JSON.stringify({ version: 1, tables: {} }))));
      expect(res.ok).toBe(false);
      expect(res.problems[0]).toContain('found version 1');
      expect(await errCode(s.service.verify(await onDisk(Buffer.from('not a backup'))))).toBe('NOT_A_BACKUP');
      expect(await errCode(s.service.verify(await onDisk(Buffer.from(JSON.stringify(FILE).slice(0, -1)))))).toBe('NOT_A_BACKUP');
    });
  });
});
