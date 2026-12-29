import { readFileSync } from 'fs';
import { join } from 'path';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { ENCRYPTED_TARGETS, KeyRotationService } from '../../src/modules/admin-tools/key-rotation.service';

const OLD = 'a'.repeat(64);
const NEW = 'c'.repeat(64);
const OWNER = { id: 'own', roles: ['super_admin'] };

const errorOf = (p: Promise<unknown>) =>
  p.then(() => 'no error', (e: any) => e?.response?.error ?? e?.message);

describe('KeyRotationService', () => {
  const oldCrypto = new CryptoService({ getOrThrow: () => OLD } as any);
  let crypto: CryptoService;
  let prisma: any;
  let service: KeyRotationService;
  let rows: Record<string, Array<{ id: string; v: string }>>;

  beforeEach(() => {
    crypto = new CryptoService({ getOrThrow: () => NEW, get: () => OLD } as any);
    // جدول المستخدمين: نص بالقديم ونص بالجديد ونص تالف؛ باقي المواضع فارغة
    rows = {
      users: [
        { id: '1', v: oldCrypto.encrypt('secret-old') },
        { id: '2', v: crypto.encrypt('secret-new') },
        { id: '3', v: 'not.a.cipher' },
      ],
    };
    prisma = {
      $queryRaw: jest.fn().mockImplementation((sql: any) => {
        const text: string = sql.sql ?? sql.strings?.join('?') ?? '';
        const table = /FROM "([a-z_]+)"/.exec(text)?.[1] ?? '';
        const after = sql.values?.[0] ?? '';
        return Promise.resolve((rows[table] ?? []).filter((r) => r.id > after));
      }),
      $executeRaw: jest.fn().mockResolvedValue(1),
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    service = new KeyRotationService(prisma, crypto);
  });

  it('is for the owner only', async () => {
    await expect(errorOf(service.status({ roles: ['admin'] }))).resolves.toBe('OWNER_ONLY');
    await expect(errorOf(service.reencrypt({ roles: ['admin'] }, {}))).resolves.toBe('OWNER_ONLY');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('status counts current, old and unreadable without writing anything', async () => {
    const s = await service.status(OWNER);
    expect(s.previousKeys).toBe(1);
    expect(s.targets.find((t) => t.key === 'twoFa')).toMatchObject({ total: 3, current: 1, old: 1, unreadable: 1, reencrypted: 0 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('re-encrypts only what is on the old key, with the new key, only if unchanged since read, and audits it', async () => {
    const r = await service.reencrypt(OWNER, { ip: '1.1.1.1' });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$executeRaw.mock.calls[0][0];
    const newValue = sql.values[0];
    expect(crypto.open(newValue)).toEqual({ plain: 'secret-old', keyIndex: 0 });
    // الشرط يتضمن النص القديم: تعديل متزامن لا يُكتب فوقه
    expect(sql.values).toContain(rows.users[0].v);
    expect(r.totals).toMatchObject({ reencrypted: 1, old: 0, unreadable: 1 });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({ userId: 'own', action: 'security.reencrypted' });
  });

  it('refuses when no previous key is set on the server', async () => {
    service = new KeyRotationService(prisma, new CryptoService({ getOrThrow: () => NEW } as any));
    await expect(errorOf(service.reencrypt(OWNER, {}))).resolves.toBe('NO_PREVIOUS_KEY');
  });

  it('covers every encrypted column of the schema', () => {
    // عمود جديد ينتهي بـ Enc في المخطط يجب أن يُضاف إلى ENCRYPTED_TARGETS
    const schema = readFileSync(join(__dirname, '../../prisma/schema.prisma'), 'utf8');
    const encCols = [...schema.matchAll(/^\s+(\w+Enc)\s+String/gm)].map((m) => m[1]);
    const covered = ENCRYPTED_TARGETS.map((t) => t.read.replace(/"/g, ''));
    for (const c of encCols) expect(covered).toContain(c);
  });
});
