import { Prisma } from '@prisma/client';
import { Writable } from 'stream';
import {
  BACKUP_TABLES, BACKUP_VERSION, BackupFile, BackupService, EXPORT_PAGE_SIZE, inspectBackup,
} from '../../src/modules/admin-tools/backup.service';

type Row = Record<string, unknown>;

/** شروط الصفحات التي يرسلها التصدير: `{ k: { gt } }` والمساواة وAND / OR. */
function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, v]) => {
    if (k === 'AND') return (v as Row[]).every((w) => matches(row, w));
    if (k === 'OR') return (v as Row[]).some((w) => matches(row, w));
    if (v && typeof v === 'object' && 'gt' in v) return String(row[k]) > String((v as { gt: unknown }).gt);
    return row[k] === v;
  });
}

/** جدول وهمي يعطي الصفحات كما يفعل Postgres: تصفية ثم ترتيب بالمفاتيح ثم take. */
function pagingDelegate(rows: Row[], calls: Row[]) {
  return {
    count: jest.fn(() => Promise.resolve(rows.length)),
    findMany: jest.fn((args: { where?: Row; orderBy: Array<Record<string, string>>; take?: number }) => {
      calls.push(args);
      const keys = args.orderBy.map((o) => Object.keys(o)[0]);
      const cmp = (a: Row, b: Row) => {
        for (const k of keys) if (a[k] !== b[k]) return String(a[k]) < String(b[k]) ? -1 : 1;
        return 0;
      };
      return Promise.resolve(rows.filter((r) => matches(r, args.where)).sort(cmp).slice(0, args.take ?? rows.length));
    }),
  };
}

/** Every delegate the backup reads or writes, answering from a per-model row list. */
function fakePrisma(rows: Record<string, Array<Record<string, unknown>>> = {}, counts = { orders: 0, users: 0 }) {
  const created: Record<string, unknown[]> = {};
  const deleted: string[] = [];
  const updated: Array<{ model: string; args: unknown }> = [];
  const delegate = (model: string) => ({
    findMany: jest.fn(() => Promise.resolve(rows[model] ?? [])),
    count: jest.fn(() => Promise.resolve((rows[model] ?? []).length)),
    createMany: jest.fn(({ data }: { data: unknown[] }) => {
      created[model] = data;
      return Promise.resolve({ count: data.length });
    }),
    deleteMany: jest.fn(() => {
      deleted.push(model);
      return Promise.resolve({ count: 0 });
    }),
    updateMany: jest.fn((args: unknown) => {
      updated.push({ model, args });
      return Promise.resolve({ count: 1 });
    }),
  });
  const models = [...BACKUP_TABLES];
  // داخل المعاملة يجيب كل جدول من صفوفه؛ خارجها يرى فحص الاستعادة (القاعدة فارغة؟) `counts`
  const tx: Record<string, ReturnType<typeof delegate>> = Object.fromEntries(models.map((m) => [m, delegate(m)]));
  const prisma: Record<string, unknown> = {
    ...tx,
    order: { ...tx.order, count: jest.fn(() => Promise.resolve(counts.orders)) },
    user: { ...tx.user, count: jest.fn(() => Promise.resolve(counts.users)) },
  };
  prisma.$transaction = jest.fn((fn: (t: unknown) => unknown) => fn(tx));
  return { prisma, tx, created, deleted, updated };
}

