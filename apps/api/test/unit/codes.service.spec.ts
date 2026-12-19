import { createHash } from 'crypto';
import { CodesService } from '../../src/modules/auth/codes.service';
import { CaptureSmsSender, OwnerRelaySmsSender, SmsSender } from '../../src/modules/auth/senders/sms-sender';
import { CaptureEmailSender, DisabledEmailSender, EmailSender } from '../../src/modules/auth/senders/email-sender';
import { captureOutbox } from '../../src/modules/auth/senders/capture-outbox';

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const PHONE = { kind: 'phone' as const, to: '+22222123456' };
const EMAIL = { kind: 'email' as const, to: 'a@b.c' };
const USER = { id: 'u1', locale: 'ar' };

describe('CodesService', () => {
  let prisma: any;
  let crypto: any;
  let config: any;
  let staff: any;

  const make = (sms: SmsSender = new CaptureSmsSender(), email: EmailSender = new CaptureEmailSender()) =>
    new CodesService(prisma, crypto, config, sms, email, staff);

  const providerSms = (approve: (code: string) => boolean | Promise<boolean>): SmsSender => ({
    name: 'twilio_verify', relayedByStaff: false, providerChecksCode: true,
    send: jest.fn().mockResolvedValue(undefined),
    check: jest.fn(async (_to: string, code: string) => approve(code)),
  });

  beforeEach(() => {
    captureOutbox.clear();
    prisma = {
      verificationToken: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 't1', ...data })),
        update: jest.fn().mockResolvedValue({ attempts: 1 }),
      },
      loginAttempt: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(0),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ fullName: 'Sidi', phone: PHONE.to, email: null, roles: [] }) },
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      // يدعم الشكلين: دالة معاملة تفاعلية، أو مصفوفة عمليات ذرية
      $transaction: jest
        .fn()
        .mockImplementation((arg: unknown) => (Array.isArray(arg) ? Promise.all(arg) : (arg as (tx: unknown) => unknown)(prisma))),
    };
    staff = {
      notifyOnce: jest.fn().mockResolvedValue(true),
      countSince: jest.fn().mockResolvedValue(0),
      resolveFor: jest.fn().mockResolvedValue(1),
    };
    crypto = {
      sha256: sha,
      // بصمة لا تحوي الرمز، كما في الخادم (المفتاح يمثّله التصنيف هنا)
      hmac: (v: string, label: string) => sha(`${label}|${v}`),
      timingSafeEquals: (a: string, b: string) => a === b,
      randomNumericCode: () => '482913',
      randomToken: () => 'opaque',
      encrypt: (v: string) => `enc:${v}`,
    };
    config = { get: (k: string) => ({ 'security.resendCooldownSeconds': 60, 'security.maxCodeAttempts': 5 })[k] };
  });

  const live = (over: Record<string, unknown> = {}) => ({
    id: 't1', codeHash: sha('482913'), attempts: 0, createdAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date(Date.now() + 60_000), ...over,
  });

  describe('issue', () => {
    it('stores only the digest and sends the code (SMS provider)', async () => {
      expect(await make().issue(USER, 'PHONE_VERIFY', PHONE)).toBe('SENT');
      const data = prisma.verificationToken.create.mock.calls[0][0].data;
      // HMAC بمفتاح الخادم مربوط بالحساب والغرض، لا SHA-256 مجرد
      expect(data.codeHash).toBe(`h1:${sha('otp:pv|u1:482913')}`);
      expect(data.codeHash).not.toBe(sha('482913'));
      expect(data.codeEnc).toBeUndefined();
      expect(JSON.stringify(data)).not.toContain('482913');
      expect(captureOutbox.lastCode(PHONE.to)).toBe('482913');
      // older live codes for the same purpose stop working
      expect(prisma.verificationToken.updateMany.mock.calls[0][0].where).toEqual({ userId: 'u1', purpose: 'PHONE_VERIFY', consumedAt: null });
    });

    it('owner relay keeps an encrypted copy for the dashboard and reuses a live one', async () => {
      await make(new OwnerRelaySmsSender()).issue(USER, 'PHONE_LOGIN', PHONE);
      expect(prisma.verificationToken.create.mock.calls[0][0].data.codeEnc).toBe('enc:482913');

      prisma.verificationToken.findFirst.mockResolvedValue({ codeEnc: 'enc:111111' });
      expect(await make(new OwnerRelaySmsSender()).issue(USER, 'PHONE_LOGIN', PHONE)).toBe('REUSED');
      expect(prisma.verificationToken.create).toHaveBeenCalledTimes(1);
    });

    it('keeps where the code went, and reuses a relayed code only for that same number', async () => {
      await make(new OwnerRelaySmsSender()).issue(USER, 'PHONE_VERIFY', PHONE);
      expect(prisma.verificationToken.create.mock.calls[0][0].data.destination).toBe(PHONE.to);
      // البحث عن رمز حيّ مقيّد بالوجهة: رقم آخر يحتاج رمزًا جديدًا
      expect(prisma.verificationToken.findFirst.mock.calls[0][0].where).toMatchObject({ destination: PHONE.to });
    });

    it('a private code (recovery) is never put where staff can read it', async () => {
      await expect(make(new OwnerRelaySmsSender()).issue(USER, 'ACCOUNT_RECOVERY', PHONE, { private: true })).rejects.toMatchObject({
        response: { error: 'PRIVATE_CHANNEL_UNAVAILABLE' },
      });
      expect(prisma.verificationToken.create).not.toHaveBeenCalled();
      expect(make(new OwnerRelaySmsSender()).canDeliverPrivately(PHONE)).toBe(false);
      expect(make(new OwnerRelaySmsSender()).canDeliverPrivately(EMAIL)).toBe(true);
      expect(make(undefined, new DisabledEmailSender()).canDeliverPrivately(EMAIL)).toBe(false);
    });

    it('with the provider making the code, stores a marker that no code can match', async () => {
      const sms = providerSms(() => true);
      await make(sms).issue(USER, 'PHONE_LOGIN', PHONE);
      expect(sms.send).toHaveBeenCalledWith(PHONE.to, null, 'PHONE_LOGIN');
      expect(prisma.verificationToken.create.mock.calls[0][0].data.codeHash).toBe('provider:opaque');
    });

    it('cooldown: 429 RESEND_COOLDOWN, or a quiet skip when the answer must not change', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue({ createdAt: new Date(Date.now() - 30_000) });
      await expect(make().issue(USER, 'EMAIL_VERIFY', EMAIL)).rejects.toMatchObject({ status: 429, response: { retryAfter: 30 } });
      expect(await make().issue(USER, 'EMAIL_VERIFY', EMAIL, { onCooldown: 'skip' })).toBe('COOLDOWN');
      expect(captureOutbox.email).toHaveLength(0);
    });

    it('email off: EMAIL_NOT_CONFIGURED before anything is stored', async () => {
      await expect(make(undefined, new DisabledEmailSender()).issue(USER, 'EMAIL_VERIFY', EMAIL)).rejects.toMatchObject({
        response: { error: 'EMAIL_NOT_CONFIGURED' },
      });
      expect(prisma.verificationToken.create).not.toHaveBeenCalled();
    });

    it('a code that could not be sent is burnt at once', async () => {
      const email: EmailSender = { name: 'resend', enabled: true, send: () => Promise.reject(new Error('down')) };
      await expect(make(undefined, email).issue(USER, 'EMAIL_VERIFY', EMAIL)).rejects.toMatchObject({
        response: { error: 'EMAIL_SEND_FAILED' },
      });
      expect(prisma.verificationToken.update).toHaveBeenCalledWith({ where: { id: 't1' }, data: { consumedAt: expect.any(Date) } });
    });
  });

  describe('per-account cap (independent of IP)', () => {
    const wrongGuesses = (n: number) => Array.from({ length: n }, (_, i) => ({ createdAt: new Date(Date.now() - (i + 1) * 60_000) }));

    it('serialises issuing per account with a transaction lock', async () => {
      await make().issue(USER, 'PHONE_LOGIN', PHONE);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(prisma.$queryRaw.mock.calls[0].join(' ')).toContain('pg_try_advisory_xact_lock');
    });

    it('a request that cannot take the lock at once answers like the cooldown, without waiting', async () => {
      prisma.$queryRaw.mockResolvedValue([{ locked: false }]);
      expect(await make().issue(USER, 'PHONE_LOGIN', PHONE, { onCooldown: 'skip' })).toBe('COOLDOWN');
      await expect(make(new OwnerRelaySmsSender()).issue(USER, 'PHONE_LOGIN', PHONE)).rejects.toMatchObject({
        status: 429, response: { error: 'RESEND_COOLDOWN', retryAfter: expect.any(Number) },
      });
      expect(prisma.verificationToken.findFirst).not.toHaveBeenCalled();
      expect(prisma.verificationToken.create).not.toHaveBeenCalled();
    });

    it('a staff account gets a stricter reset budget (5 wrong guesses, 3 codes a day)', async () => {
      prisma.user.findUnique.mockResolvedValue({ fullName: 'Owner', phone: PHONE.to, email: null, roles: [{ role: { name: 'super_admin' } }] });
      prisma.loginAttempt.findMany.mockResolvedValue(wrongGuesses(5));
      expect(await make().issue(USER, 'PASSWORD_RESET', PHONE, { onCooldown: 'skip' })).toBe('LIMITED');
      prisma.loginAttempt.findMany.mockResolvedValue([]);
      prisma.verificationToken.findMany.mockResolvedValue([3, 2, 1].map((h) => ({ createdAt: new Date(Date.now() - h * 3_600_000), purpose: 'PASSWORD_RESET' })));
      expect(await make().issue(USER, 'PASSWORD_RESET', PHONE, { onCooldown: 'skip' })).toBe('LIMITED');
      // the same history for a customer is still within budget
      prisma.user.findUnique.mockResolvedValue({ fullName: 'C', phone: PHONE.to, email: null, roles: [{ role: { name: 'customer' } }] });
      prisma.loginAttempt.findMany.mockResolvedValue(wrongGuesses(5));
      expect(await make().issue(USER, 'PASSWORD_RESET', PHONE, { onCooldown: 'skip' })).toBe('SENT');
    });

    it('counts from the last reopen marker staff set, ignoring older guesses and codes', async () => {
      const reopenedAt = new Date(Date.now() - 600_000);
      prisma.loginAttempt.findFirst.mockImplementation(({ where }: any) =>
        Promise.resolve(where.reason === 'reopened' ? { createdAt: reopenedAt } : null));
      await make().issue(USER, 'PASSWORD_RESET', PHONE);
      expect(prisma.loginAttempt.findMany.mock.calls[0][0].where.createdAt).toEqual({ gte: reopenedAt });
      expect(prisma.verificationToken.findMany.mock.calls[0][0].where.createdAt).toEqual({ gte: reopenedAt });
    });

    it('past the wrong-guess cap: nothing is issued, a quiet LIMITED or 429 CODE_LIMIT_REACHED with retryAfter', async () => {
      prisma.loginAttempt.findMany.mockResolvedValue(wrongGuesses(20));
      expect(await make(new OwnerRelaySmsSender()).issue(USER, 'PASSWORD_RESET', PHONE, { onCooldown: 'skip' })).toBe('LIMITED');
      const err = await make().issue(USER, 'PHONE_LOGIN', PHONE).catch((e) => e);
      expect(err.status).toBe(429);
      expect(err.response).toMatchObject({ error: 'CODE_LIMIT_REACHED', retryAfter: expect.any(Number) });
      expect(err.response.retryAfter).toBeGreaterThan(23 * 3600);
      expect(prisma.verificationToken.create).not.toHaveBeenCalled();
      expect(prisma.verificationToken.updateMany).not.toHaveBeenCalled(); // the live code (if any) is not burnt by a refused request
      // counted per account and per group, never per IP
      expect(prisma.loginAttempt.findMany.mock.calls[0][0].where).toMatchObject({ identifier: 'otp:access:u1', success: false });
      expect(prisma.verificationToken.findMany.mock.calls[0][0].where).toMatchObject({
        userId: 'u1', purpose: { in: ['PHONE_LOGIN', 'PASSWORD_RESET', 'ACCOUNT_RECOVERY'] },
      });
    });

    it('tells the owner once, without the code or the full number', async () => {
      prisma.loginAttempt.findMany.mockResolvedValue(wrongGuesses(20));
      await make(new OwnerRelaySmsSender()).issue(USER, 'PHONE_LOGIN', PHONE, { onCooldown: 'skip' });
      expect(staff.notifyOnce).toHaveBeenCalledTimes(1);
      const notice = staff.notifyOnce.mock.calls[0][0];
      expect(notice).toMatchObject({
        type: 'auth.code_limit', priority: 'HIGH', entityType: 'User', entityId: 'u1', link: '/customers/u1',
        dedupeKey: expect.stringMatching(/^auth\.code_limit:access:u1:\d{4}-\d{2}-\d{2}$/),
      });
      const text = JSON.stringify(notice);
      expect(text).toContain('+222******56');
      expect(text).not.toContain(PHONE.to);
      expect(text).not.toContain('482913');
    });

    it('past a few accounts a day, customers get one urgent summary instead of a notice each', async () => {
      prisma.loginAttempt.findMany.mockResolvedValue(wrongGuesses(20));
      staff.countSince.mockResolvedValue(5);
      await make(new OwnerRelaySmsSender()).issue(USER, 'PHONE_LOGIN', PHONE, { onCooldown: 'skip' });
      expect(staff.notifyOnce).toHaveBeenCalledTimes(1);
      const notice = staff.notifyOnce.mock.calls[0][0];
      expect(notice).toMatchObject({ type: 'auth.code_limit', priority: 'URGENT', dedupeKey: expect.stringMatching(/^auth\.code_limit:summary:\d{4}-\d{2}-\d{2}$/) });
      expect(notice.entityId).toBeUndefined();
      expect(JSON.stringify(notice)).not.toContain(PHONE.to);
    });

    it('a staff account under attack is URGENT, and is always told on its own', async () => {
      prisma.loginAttempt.findMany.mockResolvedValue(wrongGuesses(20));
      prisma.user.findUnique.mockResolvedValue({ fullName: 'Owner', phone: PHONE.to, email: null, roles: [{ role: { name: 'super_admin' } }] });
      staff.countSince.mockResolvedValue(50);
      await make().issue(USER, 'PASSWORD_RESET', PHONE, { onCooldown: 'skip' });
      // حساب موظف ينبَّه وحده دائمًا، حتى بعد التلخيص
      expect(staff.notifyOnce.mock.calls[0][0]).toMatchObject({ priority: 'URGENT', entityId: 'u1' });
    });

    it('relay mode now waits between codes too (escalating), quietly or with RESEND_COOLDOWN', async () => {
      prisma.verificationToken.findMany.mockResolvedValue([
        { createdAt: new Date(Date.now() - 90_000), purpose: 'PHONE_LOGIN' },
        { createdAt: new Date(Date.now() - 600_000), purpose: 'PHONE_LOGIN' },
      ]);
      // رمزان بلا استعمال ناجح: دقيقتان من آخرهما، مرّ منها 90 ثانية
      expect(await make(new OwnerRelaySmsSender()).issue(USER, 'PHONE_LOGIN', PHONE, { onCooldown: 'skip' })).toBe('COOLDOWN');
      await expect(make(new OwnerRelaySmsSender()).issue(USER, 'PHONE_LOGIN', PHONE)).rejects.toMatchObject({
        status: 429, response: { error: 'RESEND_COOLDOWN', retryAfter: 30 },
      });
      expect(prisma.verificationToken.create).not.toHaveBeenCalled();
      expect(staff.notifyOnce).not.toHaveBeenCalled();
      // نجاح بعد آخر رمز: لا مهلة
      prisma.loginAttempt.findFirst.mockResolvedValue({ createdAt: new Date(Date.now() - 10_000) });
      expect(await make(new OwnerRelaySmsSender()).issue(USER, 'PHONE_LOGIN', PHONE)).toBe('SENT');
    });

    it('a code a staff member or the owner issues by hand is not stopped by the cap', async () => {
      prisma.loginAttempt.findMany.mockResolvedValue(wrongGuesses(20));
      expect(await make().issue(USER, 'ACCOUNT_RECOVERY', PHONE, { private: true, staffIssued: true })).toBe('SENT');
      expect(prisma.loginAttempt.findMany).not.toHaveBeenCalled();
    });

    it('records each compared guess on the account, and alerts when the wrong ones reach the cap', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live({ codeHash: `h1:${sha('otp:pl|u1:482913')}` }));
      await expect(make().consume('u1', 'PHONE_LOGIN', '000000')).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
      expect(prisma.loginAttempt.create.mock.calls[0][0].data).toMatchObject({
        identifier: 'otp:access:u1', ipAddress: 'account', success: false, reason: 'wrong_code:PHONE_LOGIN',
      });
      expect(staff.notifyOnce).not.toHaveBeenCalled();

      prisma.loginAttempt.count.mockResolvedValue(20);
      await expect(make().consume('u1', 'PHONE_LOGIN', '111111')).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
      expect(staff.notifyOnce).toHaveBeenCalledTimes(1);

      await make().consume('u1', 'PHONE_LOGIN', '482913');
      expect(prisma.loginAttempt.create.mock.calls[2][0].data).toMatchObject({ identifier: 'otp:access:u1', success: true });
    });

    it('a platform-wide wave of wrong guesses raises one urgent notice per hour, without slowing anyone', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live({ codeHash: `h1:${sha('otp:pl|u1:482913')}` }));
      prisma.loginAttempt.count.mockImplementation(({ where }: any) => Promise.resolve(where.identifier ? 1 : 200));
      await expect(make().consume('u1', 'PHONE_LOGIN', '000000')).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
      const spike = staff.notifyOnce.mock.calls.map((c: any[]) => c[0]).find((n: any) => n.type === 'auth.code_spike');
      expect(spike).toMatchObject({ priority: 'URGENT', dedupeKey: expect.stringMatching(/^auth\.code_spike:\d{4}-\d{2}-\d{2}T\d{2}$/) });
      // counted on the account rows only (their own index), whatever the account
      const global = prisma.loginAttempt.count.mock.calls.map((c: any[]) => c[0].where).find((w: any) => !w.identifier);
      expect(global).toMatchObject({ ipAddress: 'account', success: false });
    });

    it('below the platform threshold there is no wave notice', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live({ codeHash: `h1:${sha('otp:pl|u1:482913')}` }));
      prisma.loginAttempt.count.mockResolvedValue(3);
      await expect(make().consume('u1', 'PHONE_LOGIN', '000000')).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
      expect(staff.notifyOnce).not.toHaveBeenCalled();
    });

    it('a guess past the attempt limit is not compared, so it is not recorded as a guess', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live({ attempts: 5 }));
      prisma.verificationToken.update.mockResolvedValue({ attempts: 6 });
      await expect(make().consume('u1', 'PHONE_LOGIN', '000000')).rejects.toMatchObject({ response: { error: 'CODE_ATTEMPTS_EXCEEDED' } });
      expect(prisma.loginAttempt.create).not.toHaveBeenCalled();
    });
  });

  describe('reopenBudget (staff action)', () => {
    beforeEach(() => {
      prisma.user.findFirst = jest.fn().mockResolvedValue({ id: 'u1', roles: [{ role: { name: 'customer' } }] });
      prisma.loginAttempt.createMany = jest.fn().mockResolvedValue({ count: 2 });
      prisma.auditLog = { create: jest.fn().mockResolvedValue({}) };
    });

    it('writes a reopen marker per group (nothing deleted), audits it and closes the notice', async () => {
      expect(await make().reopenBudget('u1', { id: 'staff1', roles: ['support'] })).toEqual({ reopened: ['access', 'verify'] });
      expect(prisma.loginAttempt.createMany.mock.calls[0][0].data).toEqual([
        { identifier: 'otp:access:u1', ipAddress: 'account', success: true, reason: 'reopened' },
        { identifier: 'otp:verify:u1', ipAddress: 'account', success: true, reason: 'reopened' },
      ]);
      expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
        userId: 'staff1', action: 'auth.code_budget_reset', entityType: 'User', entityId: 'u1',
      });
      expect(staff.resolveFor).toHaveBeenCalledWith('User', 'u1', ['auth.code_limit']);
      // العلامة وسجل التدقيق في معاملة واحدة
      expect(Array.isArray(prisma.$transaction.mock.calls.at(-1)[0])).toBe(true);
      expect(prisma.$transaction.mock.calls.at(-1)[0]).toHaveLength(2);
      await make().reopenBudget('u1', { id: 'staff1', roles: ['support'] }, 'verify');
      expect(prisma.loginAttempt.createMany.mock.calls[1][0].data).toHaveLength(1);
    });

    it("a staff account's codes are reopened by the owner only; a missing account is 404", async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'u1', roles: [{ role: { name: 'admin' } }] });
      await expect(make().reopenBudget('u1', { id: 's', roles: ['admin'] })).rejects.toMatchObject({ response: { error: 'CODE_BUDGET_STAFF_ACCOUNT' } });
      await expect(make().reopenBudget('u1', { id: 'o', roles: ['super_admin'] })).resolves.toEqual({ reopened: ['access', 'verify'] });
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(make().reopenBudget('u1', { id: 'o', roles: ['super_admin'] })).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('stored digest (HMAC, with old SHA-256 codes still accepted)', () => {
    it('accepts a new HMAC code, bound to its account and purpose', async () => {
      const hmacRow = live({ codeHash: `h1:${sha('otp:pv|u1:482913')}` });
      prisma.verificationToken.findFirst.mockResolvedValue(hmacRow);
      await make().consume('u1', 'PHONE_VERIFY', '482913');
      // the same digest does not prove the code for another purpose
      prisma.verificationToken.findFirst.mockResolvedValue(hmacRow);
      await expect(make().consume('u1', 'PHONE_LOGIN', '482913')).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
    });

    it('never puts the purpose into the hashed value: it selects the key instead', async () => {
      const hmac = jest.spyOn(crypto, 'hmac');
      await make().issue(USER, 'PASSWORD_RESET', PHONE);
      expect(hmac).toHaveBeenCalledWith('u1:482913', 'otp:rs');
      expect(hmac.mock.calls.every(([value]: any[]) => !/PASSWORD|RESET/i.test(value))).toBe(true);
    });

    it('only old SHA-256 codes made before the fixed cut-off date are accepted', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live({ codeHash: sha('482913'), createdAt: new Date('2027-01-01T00:00:00Z') }));
      await expect(make().consume('u1', 'PHONE_VERIFY', '482913')).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
      prisma.verificationToken.findFirst.mockResolvedValue(live({ codeHash: sha('482913'), createdAt: new Date('2026-12-31T23:59:00Z') }));
      await make().consume('u1', 'PHONE_VERIFY', '482913');
    });

    it('still accepts a live code stored with plain SHA-256 before this release, until it expires', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live({ codeHash: sha('482913') }));
      await make().consume('u1', 'PHONE_VERIFY', '482913');
      prisma.verificationToken.findFirst.mockResolvedValue(live({ codeHash: sha('482913'), expiresAt: new Date(Date.now() - 1) }));
      await expect(make().consume('u1', 'PHONE_VERIFY', '482913')).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
    });

    it('a legacy digest cannot be matched by sending the digest itself', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live({ codeHash: sha('482913') }));
      await expect(make().consume('u1', 'PHONE_VERIFY', sha('482913'))).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
    });
  });

  describe('consume', () => {
    it('accepts the right code once', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live());
      await make().consume('u1', 'PHONE_VERIFY', '482913');
      expect(prisma.verificationToken.updateMany).toHaveBeenCalledWith({ where: { id: 't1', consumedAt: null }, data: { consumedAt: expect.any(Date) } });
    });

    it('a parallel use of the same code loses', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live());
      prisma.verificationToken.updateMany.mockResolvedValue({ count: 0 });
      await expect(make().consume('u1', 'PHONE_VERIFY', '482913')).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
    });

    it('rejects a wrong, a missing and an expired code alike', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live());
      await expect(make().consume('u1', 'PHONE_VERIFY', '000000')).rejects.toThrow('Invalid or expired code');
      prisma.verificationToken.findFirst.mockResolvedValue(null);
      await expect(make().consume('u1', 'PHONE_VERIFY', '482913')).rejects.toThrow('Invalid or expired code');
      prisma.verificationToken.findFirst.mockResolvedValue(live({ expiresAt: new Date(Date.now() - 1) }));
      await expect(make().consume('u1', 'PHONE_VERIFY', '482913')).rejects.toThrow('Invalid or expired code');
    });

    it('counts every guess first and burns the code past the limit, even for the right one', async () => {
      prisma.verificationToken.findFirst.mockResolvedValue(live({ attempts: 5 }));
      prisma.verificationToken.update.mockResolvedValue({ attempts: 6 });
      await expect(make().consume('u1', 'PHONE_VERIFY', '482913')).rejects.toMatchObject({ response: { error: 'CODE_ATTEMPTS_EXCEEDED' } });
      expect(prisma.verificationToken.update.mock.calls[0][0].data).toEqual({ attempts: { increment: 1 } });
    });

    it('asks the provider when it made the code', async () => {
      const sms = providerSms((c) => c === '777777');
      prisma.verificationToken.findFirst.mockResolvedValue(live({ codeHash: 'provider:x' }));
      await make(sms).consume('u1', 'PHONE_LOGIN', '777777', PHONE);
      expect(sms.check).toHaveBeenCalledWith(PHONE.to, '777777');

      await expect(make(sms).consume('u1', 'PHONE_LOGIN', '111111', PHONE)).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
      // without knowing where the code went, a provider code cannot be checked
      await expect(make(sms).consume('u1', 'PHONE_LOGIN', '777777')).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
    });

    it('a provider outage is not a wrong code', async () => {
      const sms = providerSms(() => Promise.reject(new Error('503')));
      prisma.verificationToken.findFirst.mockResolvedValue(live({ codeHash: 'provider:x' }));
      await expect(make(sms).consume('u1', 'PHONE_LOGIN', '123456', PHONE)).rejects.toMatchObject({ response: { error: 'SMS_CHECK_FAILED' } });
    });
  });
});
