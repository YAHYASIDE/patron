import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { CryptoService } from '../../src/common/crypto/crypto.service';
import { AuthService } from '../../src/modules/auth/auth.service';
import { LoginGuardService } from '../../src/modules/auth/login-guard.service';
import { TwoFactorService } from '../../src/modules/auth/two-factor.service';
import { base32Decode, generateTotpSecret, totpCode, totpStep } from '../../src/modules/auth/totp';

const META = { ip: '1.2.3.4', userAgent: 'jest' };
const PAIR = { accessToken: 'a.jwt', refreshToken: 'raw-refresh', expiresIn: 900 };
const config = {
  get: (k: string) => ({ 'security.maxLoginAttempts': 5, 'security.lockoutMinutes': 15 }[k]),
  getOrThrow: () => 'a'.repeat(64),
} as unknown as ConfigService;

/** رمز صحيح للسر الآن (أو لخطوة لاحقة بالإزاحة). */
const codeFor = (secret: string, offset = 0) => totpCode(base32Decode(secret), totpStep() + offset);
const errorOf = async (p: Promise<unknown>) => p.then(() => null, (e: { getResponse?: () => { error?: string } }) => e.getResponse?.()?.error);

describe('two-step sign-in (AuthService.login)', () => {
  const crypto = new CryptoService(config);
  const secret = generateTotpSecret();
  let prisma: any;
  let tokens: any;
  let service: AuthService;
  let user: any;

  beforeEach(() => {
    user = {
      id: 'u1', email: 'staff@shop.mr', passwordHash: '$argon2id$stored', isActive: true, isBlocked: false, deletedAt: null,
      twoFaEnabled: true, twoFaSecretEnc: crypto.encrypt(secret), twoFaLastStep: null, twoFaBackupHashes: [],
    };
    prisma = {
      user: {
        findFirst: jest.fn().mockImplementation(() => Promise.resolve(user)),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      loginAttempt: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    tokens = { issue: jest.fn().mockResolvedValue(PAIR) };
    jest.spyOn(crypto, 'verifyPassword').mockResolvedValue(true);
    service = new AuthService(prisma, crypto, tokens, config, {} as any, new LoginGuardService(prisma, config));
  });

  const attempts = () => prisma.loginAttempt.create.mock.calls.map((c: any[]) => c[0].data);
  const dto = (totp?: string) => ({ email: 'staff@shop.mr', password: 'Str0ngPass!', ...(totp && { totp }) }) as any;

  it('without a code: 401 TOTP_REQUIRED, no failure recorded, no tokens', async () => {
    await expect(service.login(dto(), META)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(errorOf(service.login(dto(), META))).resolves.toBe('TOTP_REQUIRED');
    expect(attempts()).toEqual([]);
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it('a wrong password still answers INVALID_CREDENTIALS before any code is asked', async () => {
    (crypto.verifyPassword as jest.Mock).mockResolvedValue(false);
    await expect(errorOf(service.login(dto(), META))).resolves.toBe('INVALID_CREDENTIALS');
  });

  it('a wrong code: 401 TOTP_INVALID, counted as a failure (totp_invalid), no tokens', async () => {
    const good = codeFor(secret);
    const wrong = String((Number(good) + 500_000) % 1_000_000).padStart(6, '0');
    await expect(errorOf(service.login(dto(wrong), META))).resolves.toBe('TOTP_INVALID');
    expect(attempts()).toEqual([expect.objectContaining({ success: false, reason: 'totp_invalid', identifier: 'staff@shop.mr' })]);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it('a correct code signs in and records its step so it cannot be used again', async () => {
    const step = totpStep();
    await expect(service.login(dto(totpCode(base32Decode(secret), step)), META)).resolves.toBe(PAIR);
    const { where, data } = prisma.user.updateMany.mock.calls[0][0];
    expect(data).toEqual({ twoFaLastStep: step });
    // الشرط الذري: لا يمر طلبان متوازيان بالخطوة نفسها
    expect(where).toEqual({ id: 'u1', OR: [{ twoFaLastStep: null }, { twoFaLastStep: { lt: step } }] });
    expect(attempts()).toEqual([expect.objectContaining({ success: true })]);
  });

  it('a code already used (its step is not after the last accepted one) is refused', async () => {
    user.twoFaLastStep = totpStep();
    await expect(errorOf(service.login(dto(codeFor(secret)), META))).resolves.toBe('TOTP_INVALID');
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(attempts()).toEqual([expect.objectContaining({ reason: 'totp_invalid' })]);
  });

  it('a code another request just consumed (lost race) is refused', async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    await expect(errorOf(service.login(dto(codeFor(secret)), META))).resolves.toBe('TOTP_INVALID');
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it('a backup code is consumed once (atomic array_remove) and the use is audited without the code', async () => {
    await expect(service.login(dto('k3j9x2m8q1'), META)).resolves.toBe(PAIR);
    const [sql, ...values] = prisma.$executeRaw.mock.calls[0];
    expect(sql.join('?')).toContain('array_remove');
    expect(values).toContain(crypto.sha256('k3j9x2m8q1'));
    expect(values).not.toContain('k3j9x2m8q1');
    const audits = prisma.auditLog.create.mock.calls.map((c: any[]) => c[0].data.action);
    expect(audits).toContain('auth.2fa_backup_used');
    expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain('k3j9x2m8q1');
  });

  it('a backup code already used (or unknown) is refused', async () => {
    prisma.$executeRaw.mockResolvedValue(0);
    await expect(errorOf(service.login(dto('k3j9x2m8q1'), META))).resolves.toBe('TOTP_INVALID');
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it('an account without two-step ignores the field and signs in as before', async () => {
    user = { ...user, twoFaEnabled: false, twoFaSecretEnc: null };
    await expect(service.login(dto(), META)).resolves.toBe(PAIR);
  });
});

describe('TwoFactorService', () => {
  const crypto = new CryptoService(config);
  let prisma: any;
  let service: TwoFactorService;
  let user: any;
  const staffRoles = [{ role: { name: 'support' } }];

  beforeEach(() => {
    user = {
      id: 'u1', email: 'staff@shop.mr', phone: null, passwordHash: '$argon2id$stored', deletedAt: null,
      twoFaEnabled: false, twoFaSecretEnc: null, twoFaLastStep: null, roles: staffRoles,
    };
    prisma = {
      user: {
        findFirst: jest.fn().mockImplementation(() => Promise.resolve(user)),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    jest.spyOn(crypto, 'verifyPassword').mockResolvedValue(true);
    service = new TwoFactorService(prisma, crypto);
  });

  describe('setup', () => {
    it('a customer account is refused (staff only)', async () => {
      user.roles = [{ role: { name: 'customer' } }];
      await expect(service.setup('u1', META)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refused when already on', async () => {
      user.twoFaEnabled = true;
      await expect(errorOf(service.setup('u1', META))).resolves.toBe('TWO_FA_ALREADY_ENABLED');
    });

    it('stores a new secret encrypted, still off, and returns it with the otpauth link', async () => {
      const res = await service.setup('u1', META);
      expect(res.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(res.otpauthUrl).toBe(`otpauth://totp/Patron:staff%40shop.mr?secret=${res.secret}&issuer=Patron`);
      const { data } = prisma.user.update.mock.calls[0][0];
      expect(data.twoFaEnabled).toBe(false);
      expect(data.twoFaSecretEnc).not.toContain(res.secret);
      expect(crypto.decrypt(data.twoFaSecretEnc)).toBe(res.secret);
      expect(prisma.auditLog.create.mock.calls[0][0].data.action).toBe('auth.2fa_setup');
      expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain(res.secret);
    });

    it('labels a phone-only account with its number', async () => {
      user = { ...user, email: null, phone: '+22222123456' };
      const res = await service.setup('u1', META);
      expect(res.otpauthUrl).toContain('Patron:%2B22222123456?');
    });
  });

  describe('enable', () => {
    const secret = generateTotpSecret();
    beforeEach(() => { user.twoFaSecretEnc = crypto.encrypt(secret); });

    it('needs setup first', async () => {
      user.twoFaSecretEnc = null;
      await expect(errorOf(service.enable('u1', { code: '123456' }, META))).resolves.toBe('TWO_FA_SETUP_REQUIRED');
    });

    it('a wrong code: 400 TOTP_INVALID, nothing turned on', async () => {
      const wrong = String((Number(codeFor(secret)) + 500_000) % 1_000_000).padStart(6, '0');
      await expect(service.enable('u1', { code: wrong }, META)).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('a correct code turns it on and returns 8 backup codes once, storing only their sha256', async () => {
      const step = totpStep();
      const { backupCodes } = await service.enable('u1', { code: totpCode(base32Decode(secret), step) }, META);
      expect(backupCodes).toHaveLength(8);
      const { where, data } = prisma.user.updateMany.mock.calls[0][0];
      expect(where).toMatchObject({ id: 'u1', twoFaEnabled: false });
      expect(data).toMatchObject({ twoFaEnabled: true, twoFaLastStep: step });
      expect(data.twoFaBackupHashes).toEqual(backupCodes.map((c) => crypto.sha256(c)));
      expect(prisma.auditLog.create.mock.calls[0][0].data.action).toBe('auth.2fa_enabled');
      const audit = JSON.stringify(prisma.auditLog.create.mock.calls);
      for (const c of backupCodes) expect(audit).not.toContain(c);
    });

    it('a parallel enable that lost the race is refused', async () => {
      prisma.user.updateMany.mockResolvedValue({ count: 0 });
      await expect(errorOf(service.enable('u1', { code: codeFor(secret) }, META))).resolves.toBe('TWO_FA_ALREADY_ENABLED');
    });
  });

  describe('disable', () => {
    const secret = generateTotpSecret();
    beforeEach(() => {
      user = { ...user, twoFaEnabled: true, twoFaSecretEnc: crypto.encrypt(secret), twoFaBackupHashes: ['h'] };
    });
    const cleared = { twoFaEnabled: false, twoFaSecretEnc: null, twoFaBackupHashes: [], twoFaLastStep: null };

    it('a wrong password: 400 WRONG_PASSWORD, stays on', async () => {
      (crypto.verifyPassword as jest.Mock).mockResolvedValue(false);
      await expect(errorOf(service.disable('u1', { password: 'x', code: codeFor(secret) }, META))).resolves.toBe('WRONG_PASSWORD');
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('a wrong code: 400 TOTP_INVALID, stays on', async () => {
      const wrong = String((Number(codeFor(secret)) + 500_000) % 1_000_000).padStart(6, '0');
      await expect(errorOf(service.disable('u1', { password: 'p', code: wrong }, META))).resolves.toBe('TOTP_INVALID');
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('password and an app code: turned off, secret and codes wiped, audited', async () => {
      await expect(service.disable('u1', { password: 'p', code: codeFor(secret) }, META)).resolves.toEqual({ twoFaEnabled: false });
      expect(prisma.user.update.mock.calls[0][0].data).toEqual(cleared);
      expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({ action: 'auth.2fa_disabled', after: { factor: 'totp' } });
    });

    it('a backup code works too', async () => {
      await service.disable('u1', { password: 'p', code: 'abcde12345' }, META);
      expect(prisma.user.update.mock.calls[0][0].data).toEqual(cleared);
    });

    it('refused when not on', async () => {
      user.twoFaEnabled = false;
      await expect(errorOf(service.disable('u1', { password: 'p', code: '123456' }, META))).resolves.toBe('TWO_FA_NOT_ENABLED');
    });
  });

  describe("the owner's staff list", () => {
    it('anyone but the owner: 403 OWNER_ONLY', async () => {
      prisma.user.findMany = jest.fn();
      await expect(errorOf(service.staffSecurity({ roles: ['admin'] }))).resolves.toBe('OWNER_ONLY');
      expect(prisma.user.findMany).not.toHaveBeenCalled();
    });

    it('lists staff with role names, two-step state and passkey count, nothing secret', async () => {
      prisma.user.findMany = jest.fn().mockResolvedValue([
        { id: 's1', fullName: 'S', email: 's@x.io', phone: null, twoFaEnabled: true, lastLoginAt: null, isBlocked: false,
          roles: [{ role: { name: 'admin' } }], _count: { passkeys: 2 } },
      ]);
      const [row] = await service.staffSecurity({ roles: ['super_admin'] });
      expect(row).toEqual({ id: 's1', fullName: 'S', email: 's@x.io', phone: null, twoFaEnabled: true, lastLoginAt: null, isBlocked: false, roles: ['admin'], passkeyCount: 2 });
      expect(JSON.stringify(prisma.user.findMany.mock.calls[0][0].select)).not.toMatch(/Secret|Hashes/);
    });
  });

  describe("the owner's reset", () => {
    it('anyone but the owner: 403 OWNER_ONLY, nothing changed', async () => {
      await expect(errorOf(service.adminReset('u1', { id: 'm1', roles: ['admin'] }, META))).resolves.toBe('OWNER_ONLY');
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('the owner turns it off for a staff member, audited under the owner', async () => {
      user.twoFaEnabled = true;
      await expect(service.adminReset('u1', { id: 'own', roles: ['super_admin'] }, META)).resolves.toEqual({ twoFaEnabled: false });
      expect(prisma.user.update.mock.calls[0][0].data).toMatchObject({ twoFaEnabled: false, twoFaSecretEnc: null });
      expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
        userId: 'own', action: 'auth.2fa_reset_by_owner', entityId: 'u1', after: { wasEnabled: true },
      });
    });
  });
});

describe("password reset and the owner's break-glass code", () => {
  const crypto = new CryptoService(config);
  let prisma: any;
  let codes: any;
  let service: AuthService;
  const owner = {
    id: 'own', email: 'owner@shop.mr', phone: null, passwordHash: '$argon2id$old', emailVerifiedAt: new Date(), phoneVerifiedAt: null,
    twoFaEnabled: true, twoFaSecretEnc: 'enc', isActive: true, isBlocked: false,
  };

  beforeEach(() => {
    prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValueOnce(owner).mockResolvedValue({ id: 'own' }),
        update: jest.fn().mockResolvedValue({}),
      },
      loginAttempt: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}), findFirst: jest.fn().mockResolvedValue({ id: 'a1' }) },
      passkey: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    codes = { consume: jest.fn().mockResolvedValue({ tokenId: 'tok-1' }) };
    jest.spyOn(crypto, 'hashPassword').mockResolvedValue('$argon2id$new');
    service = new AuthService(
      prisma, crypto, { revokeAllForUser: jest.fn() } as any, config, codes, new LoginGuardService(prisma, config),
    );
  });

  const reset = () => service.resetPassword({ identifier: 'owner@shop.mr', code: '123456', newPassword: 'N3wStr0ngPass!' } as any, META);

  it('the break-glass code itself turns two-step off for the owner, audited', async () => {
    await reset();
    expect(prisma.auditLog.findFirst.mock.calls[0][0].where).toEqual({
      action: 'auth.owner_break_glass', entityType: 'User', entityId: 'own', after: { path: ['tokenId'], equals: 'tok-1' },
    });
    expect(prisma.user.findFirst.mock.calls[1][0].where).toMatchObject({ id: 'own', roles: { some: { role: { name: 'super_admin' } } } });
    expect(prisma.user.update.mock.calls[0][0].data).toMatchObject({ twoFaEnabled: false, twoFaSecretEnc: null, twoFaBackupHashes: [] });
    expect(prisma.auditLog.create.mock.calls.map((c: any[]) => c[0].data.action)).toContain('auth.2fa_disabled_break_glass');
  });

  it('an ordinary reset code (no break-glass record for it) keeps two-step on', async () => {
    prisma.auditLog.findFirst.mockResolvedValue(null);
    await reset();
    expect(prisma.user.update.mock.calls[0][0].data).not.toHaveProperty('twoFaEnabled');
    expect(prisma.auditLog.create.mock.calls.map((c: any[]) => c[0].data.action)).not.toContain('auth.2fa_disabled_break_glass');
  });

  it('an account that is not the owner keeps two-step on, whatever the record', async () => {
    prisma.user.findFirst = jest.fn().mockResolvedValueOnce({ ...owner, id: 'u2' }).mockResolvedValue(null);
    await reset();
    expect(prisma.user.update.mock.calls[0][0].data).not.toHaveProperty('twoFaEnabled');
  });
});