describe('BackupService', () => {
  it('exports every table, without password hashes, 2FA secrets, sensitive inputs or secret settings', async () => {
    const { prisma } = fakePrisma({
      user: [{ id: 'u1', fullName: 'A', passwordHash: '$argon2id$x', twoFaSecretEnc: 'enc' }],
      order: [{ id: 'o1', quoteId: 'q1', adminNote: 'kept' }],
      orderInput: [
        { id: 'i1', fieldKey: 'player', value: '123', isSensitive: false },
        { id: 'i2', fieldKey: 'pin', value: 'enc:1234', isSensitive: true },
      ],
      productCode: [{ id: 'c1', codeEnc: 'iv.tag.ct' }],
      systemSetting: [{ key: 'platform.name', value: 'patron' }, { key: 'payments.stripe_secret', value: 'sk' }, { key: 'supplier.intl_airtime.lock', value: { by: 'x' } }],
    });
    const file = await new BackupService(prisma as never).export();

    expect(file.version).toBe(BACKUP_VERSION);
    expect(file.tables.user[0]).toEqual({ id: 'u1', fullName: 'A' });
    // the order keeps its note but not the quote it pointed at (quotes are not backed up)
    expect(file.tables.order[0]).toEqual({ id: 'o1', quoteId: null, adminNote: 'kept' });
    expect(file.tables.orderInput.map((i) => i.value)).toEqual(['123', '']);
    expect(file.tables.productCode[0].codeEnc).toBe('iv.tag.ct');
    expect(file.tables.systemSetting.map((s) => s.key)).toEqual(['platform.name']);
    expect(file.counts).toMatchObject({ user: 1, order: 1, systemSetting: 1 });
  });

  it('restores in dependency order into an empty database, replacing what migrations seeded', async () => {
    const { prisma, created, deleted } = fakePrisma();
    const file: BackupFile = {
      version: BACKUP_VERSION,
      exportedAt: '2026-10-20T00:00:00.000Z',
      counts: {},
      tables: {
        currency: [{ code: 'MRU' }],
        fxRate: [{ id: 'r1' }],
        user: [{ id: 'u1', email: 'owner@shop.test' }],
        order: [{ id: 'o1' }],
        payment: [{ id: 'p1', rawResponse: null }],
        systemSetting: [{ key: 'a', value: 1 }],
      },
    };

    const written = await new BackupService(prisma as never).restore(file, { ownerEmail: 'owner@shop.test', ownerPasswordHash: 'h' });

    expect(written).toMatchObject({ currency: 1, fxRate: 1, user: 1, order: 1, payment: 1, systemSetting: 1, product: 0, favorite: 0 });
    expect(deleted).toEqual(['systemSetting', 'fxRate', 'currency']);
    // a null JSON column is written as a database NULL
    expect((created.payment[0] as { rawResponse: unknown }).rawResponse).toBe(Prisma.DbNull);
    expect((prisma.user as { updateMany: jest.Mock }).updateMany).toHaveBeenCalledWith({
      where: { email: 'owner@shop.test', passwordHash: null },
      data: { passwordHash: 'h' },
    });
  });

  it('refuses a database that has customers or orders, and a file that is not a backup', async () => {
    const busy = fakePrisma({}, { orders: 1, users: 0 });
    const file = { version: BACKUP_VERSION, exportedAt: '', counts: {}, tables: {} } as BackupFile;
    await expect(new BackupService(busy.prisma as never).restore(file)).rejects.toThrow('empty database');
    await expect(new BackupService(fakePrisma().prisma as never).restore({ version: 1 } as never)).rejects.toThrow('version 2 or 3 or 4');
  });

  it('carries passkeys as text and brings their bytes and counter back', async () => {
    const key = Buffer.from([1, 2, 3, 250]);
    const { prisma } = fakePrisma({ passkey: [{ id: 'k1', userId: 'u1', publicKey: new Uint8Array(key), counter: BigInt(7) }] });
    const file = JSON.parse(JSON.stringify(await new BackupService(prisma as never).export())) as BackupFile;
    expect(file.tables.passkey[0]).toEqual({ id: 'k1', userId: 'u1', publicKey: key.toString('base64'), counter: '7' });

    const target = fakePrisma();
    await new BackupService(target.prisma as never).restore(file);
    const row = target.created.passkey[0] as { publicKey: Buffer; counter: bigint };
    expect(Buffer.compare(row.publicKey, key)).toBe(0);
    expect(row.counter).toBe(BigInt(7));
  });

  it('leaves the Google Drive connection and the new private tables out', async () => {
    const { prisma } = fakePrisma({
      systemSetting: [{ key: 'backup.gdrive.folder_id', value: 'f' }, { key: 'backup.schedule', value: {} }],
    });
    const file = await new BackupService(prisma as never).export();
    expect(file.tables.systemSetting.map((s) => s.key)).toEqual(['backup.schedule']);
    for (const model of ['staffNotification', 'staffNotificationPref', 'webAuthnChallenge', 'backupRun']) {
      expect(BACKUP_TABLES).not.toContain(model);
    }
  });

  it('restores agents before the orders that name them and links referred customers afterwards', async () => {
    const order = BACKUP_TABLES;
    const before = (a: string, b: string) => expect(order.indexOf(a)).toBeLessThan(order.indexOf(b));
    before('user', 'agent');
    before('agent', 'order');
    before('agent', 'agentPayout');
    before('agentPayout', 'commission');
    before('order', 'commission');
    before('usdtOrder', 'usdtOrderEvent');
    before('user', 'passkey');

    const { prisma, created, updated } = fakePrisma();
    const file: BackupFile = {
      version: BACKUP_VERSION,
      exportedAt: '2026-10-20T00:00:00.000Z',
      counts: {},
      tables: {
        user: [
          { id: 'u1', referredByAgentId: null },
          { id: 'u2', referredByAgentId: 'a1' },
          { id: 'u3', referredByAgentId: 'a1' },
        ],
        agent: [{ id: 'a1', userId: 'u1' }],
      },
    };
    await new BackupService(prisma as never).restore(file);
    expect((created.user as Array<{ referredByAgentId: unknown }>).every((u) => u.referredByAgentId === null)).toBe(true);
    expect(updated).toEqual([
      { model: 'user', args: { where: { id: { in: ['u2', 'u3'] } }, data: { referredByAgentId: 'a1' } } },
    ]);
  });

  it('holds wallet top-ups after the users and the ledger line they point at', () => {
    const order = BACKUP_TABLES;
    expect(order).toContain('walletTopup');
    expect(order.indexOf('user')).toBeLessThan(order.indexOf('walletTopup'));
    expect(order.indexOf('walletTransaction')).toBeLessThan(order.indexOf('walletTopup'));
  });

  it('holds the markets and intelligence tables, each after the one it points at', async () => {
    const order = BACKUP_TABLES;
    const before = (a: string, b: string) => expect(order.indexOf(a)).toBeLessThan(order.indexOf(b));
    for (const model of ['marketCountry', 'marketPaymentMethod', 'productMarketRule', 'discovery', 'discoveryDecision', 'agentRun']) {
      expect(order).toContain(model);
    }
    before('marketCountry', 'marketPaymentMethod');
    before('marketCountry', 'productMarketRule');
    before('discovery', 'discoveryDecision');

    // the countries a migration seeded are replaced by the backup's; a null Json column becomes DbNull
    const { prisma, created, deleted } = fakePrisma();
    const written = await new BackupService(prisma as never).restore({
      version: BACKUP_VERSION,
      exportedAt: '2026-10-20T00:00:00.000Z',
      counts: {},
      tables: {
        marketCountry: [{ code: 'ML', enabled: true }],
        marketPaymentMethod: [{ id: 'm1', countryCode: 'ML', sources: [] }],
        discovery: [{ id: 'd1', evidence: [], testResults: null }],
        discoveryDecision: [{ id: 'dd1', discoveryId: 'd1' }],
        agentRun: [{ id: 'r1', details: null }],
      },
    });
    expect(deleted).toEqual(['marketCountry']);
    expect(written).toMatchObject({ marketCountry: 1, marketPaymentMethod: 1, productMarketRule: 0, discovery: 1, discoveryDecision: 1, agentRun: 1 });
    expect((created.discovery[0] as { testResults: unknown }).testResults).toBe(Prisma.DbNull);
    expect((created.agentRun[0] as { details: unknown }).details).toBe(Prisma.DbNull);
  });

  it('keeps the seeded countries when restoring a file from before the markets tables', async () => {
    const { prisma, deleted } = fakePrisma();
    await new BackupService(prisma as never).restore({
      version: BACKUP_VERSION, exportedAt: '2026-10-19T00:00:00.000Z', counts: {}, tables: { user: [{ id: 'u1' }] },
    });
    expect(deleted).not.toContain('marketCountry');
  });

  it('holds the audit log after the users it names, with secrets hidden again, and keeps USDT proof links', async () => {
    const order = BACKUP_TABLES;
    expect(order.indexOf('user')).toBeLessThan(order.indexOf('auditLog'));
    expect(BACKUP_VERSION).toBe(4);
    const { prisma } = fakePrisma({
      auditLog: [
        { id: 'l1', userId: 'u1', action: 'payment.approve', entityType: 'Payment', entityId: 'p1', before: null, after: { status: 'CAPTURED' } },
        // صف قديم كُتب مباشرة دون حجب: لا يخرج منه سرّ
        { id: 'l2', userId: null, action: 'user.update', entityType: 'User', before: { passwordHash: '$argon2id$x', name: 'A' }, after: null },
      ],
      usdtOrder: [{ id: 'q1', proofUploadId: '00000000-0000-4000-8000-000000000001' }],
    });
    const file = JSON.parse(JSON.stringify(await new BackupService(prisma as never).export())) as BackupFile;
    expect(file.tables.auditLog).toEqual([
      { id: 'l1', userId: 'u1', action: 'payment.approve', entityType: 'Payment', entityId: 'p1', before: null, after: { status: 'CAPTURED' } },
      { id: 'l2', userId: null, action: 'user.update', entityType: 'User', before: { passwordHash: '[REDACTED]', name: 'A' }, after: null },
    ]);
    expect(file.tables.usdtOrder[0].proofUploadId).toBe('00000000-0000-4000-8000-000000000001');

    const target = fakePrisma();
    const written = await new BackupService(target.prisma as never).restore(file);
    expect(written).toMatchObject({ auditLog: 2, usdtOrder: 1 });
    expect((target.created.auditLog[0] as { before: unknown }).before).toBe(Prisma.DbNull);
    expect((target.created.usdtOrder[0] as { proofUploadId: unknown }).proofUploadId).toBe('00000000-0000-4000-8000-000000000001');
  });

  it('still restores a version-3 file (no audit log)', async () => {
    const { prisma } = fakePrisma();
    const written = await new BackupService(prisma as never).restore({
      version: 3, exportedAt: '2026-12-01T00:00:00.000Z', counts: { user: 1 }, tables: { user: [{ id: 'u1' }], usdtOrder: [{ id: 'q1', proofUploadId: null }] },
    });
    expect(written).toMatchObject({ user: 1, usdtOrder: 1, auditLog: 0 });
  });

  it('will not take the receipts file for a full backup', async () => {
    const file = { kind: 'patron-uploads', version: 1, exportedAt: '', counts: { upload: 0 }, tables: { upload: [] } };
    await expect(new BackupService(fakePrisma().prisma as never).restore(file as never)).rejects.toThrow('restore the full backup first');
  });

  it('still restores a version-2 file (no V2 tables)', async () => {
    const { prisma } = fakePrisma();
    const written = await new BackupService(prisma as never).restore({
      version: 2, exportedAt: '2026-10-19T00:00:00.000Z', counts: { user: 1 }, tables: { user: [{ id: 'u1' }] },
    });
    expect(written).toMatchObject({ user: 1, agent: 0, commission: 0, usdtOrder: 0 });
  });
});

