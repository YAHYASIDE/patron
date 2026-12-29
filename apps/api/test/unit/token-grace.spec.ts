import { createHash, randomBytes } from 'crypto';
import { ROTATION_GRACE_MS, TokenService } from '../../src/modules/auth/token.service';

/**
 * تدوير رموز التجديد على قاعدة وهمية بسيطة في الذاكرة (تطابق حقول where كما هي)، لإعادة
 * إنتاج تسلسلات الطلبات المتوازية التي وجدتها المراجعة: لا يجوز أن يخرج المالك من كل أجهزته.
 */
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

function fakeDb() {
  const rows: any[] = [];
  const user = { id: 'u1', email: 'owner@x', isActive: true, isBlocked: false, deletedAt: null };
  const match = (r: any, w: any) => Object.entries(w).every(([k, v]) => (v === null ? r[k] == null : r[k] === v));
  const refreshToken = {
    create: ({ data }: any) => { const r = { id: `t${rows.length}`, revokedAt: null, replacedBy: null, ...data }; rows.push(r); return Promise.resolve(r); },
    findUnique: ({ where }: any) => {
      const r = rows.find((x) => (where.tokenHash ? x.tokenHash === where.tokenHash : x.id === where.id));
      return Promise.resolve(r ? { ...r, user } : null);
    },
    update: ({ where, data }: any) => Promise.resolve(Object.assign(rows.find((x) => x.id === where.id), data)),
    updateMany: ({ where, data }: any) => {
      const hit = rows.filter((r) => match(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return Promise.resolve({ count: hit.length });
    },
  };
  const prisma: any = { refreshToken, userRole: { findMany: () => Promise.resolve([]) } };
  prisma.$transaction = (fn: any) => fn(prisma);
  return { prisma, rows };
}

const mk = () => {
  const { prisma, rows } = fakeDb();
  const crypto = { sha256, randomToken: () => randomBytes(8).toString('hex') };
  const config = { getOrThrow: () => 's', get: (k: string) => (k === 'jwt.accessTtl' ? '15m' : '30d') };
  const metrics = { tokenReuseDetected: { inc: jest.fn() } };
  const svc = new TokenService({ signAsync: () => Promise.resolve('jwt') } as any, config as any, prisma, crypto as any, metrics as any);
  const live = () => rows.filter((r) => !r.revokedAt);
  const rowOf = (raw: string) => rows.find((r) => r.tokenHash === sha256(raw));
  return { svc, rows, live, rowOf, metrics };
};

describe('refresh-token grace window (parallel refreshes of one device)', () => {
  it('is 60 seconds (the phone app waits up to 45 s, plus a cold start)', () => {
    expect(ROTATION_GRACE_MS).toBe(60_000);
  });

  it('three parallel refreshes with the same token: the third is refused alone, nobody is signed out elsewhere', async () => {
    const { svc, live, metrics } = mk();
    const other = await svc.issue('u1', 'owner@x'); // تطبيق المالك على الهاتف مثلًا
    const t0 = await svc.issue('u1', 'owner@x');
    await svc.rotate(t0.refreshToken);
    const b = await svc.rotate(t0.refreshToken);
    await expect(svc.rotate(t0.refreshToken)).rejects.toMatchObject({ response: { error: 'SESSION_ENDED' } });

    expect(metrics.tokenReuseDetected.inc).not.toHaveBeenCalled();
    // الجهاز الآخر حيّ، وللجلسة رمز حيّ واحد (آخر ما صدر)
    await expect(svc.rotate(other.refreshToken)).resolves.toHaveProperty('accessToken');
    await expect(svc.rotate(b.refreshToken)).resolves.toHaveProperty('accessToken');
    expect(live()).toHaveLength(2);
  });

  it('the device kept the response that lost: refreshing with it later ends that device only', async () => {
    const { svc, live, rowOf, metrics } = mk();
    const other = await svc.issue('u1', 'owner@x');
    const t0 = await svc.issue('u1', 'owner@x');
    const a = await svc.rotate(t0.refreshToken);
    await svc.rotate(t0.refreshToken);
    // بعد ربع ساعة يقدّم الجهاز الرد الذي خسر
    rowOf(a.refreshToken).revokedAt = new Date(Date.now() - 15 * 60_000);
    await expect(svc.rotate(a.refreshToken)).rejects.toMatchObject({ response: { error: 'SESSION_ENDED' } });

    expect(metrics.tokenReuseDetected.inc).not.toHaveBeenCalled();
    expect(live().map((r) => r.sessionId)).toEqual([rowOf(other.refreshToken).sessionId]);
  });

  it('a thief replaying within the window loses the session as soon as the victim refreshes', async () => {
    const { svc, live, rowOf } = mk();
    const other = await svc.issue('u1', 'owner@x');
    const t0 = await svc.issue('u1', 'owner@x');
    const victim = await svc.rotate(t0.refreshToken);
    const thief = await svc.rotate(t0.refreshToken);
    await expect(svc.rotate(victim.refreshToken)).rejects.toMatchObject({ response: { error: 'SESSION_ENDED' } });
    await expect(svc.rotate(thief.refreshToken)).rejects.toThrow();
    expect(live().map((r) => r.id)).toEqual([rowOf(other.refreshToken).id]);
  });

  it('replaying a token whose successor was really used is theft: every session ends', async () => {
    const { svc, live, metrics } = mk();
    await svc.issue('u1', 'owner@x');
    const t0 = await svc.issue('u1', 'owner@x');
    const t1 = await svc.rotate(t0.refreshToken);
    await svc.rotate(t1.refreshToken);
    await expect(svc.rotate(t0.refreshToken)).rejects.toThrow(/reuse detected/);
    expect(live()).toHaveLength(0);
    expect(metrics.tokenReuseDetected.inc).toHaveBeenCalled();
  });

  it('a replay outside the window is theft', async () => {
    const { svc, live, rowOf } = mk();
    await svc.issue('u1', 'owner@x');
    const t0 = await svc.issue('u1', 'owner@x');
    await svc.rotate(t0.refreshToken);
    rowOf(t0.refreshToken).revokedAt = new Date(Date.now() - ROTATION_GRACE_MS - 1_000);
    await expect(svc.rotate(t0.refreshToken)).rejects.toThrow(/reuse detected/);
    expect(live()).toHaveLength(0);
  });
});
