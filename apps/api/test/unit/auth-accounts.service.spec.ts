import { createHash, randomUUID } from 'crypto';
import { AuthService } from '../../src/modules/auth/auth.service';
import { CodesService } from '../../src/modules/auth/codes.service';
import { LoginGuardService } from '../../src/modules/auth/login-guard.service';
import { CaptureSmsSender, OwnerRelaySmsSender, SmsSender } from '../../src/modules/auth/senders/sms-sender';
import { CaptureEmailSender, DisabledEmailSender, EmailSender } from '../../src/modules/auth/senders/email-sender';
import { captureOutbox } from '../../src/modules/auth/senders/capture-outbox';

// a fresh password per run: nothing that reads like a credential lives in the repo
const NEW_PASSWORD = `N3w${randomUUID()}`;

const META = { ip: '10.0.0.1', userAgent: 'jest' };
const PAIR = { accessToken: 'a.jwt', refreshToken: 'raw-refresh', expiresIn: 900 };
const PHONE = '+22222123456';
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

/**
 * Email/phone + password, verification codes, resets and sessions, with the
 * real code and lockout services over an in-memory Prisma double.
 */
describe('AuthService · accounts', () => {
  let prisma: any;
  let crypto: any;
  let tokens: any;
  let config: any;
  let codesIssued: string[];
  let staff: any;

  const make = (sms: SmsSender = new OwnerRelaySmsSender(), email: EmailSender = new DisabledEmailSender()) =>
    new AuthService(prisma, crypto, tokens, config, new CodesService(prisma, crypto, config, sms, email, staff), new LoginGuardService(prisma, config));

  const user = (over: Record<string, unknown> = {}) => ({
    id: 'u1', email: 'a@b.c', phone: PHONE, passwordHash: '$argon2id$x', locale: 'ar',
    emailVerifiedAt: null, phoneVerifiedAt: null, isActive: true, isBlocked: false, deletedAt: null, ...over,
  });

  beforeEach(() => {
    captureOutbox.clear();
    codesIssued = [];
    prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue(user()),
        findFirstOrThrow: jest.fn().mockResolvedValue(user()),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        // أدوار الحساب لميزانية الرموز
        findUnique: jest.fn().mockResolvedValue({ roles: [] }),
      },
      role: { findUnique: jest.fn().mockResolvedValue({ id: 'r' }) },
      loginAttempt: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      passkey: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      verificationToken: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 't1', ...data })),
        update: jest.fn().mockResolvedValue({ attempts: 1 }),
      },
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      // معاملة إنشاء الحساب ومعاملة إصدار الرمز: النسخة نفسها، مع إنشاء الحساب
      $transaction: jest.fn().mockImplementation((fn: any) =>
        fn({ ...prisma, user: { ...prisma.user, create: jest.fn().mockResolvedValue(user({ phone: null })) }, auditLog: { create: jest.fn() } }),
      ),
    };
    staff = { notifyOnce: jest.fn().mockResolvedValue(true) };
    crypto = {
      verifyPassword: jest.fn().mockResolvedValue(true),
      fakeVerify: jest.fn().mockResolvedValue(false),
      passwordNeedsRehash: () => false,
      hashPassword: jest.fn().mockResolvedValue('$argon2id$new'),
      sha256: sha,
      hmac: (v: string, label: string) => `mac(${label}):${v}`,
      timingSafeEquals: (a: string, b: string) => a === b,
      randomNumericCode: () => {
        const c = String(100000 + codesIssued.length);
        codesIssued.push(c);
        return c;
      },
      randomToken: () => randomUUID(),
      encrypt: (v: string) => `enc:${v}`,
    };
    tokens = {
      issue: jest.fn().mockResolvedValue(PAIR),
      revokeAllForUser: jest.fn(),
      listSessions: jest.fn().mockResolvedValue([]),
      revokeSession: jest.fn().mockResolvedValue({ revoked: true }),
      revokeOtherSessions: jest.fn().mockResolvedValue({ revoked: 2 }),
    };
    config = { get: (k: string) => ({ 'currency.base': 'USD', 'security.resendCooldownSeconds': 60 })[k] };
  });

  describe('login with an email or a phone', () => {
    it('signs in with the phone number and its password', async () => {
      expect(await make().login({ identifier: PHONE, password: 'Str0ngPassword' } as any, META)).toBe(PAIR);
      expect(prisma.user.findFirst.mock.calls[0][0].where).toEqual({ phone: PHONE, deletedAt: null });
      expect(prisma.auditLog.create.mock.calls[0][0].data.action).toBe('auth.login_phone_password');
    });

    it('accepts a spaced number and a mixed-case email', async () => {
      await make().login({ identifier: '+222 22 12 34 56', password: 'x' } as any, META);
      await make().login({ identifier: ' A@B.C ', password: 'x' } as any, META);
      expect(prisma.user.findFirst.mock.calls[0][0].where.phone).toBe(PHONE);
      expect(prisma.user.findFirst.mock.calls[1][0].where.email).toBe('a@b.c');
    });

    it('refuses something that is neither an email nor a number', async () => {
      await expect(make().login({ identifier: 'hello', password: 'x' } as any, META)).rejects.toMatchObject({
        response: { error: 'INVALID_IDENTIFIER' },
      });
    });

    it('a number account without a password cannot be opened with any password', async () => {
      prisma.user.findFirst.mockResolvedValue(user({ passwordHash: null }));
      await expect(make().login({ identifier: PHONE, password: 'Anything123' } as any, META)).rejects.toMatchObject({
        response: { error: 'INVALID_CREDENTIALS' },
      });
      expect(crypto.fakeVerify).toHaveBeenCalled();
      expect(tokens.issue).not.toHaveBeenCalled();
    });
  });

  describe('setting a first password', () => {
    it('needs a verified number', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(user({ passwordHash: null }));
      await expect(make().setPassword('u1', { newPassword: NEW_PASSWORD }, META)).rejects.toMatchObject({
        response: { error: 'VERIFY_FIRST' },
      });
    });

    it('sets it once the number is verified, and audits it', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(user({ passwordHash: null, phoneVerifiedAt: new Date() }));
      await make().setPassword('u1', { newPassword: NEW_PASSWORD }, META);
      expect(prisma.user.updateMany).toHaveBeenCalledWith({ where: { id: 'u1', passwordHash: null }, data: { passwordHash: '$argon2id$new' } });
      expect(prisma.auditLog.create.mock.calls[0][0].data.action).toBe('auth.password_set');
    });

    it('will not overwrite an existing password (change it instead)', async () => {
      await expect(make().setPassword('u1', { newPassword: NEW_PASSWORD }, META)).rejects.toMatchObject({
        response: { error: 'PASSWORD_ALREADY_SET' },
      });
    });
  });

  describe('email verification', () => {
    it('answers EMAIL_NOT_CONFIGURED when email is off', async () => {
      await expect(make().resendEmailCode('u1')).rejects.toMatchObject({ response: { error: 'EMAIL_NOT_CONFIGURED' } });
    });

    it('sends a hashed 6-digit code that lives about 15 minutes', async () => {
      const res = await make(undefined, new CaptureEmailSender()).resendEmailCode('u1');
      expect(res).toEqual({ status: 'SENT' });
      const data = prisma.verificationToken.create.mock.calls[0][0].data;
      expect(data.purpose).toBe('EMAIL_VERIFY');
      expect(data.codeHash).toBe(`h1:mac(otp:ev):u1:${codesIssued[0]}`);
      expect(data.codeHash).not.toBe(sha(codesIssued[0]));
      expect(data.codeEnc).toBeUndefined();
      const minutes = (data.expiresAt.getTime() - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(14);
      expect(minutes).toBeLessThanOrEqual(15);
      expect(captureOutbox.lastCode('a@b.c')).toBe(codesIssued[0]);
    });

    it('makes the customer wait before another code', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue({ createdAt: new Date(Date.now() - 10_000) });
      await expect(make(undefined, new CaptureEmailSender()).resendEmailCode('u1')).rejects.toMatchObject({
        response: { error: 'RESEND_COOLDOWN', retryAfter: 50 },
      });
      expect(captureOutbox.email).toHaveLength(0);
    });

    it('does nothing for a verified email', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(user({ emailVerifiedAt: new Date() }));
      expect(await make(undefined, new CaptureEmailSender()).resendEmailCode('u1')).toEqual({ status: 'VERIFIED' });
    });

    it('sends the code at sign-up when email is on, and still signs up when it is off', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      const dto = { email: 'new@b.c', password: 'Str0ngPassword', fullName: 'New' } as any;
      await make(undefined, new CaptureEmailSender()).register(dto, META);
      expect(captureOutbox.email[0]).toMatchObject({ to: 'new@b.c' });
      expect(await make().register(dto, META)).toBe(PAIR);
    });

    it('never stores or looks up a phone at email sign-up, even if one slips past validation', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      const create = jest.fn().mockResolvedValue(user({ phone: null }));
      prisma.$transaction.mockImplementation((fn: any) => fn({ user: { create }, auditLog: { create: jest.fn() } }));
      await make().register({ email: 'grab@b.c', password: 'Str0ngPassword', fullName: 'Grab', phone: PHONE } as any, META);
      expect(prisma.user.findFirst).toHaveBeenCalledWith({ where: { email: 'grab@b.c' } });
      expect(create.mock.calls[0][0].data).not.toHaveProperty('phone');
    });
  });

  describe('first proof of an email (pre-registration on someone else\'s email)', () => {
    const live = (code: string) => ({ id: 't1', codeHash: sha(code), createdAt: new Date('2026-12-01T00:00:00Z'), attempts: 0, expiresAt: new Date(Date.now() + 60_000) });

    it('a reset by email on an email never proven detaches the phone verified meanwhile', async () => {
      prisma.user.findFirst.mockResolvedValue(user({ phoneVerifiedAt: new Date() }));
      prisma.verificationToken.findFirst.mockResolvedValue(live('135790'));
      await make().resetPassword({ identifier: 'a@b.c', code: '135790', newPassword: NEW_PASSWORD }, META);

      const data = prisma.user.update.mock.calls[0][0].data;
      expect(data).toMatchObject({ phone: null, phoneVerifiedAt: null });
      expect(data.emailVerifiedAt).toBeInstanceOf(Date);
      expect(tokens.revokeAllForUser).toHaveBeenCalledWith('u1');
      expect(prisma.auditLog.create.mock.calls.map((c: any) => c[0].data.action)).toContain('auth.unproven_phone_removed');
    });

    it('…but keeps the phone when the email was already proven, or when the reset is by phone', async () => {
      prisma.user.findFirst.mockResolvedValue(user({ emailVerifiedAt: new Date(), phoneVerifiedAt: new Date() }));
      prisma.verificationToken.findFirst.mockResolvedValue(live('135790'));
      await make().resetPassword({ identifier: 'a@b.c', code: '135790', newPassword: NEW_PASSWORD }, META);
      expect(prisma.user.update.mock.calls[0][0].data).not.toHaveProperty('phone');

      prisma.user.findFirst.mockResolvedValue(user());
      prisma.verificationToken.findFirst.mockResolvedValue(live('135790'));
      await make().resetPassword({ identifier: PHONE, code: '135790', newPassword: NEW_PASSWORD }, META);
      expect(prisma.user.update.mock.calls[1][0].data).not.toHaveProperty('phone');
    });

    it('verifying the email as the first proof keeps only this device and drops earlier passkeys', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(user());
      prisma.verificationToken.findFirst.mockResolvedValue(live('246802'));
      await make().verifyEmail('u1', { code: '246802' }, 'sess-mine');
      expect(tokens.revokeOtherSessions).toHaveBeenCalledWith('u1', 'sess-mine');
      expect(prisma.passkey.deleteMany).toHaveBeenCalled();

      tokens.revokeOtherSessions.mockClear();
      prisma.user.findFirstOrThrow.mockResolvedValue(user({ phoneVerifiedAt: new Date() }));
      prisma.verificationToken.findFirst.mockResolvedValue(live('246802'));
      await make().verifyEmail('u1', { code: '246802' }, 'sess-mine');
      expect(tokens.revokeOtherSessions).not.toHaveBeenCalled();
    });
  });

  describe('password reset by email or by phone', () => {
    it('gives the same answer whether the number has an account or not', async () => {
      const known = await make().forgotPassword({ identifier: PHONE });
      prisma.user.findFirst.mockResolvedValue(null);
      const unknown = await make().forgotPassword({ identifier: '+22299999999' });
      expect(known).toEqual(unknown);
    });

    it('relays a phone reset code to the owner under the default provider', async () => {
      await make().forgotPassword({ identifier: PHONE });
      expect(prisma.verificationToken.create.mock.calls[0][0].data).toMatchObject({ purpose: 'PASSWORD_RESET', codeEnc: `enc:${codesIssued[0]}` });
    });

    it('sends it by SMS provider (capture) without keeping a readable copy', async () => {
      await make(new CaptureSmsSender()).forgotPassword({ identifier: PHONE });
      expect(prisma.verificationToken.create.mock.calls[0][0].data.codeEnc).toBeUndefined();
      expect(captureOutbox.lastCode(PHONE)).toBe(codesIssued[0]);
    });

    it('by email: EMAIL_NOT_CONFIGURED depends on the server, never on the account', async () => {
      await expect(make().forgotPassword({ email: 'a@b.c' })).rejects.toMatchObject({ response: { error: 'EMAIL_NOT_CONFIGURED' } });
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(make().forgotPassword({ email: 'ghost@b.c' })).rejects.toMatchObject({ response: { error: 'EMAIL_NOT_CONFIGURED' } });
    });

    it('a send failure does not change the answer', async () => {
      const failing: SmsSender = { ...new CaptureSmsSender(), name: 'capture', relayedByStaff: false, providerChecksCode: false, send: () => Promise.reject(new Error('down')), check: () => Promise.resolve(false) };
      expect(await make(failing).forgotPassword({ identifier: PHONE })).toMatchObject({ channel: 'phone' });
    });

    it('sets the password only after the code is proven, marks the number verified, ends every session and drops the passkeys', async () => {
      const svc = make(new CaptureSmsSender());
      await svc.forgotPassword({ identifier: PHONE });
      const code = captureOutbox.lastCode(PHONE) as string;
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: sha(code), createdAt: new Date('2026-12-01T00:00:00Z'), attempts: 0, expiresAt: new Date(Date.now() + 60_000),
      });

      await svc.resetPassword({ identifier: PHONE, code, newPassword: NEW_PASSWORD }, META);
      const data = prisma.user.update.mock.calls[0][0].data;
      expect(data.passwordHash).toBe('$argon2id$new');
      expect(data.phoneVerifiedAt).toBeInstanceOf(Date);
      expect(tokens.revokeAllForUser).toHaveBeenCalledWith('u1');
      // لا تبقى بصمة أضافها من استولى على الحساب
      expect(prisma.passkey.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
    });

    it('a wrong code changes nothing and counts against this device', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: sha('123456'), createdAt: new Date('2026-12-01T00:00:00Z'), attempts: 0, expiresAt: new Date(Date.now() + 60_000),
      });
      await expect(make().resetPassword({ identifier: PHONE, code: '654321', newPassword: NEW_PASSWORD }, META))
        .rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
      expect(prisma.user.update).not.toHaveBeenCalled();
      // على الجهاز (المعرّف + IP) وعلى الحساب نفسه (سقف لا يعتمد على IP)
      expect(prisma.loginAttempt.create.mock.calls.map((c: any[]) => c[0].data)).toEqual(expect.arrayContaining([
        expect.objectContaining({ identifier: PHONE, ipAddress: META.ip, success: false }),
        expect.objectContaining({ identifier: 'otp:access:u1', ipAddress: 'account', success: false }),
      ]));
    });
  });

  describe('profile and sessions', () => {
    it('says whether a password exists without returning the hash', async () => {
      prisma.user.findFirst.mockResolvedValue({ ...user(), roles: [{ role: { name: 'customer' } }], _count: { passkeys: 2 } });
      const me = await make().me('u1');
      expect(me).toMatchObject({ hasPassword: true, passkeyCount: 2, roles: ['customer'] });
      expect(JSON.stringify(me)).not.toContain('argon2');
    });

    it('lists, revokes one and revokes the others, auditing each', async () => {
      const svc = make();
      await svc.listSessions('u1', 's1');
      await svc.revokeSession('u1', 's2', META);
      await svc.revokeOtherSessions('u1', 's1', META);
      expect(tokens.listSessions).toHaveBeenCalledWith('u1', 's1');
      expect(tokens.revokeSession).toHaveBeenCalledWith('u1', 's2');
      expect(tokens.revokeOtherSessions).toHaveBeenCalledWith('u1', 's1');
      expect(prisma.auditLog.create.mock.calls.map((c: any) => c[0].data.action)).toEqual([
        'auth.session_revoked', 'auth.sessions_revoked_others',
      ]);
    });
  });
});