describe('BackupService export as a stream', () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('reads big tables in keyset pages and writes the same bytes JSON.stringify wrote', async () => {
    const n = EXPORT_PAGE_SIZE * 2 + 37;
    const ledger = Array.from({ length: n }, (_, i) => ({ id: id(n - i), amount: String(i), note: 'تحويل "مرة" \\ ثانية' }));
    const grants = Array.from({ length: EXPORT_PAGE_SIZE + 1 }, (_, i) => ({ roleId: id(i % 3), permissionId: id(i) }));
    const { prisma, tx } = fakePrisma({ currency: [{ code: 'MRU' }, { code: 'USD' }], systemSetting: [{ key: 'b', value: 1 }, { key: 'a.secret', value: 2 }] });
    const ledgerCalls: Row[] = [];
    const grantCalls: Row[] = [];
    (tx as Record<string, unknown>).walletTransaction = pagingDelegate(ledger, ledgerCalls);
    (tx as Record<string, unknown>).rolePermission = pagingDelegate(grants, grantCalls);

    const chunks: string[] = [];
    const summary = await new BackupService(prisma as never).exportTo([
      new Writable({
        write(chunk: Buffer, _enc, done) {
          chunks.push(chunk.toString());
          done();
        },
      }),
    ]);
    const text = chunks.join('');

    // لقطة واحدة للأعداد والصفوف
    expect((prisma.$transaction as jest.Mock).mock.calls[0][1]).toMatchObject({ isolationLevel: 'RepeatableRead' });
    // ثلاث صفحات من السجل، كل واحدة بعد آخر id في سابقتها
    expect(ledgerCalls).toHaveLength(3);
    expect(ledgerCalls.map((c) => c.take)).toEqual([EXPORT_PAGE_SIZE, EXPORT_PAGE_SIZE, EXPORT_PAGE_SIZE]);
    expect(ledgerCalls[0].where).toBeUndefined();
    expect(ledgerCalls[1].where).toEqual({ AND: [{}, { id: { gt: id(EXPORT_PAGE_SIZE) } }] });
    // المفتاح المركّب يُقرأ بعموديه
    expect(grantCalls[1].where).toMatchObject({ AND: [{}, { OR: [{ roleId: { gt: expect.any(String) } }, { roleId: expect.any(String), permissionId: { gt: expect.any(String) } }] }] });

    // ما كان التصدير القديم يبنيه في الذاكرة ثم يحوّله نصًا دفعة واحدة: البايتات نفسها
    const parsed = JSON.parse(text) as BackupFile;
    const expected = {
      version: BACKUP_VERSION,
      exportedAt: summary.exportedAt,
      counts: summary.counts,
      tables: parsed.tables,
    };
    expect(text).toBe(JSON.stringify(expected));
    expect(Object.keys(parsed)).toEqual(['version', 'exportedAt', 'counts', 'tables']);
    expect(Object.keys(parsed.tables)).toEqual([...BACKUP_TABLES]);
    expect(parsed.tables.walletTransaction).toHaveLength(n);
    expect(new Set(parsed.tables.walletTransaction.map((r) => r.id)).size).toBe(n);
    expect(parsed.tables.rolePermission).toHaveLength(grants.length);
    expect(parsed.tables.systemSetting).toEqual([{ key: 'b', value: 1 }]);
    expect(summary.counts).toMatchObject({ walletTransaction: n, rolePermission: grants.length, systemSetting: 1, currency: 2 });
    expect(inspectBackup(parsed).ok).toBe(true);
  });

  it('fails rather than write a file whose counts do not match its rows', async () => {
    const { prisma, tx } = fakePrisma({ currency: [{ code: 'USD' }], order: [{ id: 'o1' }] });
    (tx.order.count as jest.Mock).mockResolvedValue(2);
    await expect(new BackupService(prisma as never).export()).rejects.toThrow('Table order changed while it was read (2 counted, 1 read)');
  });
});

