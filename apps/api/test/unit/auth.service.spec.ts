import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from '../../src/modules/auth/auth.service';
import { CodesService } from '../../src/modules/auth/codes.service';
import { LoginGuardService } from '../../src/modules/auth/login-guard.service';
import { OwnerRelaySmsSender } from '../../src/modules/auth/senders/sms-sender';
import { DisabledEmailSender } from '../../src/modules/auth/senders/email-sender';

/** The real code and lockout services over the mocked Prisma (owner relay, email off). */
const build = (prisma: any, crypto: any, tokens: any, config: any) =>
  new AuthService(
    prisma, crypto, tokens, config,
    new CodesService(prisma, crypto, config, new OwnerRelaySmsSender(), new DisabledEmailSender(), { notifyOnce: jest.fn() } as any),
    new LoginGuardService(prisma, config),
  );

const META = { ip: '1.2.3.4', userAgent: 'jest' };
const PAIR = { accessToken: 'a.jwt', refreshToken: 'raw-refresh', expiresIn: 900 };

describe('AuthService', () => {
  let prisma: any;
  let crypto: any;
  let tokens: any;
  let config: any;
  let service: AuthService;

  const user = {
    id: 'u1', email: 'a@b.c', passwordHash: '$argon2id$stored',
    isActive: true, isBlocked: false, deletedAt: null,
  };

  beforeEach(() => {
    prisma = {
      user: { findFirst: jest.fn().mockResolvedValue(user), update: jest.fn().mockResolvedValue({}) },
      loginAttempt: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      refreshToken: { findUnique: jest.fn().mockResolvedValue({ userId: 'u1' }) },
    };
    crypto = {
      verifyPassword: jest.fn().mockResolvedValue(true),
      fakeVerify: jest.fn().mockResolvedValue(false),
      passwordNeedsRehash: jest.fn().mockReturnValue(false),
      hashPassword: jest.fn().mockResolvedValue('$argon2id$new'),
      sha256: (v: string) => `sha:${v}`,
    };
    tokens = {
      issue: jest.fn().mockResolvedValue(PAIR),
      revoke: jest.fn().mockResolvedValue(undefined),
      revokeAllForUser: jest.fn().mockResolvedValue(undefined),
    };
    config = {
      get: (k: string) => ({ 'security.maxLoginAttempts': 5, 'security.lockoutMinutes': 15 }[k]),
    };
    service = build(prisma, crypto, tokens, config);
  });

  describe('login', () => {
    const dto = { email: 'A@B.c', password: 'Str0ngPass!' } as any;

    it('authenticates, records a successful attempt, and audits the login', async () => {
      const res = await service.login(dto, META);

      expect(res).toBe(PAIR);
      expect(prisma.loginAttempt.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ success: true, identifier: 'a@b.c' }) }),
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'auth.login', userId: 'u1' }) }),
      );
      expect(tokens.issue).toHaveBeenCalledWith('u1', 'a@b.c', { ip: META.ip, deviceInfo: undefined, userAgent: 'jest' });
    });

    it('transparently upgrades a legacy bcrypt hash to Argon2id', async () => {
      crypto.passwordNeedsRehash.mockReturnValue(true);

      await service.login(dto, META);

      expect(crypto.hashPassword).toHaveBeenCalledWith('Str0ngPass!');
      expect(prisma.user.update.mock.calls[0][0].data.passwordHash).toBe('$argon2id$new');
    });

    it('does not rehash an already-Argon2id hash', async () => {
      await service.login(dto, META);

      expect(crypto.hashPassword).not.toHaveBeenCalled();
      expect(prisma.user.update.mock.calls[0][0].data.passwordHash).toBeUndefined();
    });

    it('rejects invalid credentials and records a failed attempt', async () => {
      crypto.verifyPassword.mockResolvedValue(false);

      await expect(service.login(dto, META)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(prisma.loginAttempt.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ success: false, reason: 'invalid_credentials' }) }),
      );
      expect(tokens.issue).not.toHaveBeenCalled();
    });

    it('runs a constant-time fake verify when the email does not exist', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(service.login(dto, META)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(crypto.fakeVerify).toHaveBeenCalledWith('Str0ngPass!');
      expect(crypto.verifyPassword).not.toHaveBeenCalled();
    });

    it('blocks and does not issue tokens after too many failed attempts from this device', async () => {
      prisma.loginAttempt.findMany.mockResolvedValue(Array.from({ length: 5 }, () => ({ createdAt: new Date() })));

      await expect(service.login(dto, META)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
      expect(tokens.issue).not.toHaveBeenCalled();
    });

    it('rejects a blocked account', async () => {
      prisma.user.findFirst.mockResolvedValue({ ...user, isBlocked: true });
      await expect(service.login(dto, META)).rejects.toBeInstanceOf(ForbiddenException);
      expect(tokens.issue).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('revokes the token and audits the logout against the resolved user', async () => {
      const res = await service.logout('raw-refresh', META);

      expect(tokens.revoke).toHaveBeenCalledWith('raw-refresh');
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'auth.logout', userId: 'u1' }) }),
      );
      expect(res).toEqual({ message: 'Logged out' });
    });

    it('still revokes but skips the audit when the token is unknown', async () => {
      prisma.refreshToken.findUnique.mockResolvedValue(null);

      await service.logout('ghost', META);

      expect(tokens.revoke).toHaveBeenCalledWith('ghost');
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    });
  });

  describe('logoutAll', () => {
    it('revokes every session and audits it', async () => {
      const res = await service.logoutAll('u1', META);

      expect(tokens.revokeAllForUser).toHaveBeenCalledWith('u1');
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'auth.logout_all', userId: 'u1' }) }),
      );
      expect(res).toEqual({ message: 'All sessions revoked' });
    });
  });
});

