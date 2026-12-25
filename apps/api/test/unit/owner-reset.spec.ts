import { createHash } from 'crypto';
import { issueOwnerResetCode } from '../../src/bootstrap/owner-reset';
import { CodesService } from '../../src/modules/auth/codes.service';
import { CaptureSmsSender, OwnerRelaySmsSender, SmsSender } from '../../src/modules/auth/senders/sms-sender';
import { CaptureEmailSender, DisabledEmailSender, EmailSender } from '../../src/modules/auth/senders/email-sender';
import { captureOutbox } from '../../src/modules/auth/senders/capture-outbox';

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

/** مخرج طوارئ المالك: رمز إعادة تعيين بالقناة المعتادة، أو يُطبع وحده في طرفية الخادم. */
describe('owner break-glass reset code', () => {
  let prisma: any;
  let crypto: any;
  const owner = { id: 'own', email: 'owner@shop.mr', phone: null as string | null, locale: 'ar' };

  const codes = (sms: SmsSender = new OwnerRelaySmsSender(), email: EmailSender = new DisabledEmailSender()) =>
    new CodesService(prisma, crypto, { get: () => undefined } as any, sms, email, { notifyOnce: jest.fn() } as any);

  beforeEach(() => {
    captureOutbox.clear();
    prisma = {
      user: { findMany: jest.fn().mockResolvedValue([owner]) },
      verificationToken: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 't1', ...data })),
        update: jest.fn(),
      },
      auditLog: { create: jest.fn() },
      loginAttempt: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      $transaction: jest.fn().mockImplementation((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    crypto = {
      sha256: sha, hmac: (v: string, label: string) => `mac(${label}):${v}`, randomNumericCode: () => '864201', randomToken: () => 'x',
      encrypt: (v: string) => `enc:${v}`, decrypt: (v: string) => v.replace(/^enc:/, ''),
    };
  });

  it('only the owner role, never another account', async () => {
    await issueOwnerResetCode(prisma, codes(), crypto);
    expect(prisma.user.findMany.mock.calls[0][0].where).toMatchObject({
      deletedAt: null, roles: { some: { role: { name: 'super_admin' } } },
    });
  });

  it('email off and no phone: a code for the owner\'s email, printed in the shell only, never readable later', async () => {
    const res = await issueOwnerResetCode(prisma, codes(), crypto);
    expect(res).toEqual({ channel: 'shell', code: '864201', identifier: 'owner@shop.mr' });
    const data = prisma.verificationToken.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ userId: 'own', purpose: 'PASSWORD_RESET', codeHash: 'h1:mac(otp:rs):own:864201' });
    expect(data.codeHash).not.toBe(sha('864201'));
    expect(data.codeEnc).toBeUndefined();
    expect(prisma.verificationToken.updateMany).toHaveBeenCalled(); // رمز واحد حيّ
    const audit = prisma.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ action: 'auth.owner_break_glass', userId: 'own' });
    expect(JSON.stringify(audit)).not.toContain('864201');
  });

  it('records which code it issued (its id, never the code), so only that reset turns two-step off', async () => {
    await issueOwnerResetCode(prisma, codes(), crypto);
    expect(prisma.auditLog.create.mock.calls[0][0].data.after).toEqual({ channel: 'shell', tokenId: 't1' });
  });

  it('a code sent by email: the live token id is recorded too', async () => {
    prisma.verificationToken.findFirst.mockImplementation(({ select }: { select?: { id?: boolean } }) =>
      Promise.resolve(select?.id ? { id: 'live-1' } : null));
    await issueOwnerResetCode(prisma, codes(undefined, new CaptureEmailSender()), crypto);
    expect(prisma.auditLog.create.mock.calls[0][0].data.after).toEqual({ channel: 'sent', tokenId: 'live-1' });
  });

  it('email on: sent the normal way, nothing secret comes back', async () => {
    const res = await issueOwnerResetCode(prisma, codes(undefined, new CaptureEmailSender()), crypto);
    expect(res).toEqual({ channel: 'sent', to: 'o***@shop.mr' });
    expect(captureOutbox.lastCode('owner@shop.mr')).toBe('864201');
  });

  it('a phone owner with an automatic SMS provider: sent by SMS, nothing printed', async () => {
    prisma.user.findMany.mockResolvedValue([{ ...owner, email: null, phone: '+22222123456' }]);
    const res = await issueOwnerResetCode(prisma, codes(new CaptureSmsSender()), crypto);
    expect(res).toMatchObject({ channel: 'sent' });
    expect(JSON.stringify(res)).not.toContain('864201');
  });

  it('a phone owner with the owner-relay channel: the relayed code is printed in the shell', async () => {
    prisma.user.findMany.mockResolvedValue([{ ...owner, email: null, phone: '+22222123456' }]);
    prisma.verificationToken.findFirst
      .mockResolvedValueOnce(null) // لا رمز حيّ يُعاد استعماله
      .mockResolvedValueOnce({ codeEnc: 'enc:864201' });
    const res = await issueOwnerResetCode(prisma, codes(), crypto);
    expect(res).toEqual({ channel: 'shell', code: '864201', identifier: '+22222123456' });
  });

  it('refuses when there is no owner, or several without saying which', async () => {
    prisma.user.findMany.mockResolvedValue([]);
    await expect(issueOwnerResetCode(prisma, codes(), crypto, 'nobody@x.y')).rejects.toThrow('لا يوجد حساب مالك');
    expect(prisma.user.findMany.mock.calls[0][0].where.OR).toEqual([{ email: 'nobody@x.y' }, { phone: 'nobody@x.y' }]);

    prisma.user.findMany.mockResolvedValue([owner, { ...owner, id: 'own2' }]);
    await expect(issueOwnerResetCode(prisma, codes(), crypto)).rejects.toThrow('أكثر من مالك');
    expect(prisma.verificationToken.create).not.toHaveBeenCalled();
  });
});