describe('inspectBackup', () => {
  const good = (): BackupFile => ({
    version: BACKUP_VERSION,
    exportedAt: '2026-10-20T00:00:00.000Z',
    counts: { currency: 1, user: 2 },
    tables: { currency: [{ code: 'USD' }], user: [{ id: 'a' }, { id: 'b' }] },
  });

  it('counts the rows per table of a sound file', () => {
    const check = inspectBackup(good());
    expect(check).toMatchObject({ ok: true, kind: 'main', version: BACKUP_VERSION, exportedAt: '2026-10-20T00:00:00.000Z', totalRows: 3, problems: [] });
    expect(check.counts).toMatchObject({ currency: 1, user: 2, order: 0 });
  });

  it('names what is wrong', () => {
    const f = good() as unknown as Record<string, unknown> & BackupFile;
    f.counts.user = 5;
    (f.tables as Record<string, unknown>).order = 'x';
    f.tables.mystery = [];
    const check = inspectBackup(f);
    expect(check.ok).toBe(false);
    expect(check.problems).toEqual([
      'Table user announces 5 rows but holds 2',
      'Table order is not a list of rows',
      'Unknown table mystery',
    ]);
    expect(inspectBackup({ version: 9, tables: {} }).problems).toEqual([
      'Not a patron backup this version can restore (found version 9, expected 2 or 3 or 4)',
      'The file holds no currencies: a real shop always has some',
    ]);
    expect(inspectBackup(null)).toMatchObject({ ok: false, kind: 'main', version: null, exportedAt: null });
    expect(inspectBackup({ ...good(), kind: 'something-else' }).problems).toEqual(['Unknown kind of backup file (something-else)']);
    expect(inspectBackup(null).problems).toContain('The file has no tables');
  });
});

