import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { AuthService } from '../../src/modules/auth/auth.service';
import { TokenService } from '../../src/modules/auth/token.service';
import { CodesService } from '../../src/modules/auth/codes.service';
import { LoginGuardService } from '../../src/modules/auth/login-guard.service';
import { RecoveryService } from '../../src/modules/auth/recovery.service';
import { JwtStrategy } from '../../src/modules/auth/strategies/jwt.strategy';
import { StaffNotificationsService } from '../../src/modules/staff-notifications/staff-notifications.service';
import { CaptureSmsSender, OwnerRelaySmsSender } from '../../src/modules/auth/senders/sms-sender';
import { PasskeysService } from '../../src/modules/auth/passkeys.service';
import { CaptureEmailSender, DisabledEmailSender } from '../../src/modules/auth/senders/email-sender';
import { issueOwnerResetCode } from '../../src/bootstrap/owner-reset';
import { captureOutbox } from '../../src/modules/auth/senders/capture-outbox';

/**
 * Accounts against a real Postgres: the lockout that cannot be turned against
 * the owner, single-use codes under concurrency, device sessions across
 * rotation and sign-out, and a full support-assisted recovery.
 */
describe('Accounts & sign-in (integration)', () => {
  let prisma: PrismaService;
  let crypto: CryptoService;
  let tokens: TokenService;
  let codes: CodesService;
  let auth: AuthService;
  let recovery: RecoveryService;
  let strategy: JwtStrategy;
  let jwt: JwtService;
  let relayAuth: AuthService;
  let passkeys: PasskeysService;
  const password = `Pw${randomUUID().slice(0, 8)}A1z`;
  const OWNER_IP = '41.188.1.10';
  const STRANGER_IP = '102.33.4.5';
  const phone = () => `+2224${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;

  beforeAll(async () => {
    const values: Record<string, unknown> = {
      'crypto.encryptionKey': process.env.ENCRYPTION_KEY,
      'jwt.accessSecret': process.env.JWT_ACCESS_SECRET,
      'jwt.accessTtl': '15m',
      'jwt.refreshTtl': '30d',
      'currency.base': 'USD',
      'auth.webauthn.origins': 'https://store.example.com',
    };
    const config = {
      get: (k: string) => values[k],
      getOrThrow: (k: string) => values[k],
    } as unknown as ConfigService;

    prisma = new PrismaService();
    await prisma.$connect();
    crypto = new CryptoService(config);
    jwt = new JwtService({});
    tokens = new TokenService(jwt, config, prisma, crypto, { tokenReuseDetected: { inc: () => undefined } } as never);
    const staff = new StaffNotificationsService(prisma);
    codes = new CodesService(prisma, crypto, config, new CaptureSmsSender(), new CaptureEmailSender(), staff);
    const guard = new LoginGuardService(prisma, config);
    auth = new AuthService(prisma, crypto, tokens, config, codes, guard);
    recovery = new RecoveryService(prisma, crypto, codes, guard, tokens, staff);
    strategy = new JwtStrategy(config, prisma);
    // الإعداد الافتراضي في الإنتاج: المالك يرسل الرموز بنفسه من صفحة «رموز التحقق»
    relayAuth = new AuthService(
      prisma, crypto, tokens, config, new CodesService(prisma, crypto, config, new OwnerRelaySmsSender(), new CaptureEmailSender(), staff), guard,
    );
    passkeys = new PasskeysService(prisma, tokens, config);
  });

  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    captureOutbox.clear();
    for (const name of ['customer', 'agent', 'support', 'super_admin']) {
      await prisma.role.upsert({ where: { name }, update: {}, create: { name, isSystem: true } });
    }
    await prisma.currency.upsert({
      where: { code: 'USD' }, update: {},
      create: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true },
    });
  });

  /** A WhatsApp customer whose number is verified and who added a password. */
  async function verifiedOwnerAccount() {
    const number = phone();
    const user = await prisma.user.create({
      data: { phone: number, fullName: 'Owner', phoneVerifiedAt: new Date(), passwordHash: await crypto.hashPassword(password) },
    });
    return { user, number };
  }

  const sidOf = (accessToken: string) => (jwt.decode(accessToken) as { sid: string }).sid;

  describe('brute force (audit M2)', () => {
    it('a stranger hammering the owner\'s number is stopped, the owner still signs in from their device', async () => {
      const { number } = await verifiedOwnerAccount();

      const stranger = () => auth.login({ identifier: number, password: 'WrongPass123' }, { ip: STRANGER_IP });
      await expect(stranger()).rejects.toMatchObject({ response: { error: 'INVALID_CREDENTIALS' } });
      await expect(stranger()).rejects.toMatchObject({ response: { error: 'INVALID_CREDENTIALS' } });
      // the progressive delay kicks in at once
      await expect(stranger()).rejects.toMatchObject({ response: { error: 'TOO_MANY_ATTEMPTS' } });

      // …and five failures within the window lock that pair, even for the right password
      await prisma.loginAttempt.createMany({
        data: Array.from({ length: 3 }, (_, i) => ({
          identifier: number, ipAddress: STRANGER_IP, success: false, createdAt: new Date(Date.now() - (i + 1) * 60_000),
        })),
      });
      await expect(auth.login({ identifier: number, password }, { ip: STRANGER_IP })).rejects.toMatchObject({
        response: { error: 'TOO_MANY_ATTEMPTS' },
      });

      // the owner, from their own phone, is not locked out
      const pair = await auth.login({ identifier: number, password }, { ip: OWNER_IP, userAgent: 'iPhone Safari/1' });
      expect(pair.accessToken).toBeDefined();
    });

    it('one IP failing on many accounts is locked everywhere, other IPs are not', async () => {
      await prisma.loginAttempt.createMany({
        data: Array.from({ length: 30 }, (_, i) => ({ identifier: `x${i}@spray.test`, ipAddress: STRANGER_IP, success: false })),
      });
      const { number } = await verifiedOwnerAccount();
      await expect(auth.login({ identifier: number, password }, { ip: STRANGER_IP })).rejects.toMatchObject({
        response: { error: 'TOO_MANY_ATTEMPTS' },
      });
      await expect(auth.login({ identifier: number, password }, { ip: OWNER_IP })).resolves.toHaveProperty('accessToken');
    });
  });

  describe('codes', () => {
    it('a code works once, even when two requests race with it', async () => {
      const { user, number } = await verifiedOwnerAccount();
      await codes.issue(user, 'PASSWORD_RESET', { kind: 'phone', to: number });
      const code = captureOutbox.lastCode(number) as string;

      const results = await Promise.allSettled([
        codes.consume(user.id, 'PASSWORD_RESET', code),
        codes.consume(user.id, 'PASSWORD_RESET', code),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const row = await prisma.verificationToken.findFirstOrThrow({ where: { userId: user.id } });
      expect(row.codeHash).not.toContain(code);
      expect(row.codeEnc).toBeNull();
    });

    it('reset by phone: proven code → new password works, old sessions end', async () => {
      const { number } = await verifiedOwnerAccount();
      const before = await auth.login({ identifier: number, password }, { ip: OWNER_IP });

      await auth.forgotPassword({ identifier: number });
      const code = captureOutbox.lastCode(number) as string;
      const fresh = `Nw${randomUUID().slice(0, 8)}B2y`;
      await auth.resetPassword({ identifier: number, code, newPassword: fresh }, { ip: OWNER_IP });

      await expect(tokens.rotate(before.refreshToken)).rejects.toMatchObject({ response: { error: 'SESSION_ENDED' } });
      await expect(auth.login({ identifier: number, password }, { ip: OWNER_IP })).rejects.toBeDefined();
      await expect(auth.login({ identifier: number, password: fresh }, { ip: '8.8.8.8' })).resolves.toHaveProperty('accessToken');
    });

    it('a password reset drops every passkey', async () => {
      const { user, number } = await verifiedOwnerAccount();
      await prisma.passkey.create({ data: { userId: user.id, credentialId: `cred-${randomUUID()}`, publicKey: Buffer.from([1]) } });
      await auth.forgotPassword({ identifier: number });
      await auth.resetPassword({ identifier: number, code: captureOutbox.lastCode(number) as string, newPassword: `Nw${randomUUID().slice(0, 8)}B2y` }, { ip: OWNER_IP });
      expect(await prisma.passkey.count({ where: { userId: user.id } })).toBe(0);
    });
  });

  describe('device sessions', () => {
    it('lists devices, keeps the session across refreshes, and signs out the others at once', async () => {
      const { user, number } = await verifiedOwnerAccount();
      const phoneSession = await auth.login({ identifier: number, password }, { ip: OWNER_IP, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1' });
      const laptop = await auth.login({ identifier: number, password }, { ip: '8.8.4.4', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/126.0 Safari/537.36' });

      const rotated = await tokens.rotate(phoneSession.refreshToken, { ip: OWNER_IP });
      expect(sidOf(rotated.accessToken)).toBe(sidOf(phoneSession.accessToken));

      const list = await auth.listSessions(user.id, sidOf(rotated.accessToken));
      expect(list).toHaveLength(2);
      expect(list[0]).toMatchObject({ current: true, deviceInfo: 'iPhone · Safari', ipAddress: OWNER_IP });
      expect(list[1]).toMatchObject({ current: false, deviceInfo: 'Windows · Chrome' });

      await auth.revokeOtherSessions(user.id, sidOf(rotated.accessToken), { ip: OWNER_IP });

      // the laptop's refresh token is over, and its still-unexpired access token is refused now
      await expect(tokens.rotate(laptop.refreshToken)).rejects.toMatchObject({ response: { error: 'SESSION_ENDED' } });
      await expect(strategy.validate(jwt.decode(laptop.accessToken))).rejects.toThrow('Session ended');
      // the phone carries on
      await expect(strategy.validate(jwt.decode(rotated.accessToken))).resolves.toMatchObject({ id: user.id });
      await expect(tokens.rotate(rotated.refreshToken)).resolves.toHaveProperty('accessToken');

      const audit = await prisma.auditLog.findMany({ where: { userId: user.id, action: 'auth.sessions_revoked_others' } });
      expect(audit).toHaveLength(1);
    });

    it('replaying a rotated token is still treated as theft', async () => {
      const { user, number } = await verifiedOwnerAccount();
      const first = await auth.login({ identifier: number, password }, { ip: OWNER_IP });
      await tokens.rotate(first.refreshToken);
      // بعد مهلة الدقيقة: إعادة استعمال الرمز القديم سرقة
      await prisma.refreshToken.updateMany({ where: { userId: user.id, replacedBy: { not: null } }, data: { revokedAt: new Date(Date.now() - 5 * 60_000) } });
      await expect(tokens.rotate(first.refreshToken)).rejects.toThrow(/reuse detected/);
      expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
    });

    it('two requests that renew one after the other with the same token keep the customer signed in', async () => {
      const { user, number } = await verifiedOwnerAccount();
      const first = await auth.login({ identifier: number, password }, { ip: OWNER_IP });
      const a = await tokens.rotate(first.refreshToken);
      // الرد الأول ضاع في الطريق، فأعاد الجهاز الرمز نفسه بعد ثوانٍ: لا تُنهى الجلسات
      const b = await tokens.rotate(first.refreshToken);
      await expect(strategy.validate(jwt.decode(b.accessToken))).resolves.toMatchObject({ id: user.id });
      expect(sidOf(b.accessToken)).toBe(sidOf(a.accessToken));
      // الجهاز يكمل بآخر رمز وصله، وفي الجلسة رمز حيّ واحد فقط
      expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(1);
      const c = await tokens.rotate(b.refreshToken);
      await expect(tokens.rotate(c.refreshToken)).resolves.toHaveProperty('accessToken');
    });

    it('three parallel refreshes with one token: one live chain, the third is refused alone, other devices stay', async () => {
      const { user, number } = await verifiedOwnerAccount();
      const phoneApp = await auth.login({ identifier: number, password }, { ip: OWNER_IP });
      const first = await auth.login({ identifier: number, password }, { ip: OWNER_IP });
      const results = await Promise.allSettled([
        tokens.rotate(first.refreshToken), tokens.rotate(first.refreshToken), tokens.rotate(first.refreshToken),
      ]);
      // لا خروج من كل الأجهزة مهما كان ترتيب الطلبات
      for (const r of results) {
        if (r.status === 'rejected') expect(r.reason).toMatchObject({ response: { error: 'SESSION_ENDED' } });
      }
      expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
      await expect(tokens.rotate(phoneApp.refreshToken)).resolves.toHaveProperty('accessToken');
      // رمز حيّ واحد لجلسة المتصفح
      const sid = sidOf(first.accessToken);
      expect(await prisma.refreshToken.count({ where: { userId: user.id, sessionId: sid, revokedAt: null } })).toBe(1);
    });

    it('a replay whose successor was really used is still theft: every session ends', async () => {
      const { user, number } = await verifiedOwnerAccount();
      await auth.login({ identifier: number, password }, { ip: OWNER_IP });
      const first = await auth.login({ identifier: number, password }, { ip: OWNER_IP });
      const next = await tokens.rotate(first.refreshToken);
      await tokens.rotate(next.refreshToken);
      await expect(tokens.rotate(first.refreshToken)).rejects.toThrow(/reuse detected/);
      expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
    });

    it("a thief's in-window replay is cut off as soon as the victim refreshes, without signing out other devices", async () => {
      const { user, number } = await verifiedOwnerAccount();
      const phoneApp = await auth.login({ identifier: number, password }, { ip: OWNER_IP });
      const first = await auth.login({ identifier: number, password }, { ip: OWNER_IP });
      const victim = await tokens.rotate(first.refreshToken);
      const thief = await tokens.rotate(first.refreshToken, { ip: STRANGER_IP });

      await expect(tokens.rotate(victim.refreshToken)).rejects.toMatchObject({ response: { error: 'SESSION_ENDED' } });
      await expect(tokens.rotate(thief.refreshToken)).rejects.toThrow();
      await expect(strategy.validate(jwt.decode(thief.accessToken))).rejects.toThrow('Session ended');
      expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(1);
      await expect(tokens.rotate(phoneApp.refreshToken)).resolves.toHaveProperty('accessToken');
    });
  });

  describe('owner-relayed codes (رموز التحقق)', () => {
    async function staffAccount(role: string) {
      const number = phone();
      const r = await prisma.role.findUniqueOrThrow({ where: { name: role } });
      const user = await prisma.user.create({
        data: { phone: number, fullName: role, phoneVerifiedAt: new Date(), roles: { create: { roleId: r.id } } },
      });
      return { user, number };
    }

    it("a staff account's login and reset codes are hidden from staff with users.write; the owner sees them", async () => {
      const { user: support, number } = await staffAccount('support');
      // حساب موظف لا يدخل بالرمز وحده: الرد نفسه ولا رمز دخول، ورمز إعادة التعيين وحده
      expect(await relayAuth.phoneStart({ phone: number }, { ip: STRANGER_IP })).toEqual({ status: 'CODE_REQUIRED' });
      expect(await prisma.verificationToken.count({ where: { userId: support.id } })).toBe(0);
      await relayAuth.forgotPassword({ identifier: number });
      const { user: owner, number: ownerNumber } = await staffAccount('super_admin');
      await relayAuth.forgotPassword({ identifier: ownerNumber });
      const customer = await prisma.user.create({ data: { phone: phone(), fullName: 'C', phoneVerifiedAt: new Date() } });
      await relayAuth.phoneStart({ phone: customer.phone as string }, { ip: OWNER_IP });

      const STAFF = { roles: ['support'] };
      const forStaff = (await relayAuth.listRelayPending(STAFF)).map((r) => r.user.id);
      expect(forStaff).toContain(customer.id);
      expect(forStaff).not.toContain(support.id);
      expect(forStaff).not.toContain(owner.id);

      const forOwner = await relayAuth.listRelayPending({ roles: ['super_admin'] });
      const ids = forOwner.map((r) => r.user.id);
      expect(ids).toEqual(expect.arrayContaining([customer.id, support.id, owner.id]));
      expect(forOwner.find((r) => r.user.id === owner.id)).toMatchObject({ purpose: 'PASSWORD_RESET', code: expect.stringMatching(/^\d{6}$/) });

      // ولا يستطيع الموظف حتى تعليمه «أُرسل»
      const hidden = forOwner.find((r) => r.user.id === support.id) as { id: string };
      await expect(relayAuth.markRelaySent(hidden.id, customer.id, STAFF)).rejects.toThrow('Code not found');
      await expect(relayAuth.markRelaySent(hidden.id, owner.id, { roles: ['super_admin'] })).resolves.toEqual({ sent: true });
    });

    it('an agent the owner made with a number only needs a code, and its code stays visible to staff', async () => {
      const agentRole = await prisma.role.findUniqueOrThrow({ where: { name: 'agent' } });
      const number = phone();
      const agent = await prisma.user.create({ data: { phone: number, fullName: 'Agent', roles: { create: { roleId: agentRole.id } } } });
      expect(await relayAuth.phoneStart({ phone: number, fullName: 'Thief' }, { ip: STRANGER_IP })).toEqual({ status: 'CODE_REQUIRED' });
      expect((await relayAuth.listRelayPending({ roles: ['support'] })).map((r) => r.user.id)).toContain(agent.id);
    });
  });

  describe('pre-registration takeover (someone signs in first on a number that is not theirs)', () => {
    it('no passkey before the number is verified; the first proof ends the earlier sessions and passkeys', async () => {
      const number = phone();
      // الدخيل يدخل أولًا على رقم غير مسجّل
      const intruder = await auth.phoneStart({ phone: number, fullName: 'Intruder' }, { ip: STRANGER_IP });
      if (intruder.status !== 'SIGNED_IN') throw new Error('expected a session');
      const user = await prisma.user.findUniqueOrThrow({ where: { phone: number } });
      await expect(passkeys.registrationOptions(user.id)).rejects.toMatchObject({ response: { error: 'PASSKEY_VERIFY_FIRST' } });
      // بصمة قديمة (من قبل هذا الإصلاح) تُحذف أيضًا
      await prisma.passkey.create({ data: { userId: user.id, credentialId: `cred-${randomUUID()}`, publicKey: Buffer.from([1]) } });

      // الحساب صار محميًّا بالبصمة: صاحب الرقم يحتاج رمزًا، والرمز يصله هو
      expect(await auth.phoneStart({ phone: number, fullName: 'Owner' }, { ip: OWNER_IP })).toEqual({ status: 'CODE_REQUIRED' });
      const code = captureOutbox.lastCode(number) as string;
      const owner = await auth.phoneLogin({ phone: number, code }, { ip: OWNER_IP });

      await expect(tokens.rotate(intruder.refreshToken)).rejects.toMatchObject({ response: { error: 'SESSION_ENDED' } });
      await expect(strategy.validate(jwt.decode(intruder.accessToken))).rejects.toThrow('Session ended');
      expect(await prisma.passkey.count({ where: { userId: user.id } })).toBe(0);
      await expect(strategy.validate(jwt.decode(owner.accessToken))).resolves.toMatchObject({ id: user.id });
      // بعد التوثيق تُضاف البصمة عاديًا
      await expect(passkeys.registrationOptions(user.id)).resolves.toHaveProperty('challengeId');
    });

    it('verifying the number while signed in keeps only this device', async () => {
      const number = phone();
      const intruder = await auth.phoneStart({ phone: number, fullName: 'Intruder' }, { ip: STRANGER_IP });
      const owner = await auth.phoneStart({ phone: number, fullName: 'Owner' }, { ip: OWNER_IP });
      if (intruder.status !== 'SIGNED_IN' || owner.status !== 'SIGNED_IN') throw new Error('expected sessions');
      const user = await prisma.user.findUniqueOrThrow({ where: { phone: number } });

      await auth.requestPhoneCode(user.id, {});
      await auth.verifyPhone(user.id, { code: captureOutbox.lastCode(number) as string }, sidOf(owner.accessToken));

      await expect(tokens.rotate(intruder.refreshToken)).rejects.toMatchObject({ response: { error: 'SESSION_ENDED' } });
      await expect(tokens.rotate(owner.refreshToken)).resolves.toHaveProperty('accessToken');
      expect(await prisma.auditLog.count({ where: { userId: user.id, action: 'auth.first_proof_reset' } })).toBe(1);
    });

    it("an email account cannot park someone else's number: it reaches the account only once proven", async () => {
      const victimNumber = phone();
      const attacker = await auth.register({ email: `att-${randomUUID()}@test.local`, password: `Pw${randomUUID().slice(0, 8)}A1z`, fullName: 'Attacker' }, { ip: STRANGER_IP });
      const attackerId = (jwt.decode(attacker.accessToken) as { sub: string }).sub;
      expect(await auth.requestPhoneCode(attackerId, { phone: victimNumber })).toEqual({ status: 'SENT', phone: victimNumber });
      expect((await prisma.user.findUniqueOrThrow({ where: { id: attackerId } })).phone).toBeNull();

      // صاحب الرقم يدخل برقمه فيصل حسابًا جديدًا له، لا حساب المهاجم
      const victim = await auth.phoneStart({ phone: victimNumber, fullName: 'Victim' }, { ip: OWNER_IP });
      expect(victim.status).toBe('SIGNED_IN');
      const owner = await prisma.user.findUniqueOrThrow({ where: { phone: victimNumber } });
      expect(owner.id).not.toBe(attackerId);

      // ورمز المهاجم (لو وصله بطريقة ما) لا ينقل الرقم إليه
      const code = captureOutbox.lastCode(victimNumber) as string;
      await expect(auth.verifyPhone(attackerId, { code })).rejects.toMatchObject({ response: { error: 'PHONE_TAKEN' } });
    });

    it('a number added and proven by its owner lands on the account together with its verification', async () => {
      const number = phone();
      const pair = await auth.register({ email: `own-${randomUUID()}@test.local`, password: `Pw${randomUUID().slice(0, 8)}A1z`, fullName: 'Owner' }, { ip: OWNER_IP });
      const id = (jwt.decode(pair.accessToken) as { sub: string }).sub;
      await auth.requestPhoneCode(id, { phone: number });
      await auth.verifyPhone(id, { code: captureOutbox.lastCode(number) as string }, sidOf(pair.accessToken));
      const after = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(after.phone).toBe(number);
      expect(after.phoneVerifiedAt).toBeInstanceOf(Date);
    });

    it('the relay page shows the number a pending code goes to', async () => {
      const number = phone();
      const pair = await relayAuth.register({ email: `rel-${randomUUID()}@test.local`, password: `Pw${randomUUID().slice(0, 8)}A1z`, fullName: 'Relay' }, { ip: OWNER_IP });
      const id = (jwt.decode(pair.accessToken) as { sub: string }).sub;
      await relayAuth.requestPhoneCode(id, { phone: number });
      const row = (await relayAuth.listRelayPending()).find((r) => r.user.id === id);
      expect(row).toMatchObject({ purpose: 'PHONE_VERIFY', user: { phone: number }, code: expect.stringMatching(/^\d{6}$/) });
    });

    it('a reset that first proves an email detaches the phone verified while the email was unproven', async () => {
      const email = `hij-${randomUUID()}@test.local`;
      const intruderNumber = phone();
      // الدخيل سجّل ببريد غيره وأضاف رقمه هو ووثّقه
      const pair = await auth.register({ email, password: `Pw${randomUUID().slice(0, 8)}A1z`, fullName: 'Intruder' }, { ip: STRANGER_IP });
      const id = (jwt.decode(pair.accessToken) as { sub: string }).sub;
      await auth.requestPhoneCode(id, { phone: intruderNumber });
      await auth.verifyPhone(id, { code: captureOutbox.lastCode(intruderNumber) as string }, sidOf(pair.accessToken));

      // صاحب البريد يستعيده
      await auth.forgotPassword({ identifier: email });
      await auth.resetPassword({ identifier: email, code: captureOutbox.lastCode(email) as string, newPassword: `Nw${randomUUID().slice(0, 8)}B2y` }, { ip: OWNER_IP });
      const after = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(after).toMatchObject({ phone: null, phoneVerifiedAt: null });
      expect(after.emailVerifiedAt).toBeInstanceOf(Date);
      await expect(tokens.rotate(pair.refreshToken)).rejects.toMatchObject({ response: { error: 'SESSION_ENDED' } });
      // ورقم الدخيل صار يفتح حسابًا جديدًا له هو
      expect((await auth.phoneStart({ phone: intruderNumber, fullName: 'Intruder' }, { ip: STRANGER_IP })).status).toBe('SIGNED_IN');
      expect((await prisma.user.findUniqueOrThrow({ where: { phone: intruderNumber } })).id).not.toBe(id);
    });

    it('a positive wallet balance guards the number too', async () => {
      const number = phone();
      await auth.phoneStart({ phone: number, fullName: 'First' }, { ip: STRANGER_IP });
      await prisma.wallet.updateMany({ where: { user: { phone: number } }, data: { balance: 5 } });
      expect(await auth.phoneStart({ phone: number, fullName: 'Second' }, { ip: OWNER_IP })).toEqual({ status: 'CODE_REQUIRED' });
    });
  });

  describe('owner break-glass (npm run owner:reset-password)', () => {
    it('issues a reset code for the owner only; the printed code resets the password once', async () => {
      const ownerRole = await prisma.role.findUniqueOrThrow({ where: { name: 'super_admin' } });
      const email = `owner-${randomUUID()}@test.local`;
      await prisma.user.create({
        data: { email, fullName: 'Owner', passwordHash: await crypto.hashPassword(password), roles: { create: { roleId: ownerRole.id } } },
      });
      // المتجر بلا خدمة بريد: الرمز يُطبع في الطرفية وحدها
      const offline = new CodesService(
        prisma, crypto, { get: () => undefined } as never, new OwnerRelaySmsSender(), new DisabledEmailSender(), new StaffNotificationsService(prisma),
      );
      const res = await issueOwnerResetCode(prisma, offline, crypto);
      if (res.channel !== 'shell') throw new Error('expected a shell code');
      expect(await auth.listRelayPending({ roles: ['super_admin'] })).toEqual([]);

      const fresh = `Br${randomUUID().slice(0, 8)}K9q`;
      await auth.resetPassword({ identifier: email, code: res.code, newPassword: fresh }, { ip: OWNER_IP });
      await expect(auth.login({ identifier: email, password: fresh }, { ip: OWNER_IP })).resolves.toHaveProperty('accessToken');
      await expect(auth.resetPassword({ identifier: email, code: res.code, newPassword: fresh }, { ip: OWNER_IP }))
        .rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
      expect(await prisma.auditLog.count({ where: { action: 'auth.owner_break_glass' } })).toBe(1);
    });
  });

  describe('support-assisted recovery', () => {
    it('request → staff verify → code to the new number → new password; staff never hold the code', async () => {
      const { user, number } = await verifiedOwnerAccount();
      const staff = await prisma.user.create({ data: { email: `staff-${randomUUID()}@test.local`, fullName: 'Support' } });
      const newNumber = phone();

      await recovery.request({ contact: number, fullName: 'Owner', proof: 'My last order was 500 MRU of PUBG UC', newContact: newNumber }, { ip: '7.7.7.7' });
      const [req] = await recovery.list();
      expect(req).toMatchObject({ userId: user.id, newContact: newNumber, status: 'PENDING' });
      expect(await prisma.staffNotification.count({ where: { type: 'recovery.new', entityId: req.id } })).toBe(1);

      const verified = await recovery.verify(req.id, staff.id, 'matched the order', { ip: '1.1.1.1' });
      expect(JSON.stringify(verified)).not.toMatch(/\d{6}/);
      const code = captureOutbox.lastCode(newNumber) as string;
      expect(code).toMatch(/^\d{6}$/);

      // nothing staff can read holds the code
      const staffAudit = await prisma.auditLog.findMany({ where: { userId: staff.id } });
      expect(JSON.stringify(staffAudit)).not.toContain(code);
      const token = await prisma.verificationToken.findFirstOrThrow({ where: { userId: user.id, purpose: 'ACCOUNT_RECOVERY' } });
      expect(token.codeEnc).toBeNull();
      expect(await auth.listRelayPending()).toEqual([]);

      const fresh = `Rc${randomUUID().slice(0, 8)}C3x`;
      await recovery.complete({ contact: newNumber, code, newPassword: fresh }, { ip: '7.7.7.7' });

      const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(after.phone).toBe(newNumber);
      expect(after.phoneVerifiedAt).toBeInstanceOf(Date);
      await expect(auth.login({ identifier: newNumber, password: fresh }, { ip: '7.7.7.7' })).resolves.toHaveProperty('accessToken');
      expect((await prisma.accountRecoveryRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('COMPLETED');
      expect((await prisma.staffNotification.findFirstOrThrow({ where: { entityId: req.id } })).resolvedAt).toBeInstanceOf(Date);

      // the code is spent
      await expect(recovery.complete({ contact: newNumber, code, newPassword: fresh }, { ip: '7.7.7.8' })).rejects.toMatchObject({
        response: { error: 'INVALID_CODE' },
      });
    });

    it('drops the passkeys of the recovered account', async () => {
      const { user, number } = await verifiedOwnerAccount();
      await prisma.passkey.create({ data: { userId: user.id, credentialId: `cred-${randomUUID()}`, publicKey: Buffer.from([1]) } });
      const staff = await prisma.user.create({ data: { email: `staff-${randomUUID()}@test.local`, fullName: 'Support' } });
      await recovery.request({ contact: number, fullName: 'Owner', proof: 'My last order was 500 MRU of PUBG UC' }, { ip: '7.7.7.7' });
      const req = await prisma.accountRecoveryRequest.findFirstOrThrow({ where: { userId: user.id } });
      await recovery.verify(req.id, staff.id, undefined, { ip: '1.1.1.1' }, { roles: ['support'] });
      await recovery.complete({ contact: number, code: captureOutbox.lastCode(number) as string, newPassword: `Rc${randomUUID().slice(0, 8)}C3x` }, { ip: '7.7.7.7' });
      expect(await prisma.passkey.count({ where: { userId: user.id } })).toBe(0);
    });

    it("staff cannot recover the owner's or a staff account; never onto a new contact", async () => {
      const ownerRole = await prisma.role.findUniqueOrThrow({ where: { name: 'super_admin' } });
      const number = phone();
      const owner = await prisma.user.create({
        data: { phone: number, fullName: 'Owner', phoneVerifiedAt: new Date(), roles: { create: { roleId: ownerRole.id } } },
      });
      const staff = await prisma.user.create({ data: { email: `staff-${randomUUID()}@test.local`, fullName: 'Support' } });

      await recovery.request({ contact: number, fullName: 'Owner', proof: 'I am the owner, trust me please', newContact: phone() }, { ip: '6.6.6.6' });
      const req = await prisma.accountRecoveryRequest.findFirstOrThrow({ where: { userId: owner.id } });
      await expect(recovery.verify(req.id, staff.id, undefined, { ip: '1.1.1.1' }, { roles: ['support'] })).rejects.toMatchObject({
        response: { error: 'RECOVERY_STAFF_ACCOUNT' },
      });
      await expect(recovery.verify(req.id, owner.id, undefined, { ip: '1.1.1.1' }, { roles: ['super_admin'] })).rejects.toMatchObject({
        response: { error: 'RECOVERY_STAFF_NEW_CONTACT' },
      });
      expect((await prisma.accountRecoveryRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('PENDING');
      expect(await prisma.verificationToken.count({ where: { userId: owner.id, purpose: 'ACCOUNT_RECOVERY' } })).toBe(0);
    });
  });
});