describe('AuthService · WhatsApp number sign-in', () => {
  let prisma: any;
  let crypto: any;
  let tokens: any;
  let txUserCreate: jest.Mock;
  let service: AuthService;
  const PHONE = '+22222123456';

  beforeEach(() => {
    prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        findFirstOrThrow: jest.fn(),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'u1', ...data })),
        // أدوار الحساب لميزانية الرموز
        findUnique: jest.fn().mockResolvedValue({ roles: [{ role: { name: 'customer' } }] }),
      },
      role: { findUnique: jest.fn().mockResolvedValue({ id: 'role-customer' }) },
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
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      $transaction: jest.fn(),
    };
    txUserCreate = jest.fn().mockResolvedValue({ id: 'new-user' });
    // معاملة إنشاء الحساب ومعاملة إصدار الرمز: النسخة نفسها، مع إنشاء الحساب
    prisma.$transaction.mockImplementation((fn: (tx: any) => unknown) =>
      fn({ ...prisma, user: { ...prisma.user, create: txUserCreate }, auditLog: { create: jest.fn() } }),
    );
    crypto = {
      fakeVerify: jest.fn(),
      sha256: (v: string) => `sha:${v}`,
      hmac: (v: string, label: string) => `mac(${label}):${v}`,
      timingSafeEquals: (a: string, b: string) => a === b,
      randomNumericCode: () => '482913',
      encrypt: (v: string) => `enc:${v}`,
      decrypt: (v: string) => v.replace(/^enc:/, ''),
    };
    tokens = {
      issue: jest.fn().mockResolvedValue(PAIR),
      revokeAllForUser: jest.fn().mockResolvedValue(undefined),
      revokeOtherSessions: jest.fn().mockResolvedValue({ revoked: 1 }),
    };
    const config = {
      get: (k: string) =>
        ({ 'security.maxLoginAttempts': 5, 'security.lockoutMinutes': 15, 'security.relayedOtpTtlSeconds': 1800, 'currency.base': 'USD' })[k],
    };
    service = build(prisma, crypto, tokens, config);
  });

  const existing = (over: Record<string, unknown> = {}) => ({
    id: 'u1', email: null, phone: PHONE, passwordHash: null, phoneVerifiedAt: null, emailVerifiedAt: null,
    isActive: true, isBlocked: false, _count: { orders: 0, passkeys: 0 },
    roles: [{ role: { name: 'customer' } }], wallets: [], ...over,
  });

  describe('phoneStart', () => {
    it('creates a new customer from a number and a name, and signs them in unverified', async () => {
      const res = await service.phoneStart({ phone: PHONE, fullName: ' سيدي أحمد ' }, META);

      expect(res).toEqual({ status: 'SIGNED_IN', ...PAIR });
      expect(tokens.issue).toHaveBeenCalledWith('new-user', null, expect.anything());
      expect(prisma.verificationToken.create).not.toHaveBeenCalled();
      // the WhatsApp number's dial code says where the customer is
      expect(txUserCreate.mock.calls[0][0].data.country).toBe('MR');
    });

    it('stores the referral code a new account came with, inside the same transaction', async () => {
      const agentFind = jest.fn().mockResolvedValue({ id: 'ag1', userId: 'agent-user', isActive: true });
      const userUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      prisma.$transaction.mockImplementation((fn: (tx: any) => unknown) =>
        fn({ user: { create: txUserCreate, updateMany: userUpdateMany }, agent: { findUnique: agentFind }, auditLog: { create: jest.fn() } }),
      );
      await service.phoneStart({ phone: PHONE, fullName: 'سيدي أحمد', ref: 'k7mxq2' }, META);
      expect(agentFind).toHaveBeenCalledWith(expect.objectContaining({ where: { code: 'K7MXQ2' } }));
      expect(userUpdateMany).toHaveBeenCalledWith({ where: { id: 'new-user', referredByAgentId: null }, data: { referredByAgentId: 'ag1' } });
    });

    it('asks a new number for a name', async () => {
      await expect(service.phoneStart({ phone: PHONE }, META)).rejects.toMatchObject({ response: { error: 'NAME_REQUIRED' } });
    });

    it('lets an unverified number with no orders back in without a code', async () => {
      prisma.user.findFirst.mockResolvedValue(existing());
      expect(await service.phoneStart({ phone: PHONE, fullName: 'Ignored' }, META)).toEqual({ status: 'SIGNED_IN', ...PAIR });
    });

    it.each([
      ['a verified number', { phoneVerifiedAt: new Date() }],
      ['an account with a password', { passwordHash: '$argon2id$x' }],
      ['an account with orders', { _count: { orders: 2, passkeys: 0 } }],
      // حماية من الاستيلاء المسبق على رقم غير مسجّل
      ['an account with a passkey', { _count: { orders: 0, passkeys: 1 } }],
      ['an account with a positive wallet balance', { wallets: [{ id: 'w1' }] }],
      ['a verified email', { emailVerifiedAt: new Date() }],
      ['an agent the owner made with a number only', { roles: [{ role: { name: 'customer' } }, { role: { name: 'agent' } }] }],
    ])('requires a relayed code for %s, never a session', async (_label, over) => {
      prisma.user.findFirst.mockResolvedValue(existing(over));

      expect(await service.phoneStart({ phone: PHONE, fullName: 'Someone Else' }, META)).toEqual({ status: 'CODE_REQUIRED' });
      expect(tokens.issue).not.toHaveBeenCalled();
      const data = prisma.verificationToken.create.mock.calls[0][0].data;
      expect(data).toMatchObject({ purpose: 'PHONE_LOGIN', codeHash: 'h1:mac(otp:pl):u1:482913', codeEnc: 'enc:482913' });
      expect(data.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 60_000); // owner has time to send it
    });

    it.each([['admin'], ['support'], ['super_admin']])(
      'a %s account answers CODE_REQUIRED like anyone, but no sign-in code is ever made for it',
      async (role) => {
        prisma.user.findFirst.mockResolvedValue(existing({ phoneVerifiedAt: new Date(), roles: [{ role: { name: role } }] }));
        expect(await service.phoneStart({ phone: PHONE, fullName: 'Someone Else' }, META)).toEqual({ status: 'CODE_REQUIRED' });
        expect(tokens.issue).not.toHaveBeenCalled();
        expect(prisma.verificationToken.create).not.toHaveBeenCalled();
        expect(prisma.verificationToken.updateMany).not.toHaveBeenCalled(); // a pending reset code is not burnt either
      },
    );

    it('reuses the live relayed code instead of replacing one the owner may have sent', async () => {
      prisma.user.findFirst.mockResolvedValue(existing({ phoneVerifiedAt: new Date() }));
      prisma.verificationToken.findFirst.mockResolvedValue({ codeEnc: 'enc:111111' });

      await service.phoneStart({ phone: PHONE }, META);
      expect(prisma.verificationToken.create).not.toHaveBeenCalled();
      expect(prisma.verificationToken.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a blocked account', async () => {
      prisma.user.findFirst.mockResolvedValue(existing({ isBlocked: true }));
      await expect(service.phoneStart({ phone: PHONE }, META)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('phoneLogin', () => {
    it('a staff account is refused like a wrong code, even with a live code, and the try counts', async () => {
      prisma.user.findFirst.mockResolvedValue(existing({ passwordHash: '$x', roles: [{ role: { name: 'support' } }] }));
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: 'sha:482913', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), attempts: 0,
      });
      await expect(service.phoneLogin({ phone: PHONE, code: '482913' }, META)).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
      expect(prisma.verificationToken.update).not.toHaveBeenCalled(); // not even compared
      expect(prisma.loginAttempt.create.mock.calls[0][0].data).toMatchObject({ identifier: PHONE, ipAddress: META.ip, success: false });
      expect(tokens.issue).not.toHaveBeenCalled();
      // the lookup brings the roles with it
      expect(prisma.user.findFirst.mock.calls[0][0].include).toMatchObject({ roles: expect.anything() });
    });

    it('signs in with the relayed code and marks the number verified', async () => {
      prisma.user.findFirst.mockResolvedValue(existing({ passwordHash: '$x' }));
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: 'sha:482913', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), attempts: 0,
      });

      expect(await service.phoneLogin({ phone: PHONE, code: '482913' }, META)).toBe(PAIR);
      expect(prisma.user.update.mock.calls[0][0].data.phoneVerifiedAt).toBeInstanceOf(Date);
    });

    it('the first proof of the number ends every earlier session and drops earlier passkeys, before the new session', async () => {
      prisma.user.findFirst.mockResolvedValue(existing({ passwordHash: '$x' }));
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: 'sha:482913', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), attempts: 0,
      });
      prisma.passkey.deleteMany.mockResolvedValue({ count: 1 });

      await service.phoneLogin({ phone: PHONE, code: '482913' }, META);
      expect(tokens.revokeAllForUser).toHaveBeenCalledWith('u1');
      expect(tokens.revokeAllForUser.mock.invocationCallOrder[0]).toBeLessThan(tokens.issue.mock.invocationCallOrder[0]);
      expect(prisma.passkey.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', createdAt: { lte: expect.any(Date) } } });
      expect(prisma.auditLog.create.mock.calls.map((c: any) => c[0].data.action)).toContain('auth.first_proof_reset');
    });

    it('a number already verified signs in without touching the other devices', async () => {
      prisma.user.findFirst.mockResolvedValue(existing({ phoneVerifiedAt: new Date() }));
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: 'sha:482913', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), attempts: 0,
      });

      await service.phoneLogin({ phone: PHONE, code: '482913' }, META);
      expect(tokens.revokeAllForUser).not.toHaveBeenCalled();
      expect(prisma.passkey.deleteMany).not.toHaveBeenCalled();
    });

    it('counts a wrong code as a failed attempt (toward the lockout)', async () => {
      prisma.user.findFirst.mockResolvedValue(existing());
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: 'sha:482913', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), attempts: 0,
      });

      await expect(service.phoneLogin({ phone: PHONE, code: '000000' }, META)).rejects.toThrow('Invalid or expired code');
      // على الجهاز (المعرّف + IP) وعلى الحساب نفسه (سقف لا يعتمد على IP)
      expect(prisma.loginAttempt.create.mock.calls.map((c: any[]) => c[0].data)).toEqual(expect.arrayContaining([
        expect.objectContaining({ identifier: PHONE, ipAddress: META.ip, success: false }),
        expect.objectContaining({ identifier: 'otp:access:u1', ipAddress: 'account', success: false }),
      ]));
      expect(tokens.issue).not.toHaveBeenCalled();
    });
  });

  describe('verification of a signed-in customer', () => {
    it('issues a relayed PHONE_VERIFY code', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(existing());
      expect(await service.requestPhoneCode('u1', {})).toEqual({ status: 'SENT', phone: PHONE });
      expect(prisma.verificationToken.create.mock.calls[0][0].data).toMatchObject({ purpose: 'PHONE_VERIFY', codeEnc: 'enc:482913' });
    });

    it('a number being added is NOT written to the account before it is proven; it waits on the code', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(existing({ phone: null, email: 'a@b.c' }));
      prisma.user.findFirst.mockResolvedValue(null);

      expect(await service.requestPhoneCode('u1', { phone: PHONE })).toEqual({ status: 'SENT', phone: PHONE });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.verificationToken.create.mock.calls[0][0].data).toMatchObject({ purpose: 'PHONE_VERIFY', destination: PHONE });
    });

    it('the proven code writes the number and its verification together (country from the dial code)', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(existing({ phone: null, email: 'a@b.c', emailVerifiedAt: new Date() }));
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: 'sha:482913', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), attempts: 0, destination: PHONE,
      });
      await service.verifyPhone('u1', { code: '482913' }, 'sess-mine');
      const data = prisma.user.update.mock.calls[0][0].data;
      expect(data).toMatchObject({ phone: PHONE, country: 'MR' });
      expect(data.phoneVerifiedAt).toBeInstanceOf(Date);
    });

    it('keeps a country the customer already chose when the number is proven', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(existing({ phone: null, country: 'SN', emailVerifiedAt: new Date() }));
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: 'sha:482913', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), attempts: 0, destination: PHONE,
      });
      await service.verifyPhone('u1', { code: '482913' });
      expect(prisma.user.update.mock.calls[0][0].data.country).toBe('SN');
    });

    it('PHONE_TAKEN when another account took the number before the code was proven', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(existing({ phone: null }));
      prisma.user.findFirst.mockResolvedValue({ id: 'someone-else' });
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: 'sha:482913', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), attempts: 0, destination: PHONE,
      });
      await expect(service.verifyPhone('u1', { code: '482913' })).rejects.toMatchObject({ response: { error: 'PHONE_TAKEN' } });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('no pending number, no verification', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(existing({ phone: null }));
      prisma.verificationToken.findFirst.mockResolvedValue(null);
      await expect(service.verifyPhone('u1', { code: '482913' })).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
    });

    it('will not take a number that belongs to another account', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(existing({ phone: null }));
      prisma.user.findFirst.mockResolvedValue({ id: 'someone-else' });
      await expect(service.requestPhoneCode('u1', { phone: PHONE })).rejects.toThrow('another account');
    });

    it('does nothing for a number already verified', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(existing({ phoneVerifiedAt: new Date() }));
      expect((await service.requestPhoneCode('u1', {})).status).toBe('VERIFIED');
      expect(prisma.verificationToken.create).not.toHaveBeenCalled();
    });

    it('verifies the number with the code', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(existing());
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: 'sha:482913', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), attempts: 0,
      });
      await service.verifyPhone('u1', { code: '482913' }, 'sess-mine');
      expect(prisma.user.update.mock.calls[0][0].data.phoneVerifiedAt).toBeInstanceOf(Date);
      // أول إثبات: تبقى جلسة من أثبت وحدها وتُحذف البصمات السابقة
      expect(tokens.revokeOtherSessions).toHaveBeenCalledWith('u1', 'sess-mine');
      expect(tokens.revokeAllForUser).not.toHaveBeenCalled();
      expect(prisma.passkey.deleteMany).toHaveBeenCalled();
    });

    it('verifying a number on an account whose email is already proven keeps the other devices', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValue(existing({ email: 'a@b.c', emailVerifiedAt: new Date() }));
      prisma.verificationToken.findFirst.mockResolvedValue({
        id: 't1', codeHash: 'sha:482913', createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), attempts: 0,
      });
      await service.verifyPhone('u1', { code: '482913' }, 'sess-mine');
      expect(tokens.revokeOtherSessions).not.toHaveBeenCalled();
      expect(prisma.passkey.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe("the owner's relay queue", () => {
    it('lists live relayed codes, decrypted, without the ciphertext', async () => {
      prisma.verificationToken.findMany.mockResolvedValue([
        { id: 't1', purpose: 'PHONE_VERIFY', codeEnc: 'enc:482913', user: { fullName: 'Sidi', phone: PHONE } },
      ]);
      const [row] = await service.listRelayPending();
      expect(row).toMatchObject({ id: 't1', code: '482913', user: { phone: PHONE } });
      expect(row).not.toHaveProperty('codeEnc');
    });

    it('audits every read by staff other than the owner (the count, never the codes)', async () => {
      prisma.verificationToken.findMany.mockResolvedValue([
        { id: 't1', purpose: 'PHONE_VERIFY', codeEnc: 'enc:482913', user: { fullName: 'Sidi', phone: PHONE } },
      ]);
      await service.listRelayPending({ id: 'staff-1', roles: ['admin'] });
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: { userId: 'staff-1', action: 'auth.codes_viewed', entityType: 'VerificationToken', after: { count: 1 } },
      });
      prisma.auditLog.create.mockClear();
      await service.listRelayPending({ id: 'owner-1', roles: ['super_admin'] });
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    });

    it('shows the number a pending code goes to, even before it is on the account', async () => {
      prisma.verificationToken.findMany.mockResolvedValue([
        { id: 't2', purpose: 'PHONE_VERIFY', codeEnc: 'enc:482913', destination: '+22233000111', user: { fullName: 'Sidi', phone: null } },
      ]);
      const [row] = await service.listRelayPending();
      expect(row.user.phone).toBe('+22233000111');
    });

    it('hides the codes of staff accounts from staff; only the owner sees them', async () => {
      await service.listRelayPending({ roles: ['admin'] });
      expect(prisma.verificationToken.findMany.mock.calls[0][0].where.user).toEqual({
        deletedAt: null, roles: { every: { role: { name: { in: ['customer', 'agent'] } } } },
      });

      await service.listRelayPending({ roles: ['super_admin'] });
      expect(prisma.verificationToken.findMany.mock.calls[1][0].where.user).toEqual({ deletedAt: null });
    });

    it('staff cannot mark a staff account\'s code as sent either', async () => {
      prisma.verificationToken.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.markRelaySent('t1', 'admin-1', { roles: ['admin'] })).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.verificationToken.updateMany.mock.calls[0][0].where.user).toMatchObject({ roles: expect.anything() });
    });

    it('records the send in the audit log without the code', async () => {
      await service.markRelaySent('t1', 'admin-1');
      const entry = prisma.auditLog.create.mock.calls[0][0].data;
      expect(entry).toMatchObject({ action: 'auth.code_relayed', entityId: 't1', userId: 'admin-1' });
      expect(JSON.stringify(entry)).not.toContain('482913');
    });
  });
});