describe('inspectBackup on a receipts file', () => {
  const file = (rows: unknown, extra: Record<string, unknown> = {}) => ({
    kind: 'patron-uploads', version: 1, exportedAt: '2026-12-18T00:00:00.000Z', counts: { upload: 2 }, tables: { upload: rows }, ...extra,
  });

  it('counts the images of a sound file', () => {
    expect(inspectBackup(file([{ id: 'a' }, { id: 'b' }]))).toEqual({
      ok: true, kind: 'uploads', version: 1, exportedAt: '2026-12-18T00:00:00.000Z', counts: { upload: 2 }, totalRows: 2, problems: [],
    });
  });

  it('names what is wrong', () => {
    expect(inspectBackup(file([{ id: 'a' }])).problems).toEqual(['Table upload announces 2 rows but holds 1']);
    expect(inspectBackup(file('x')).problems).toEqual(['Table upload is not a list of rows']);
    expect(inspectBackup(file([], { version: 7, counts: {}, tables: { upload: [], user: [] } })).problems).toEqual([
      'Not a receipts backup this version can restore (found version 7, expected 1)',
      'Unknown table user',
    ]);
    expect(inspectBackup({ kind: 'patron-uploads' })).toMatchObject({ ok: false, kind: 'uploads', version: null, problems: expect.arrayContaining(['The file has no tables']) });
  });
});
