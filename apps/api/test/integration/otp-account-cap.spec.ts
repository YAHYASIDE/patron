import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { AuthService } from '../../src/modules/auth/auth.service';
import { TokenService } from '../../src/modules/auth/token.service';
import { CodesService } from '../../src/modules/auth/codes.service';
import { LoginGuardService } from '../../src/modules/auth/login-guard.service';
import { StaffNotificationsService } from '../../src/modules/staff-notifications/staff-notifications.service';
import { CaptureSmsSender, OwnerRelaySmsSender } from '../../src/modules/auth/senders/sms-sender';
import { CaptureEmailSender } from '../../src/modules/auth/senders/email-sender';
import { captureOutbox } from '../../src/modules/auth/senders/capture-outbox';
import configuration from '../../src/config/configuration';

/**
 * الثغرة P0 (الأمر 003): في وضع «المالك يرسل الرمز» كان المهاجم يكرر «اطلب رمزًا ← 5 تخمينات»
 * من عناوين IP مختلفة بلا نهاية حتى يصيب رمز حساب الضحية (حتى حساب المالك).
 * هنا على Postgres حقيقي: سقف لكل حساب لا يعتمد على IP يوقف إصدار الرموز، والدخول بكلمة
 * المرور يبقى يعمل، ورد «نسيت كلمة المرور» لا يتغير.
 */
describe('OTP per-account cap (integration)', () => {
  let prisma: PrismaService;
  let crypto: CryptoService;
  let auth: AuthService;
  let codes: CodesService;
  let staff: StaffNotificationsService;
  let config: ConfigService;
  const password = `Pw${randomUUID().slice(0, 8)}A1z`;
  const phone = () => `+2224${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
  // عنوان IP جديد لكل طلب: المهاجم يملك عددًا كبيرًا منها
  let ipSeq = 0;
  const freshIp = () => {
    ipSeq += 1;
    return `10.${(ipSeq >> 16) & 255}.${(ipSeq >> 8) & 255}.${ipSeq & 255}`;
  };

  beforeAll(async () => {
    const values: Record<string, unknown> = {
      'crypto.encryptionKey': process.env.ENCRYPTION_KEY,
      'jwt.accessSecret': process.env.JWT_ACCESS_SECRET,
      'jwt.accessTtl': '15m',
      'jwt.refreshTtl': '30d',
      'currency.base': 'USD',
    };
    // إعدادات الأمان الفعلية من configuration.ts (القيم الافتراضية للإنتاج)
    const real = new ConfigService(configuration());
    config = {
      get: (k: string) => (k in values ? values[k] : real.get(k)),
      getOrThrow: (k: string) => values[k],
    } as unknown as ConfigService;

    prisma = new PrismaService();
    await prisma.$connect();
    crypto = new CryptoService(config);
    const tokens = new TokenService(new JwtService({}), config, prisma, crypto, { tokenReuseDetected: { inc: () => undefined } } as never);
    staff = new StaffNotificationsService(prisma);
    // الإعداد الافتراضي في الإنتاج: المالك يرسل الرموز بنفسه
    codes = new CodesService(prisma, crypto, config, new OwnerRelaySmsSender(), new CaptureEmailSender(), staff);
    auth = new AuthService(prisma, crypto, tokens, config, codes, new LoginGuardService(prisma, config));
  });

  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    captureOutbox.clear();
    for (const name of ['super_admin', 'support']) {
      await prisma.role.upsert({ where: { name }, update: {}, create: { name, isSystem: true } });
    }
    await prisma.currency.upsert({
      where: { code: 'USD' }, update: {},
      create: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true },
    });
  });

  /** حساب محميّ (رقم موثّق وكلمة مرور): زبون افتراضيًا، أو بدور موظف/مالك. */
  async function account(role?: string) {
    const number = phone();
    const r = role ? await prisma.role.findUniqueOrThrow({ where: { name: role } }) : null;
    const user = await prisma.user.create({
      data: {
        phone: number, fullName: role ?? 'Customer', phoneVerifiedAt: new Date(), passwordHash: await crypto.hashPassword(password),
        ...(r && { roles: { create: { roleId: r.id } } }),
      },
    });
    return { user, number };
  }

  /** حساب بلغ سقف التخمينات مباشرة (سجلات تخمين خاطئة على الحساب). */
  async function capped(userId: string, wrong = 20) {
    await prisma.loginAttempt.createMany({
      data: Array.from({ length: wrong }, () => ({ identifier: `otp:access:${userId}`, ipAddress: 'account', success: false })),
    });
  }

  /** يُرجع الزمن: كل ما سُجّل لهذا الحساب يصير أقدم بـ`minutes` (أطول من أي مهلة بين رموز). */
  async function age(userId: string, minutes: number) {
    await prisma.$executeRaw`UPDATE verification_tokens SET "createdAt" = "createdAt" - make_interval(secs => ${minutes * 60}) WHERE "userId" = ${userId}::uuid`;
    await prisma.$executeRaw`UPDATE login_attempts SET "createdAt" = "createdAt" - make_interval(secs => ${minutes * 60})`;
  }

  const issuedFor = (userId: string) => prisma.verificationToken.count({ where: { userId } });

  /**
   * خمس تخمينات خاطئة على الرمز الحي (كلٌّ من عنوان IP جديد)، ثم طلب سادس يحرقه.
   * يعيد عدد التخمينات التي قورنت فعلًا بالرمز.
   */
  async function guessAndBurn(guess: (ip: string) => Promise<unknown>) {
    let compared = 0;
    for (let g = 0; g < 5; g++) {
      const err: any = await guess(freshIp()).catch((e) => e);
      expect(err.response?.error).toBe('INVALID_CODE');
      compared += 1;
    }
    const burnt: any = await guess(freshIp()).catch((e) => e);
    expect(burnt.response?.error).toBe('CODE_ATTEMPTS_EXCEEDED');
    return compared;
  }

  /** تخمين مضمون الخطأ: يُقرأ الرمز الحي (المحفوظ مشفّرًا لصفحة المالك) ويُختار غيره. */
  async function wrongCode(number: string) {
    const live = await prisma.verificationToken.findFirst({
      where: { user: { phone: number }, consumedAt: null, codeEnc: { not: null } },
      orderBy: { createdAt: 'desc' },
    });
    return live?.codeEnc && crypto.decrypt(live.codeEnc) === '000000' ? '111111' : '000000';
  }

  const phoneGuess = (number: string) => async (ip: string) =>
    auth.phoneLogin({ phone: number, code: await wrongCode(number) }, { ip });
  const resetGuess = (number: string) => async (ip: string) =>
    auth.resetPassword({ identifier: number, code: await wrongCode(number), newPassword: `Xx${randomUUID()}1` }, { ip });

  it('repeating "ask for a code → 5 wrong guesses" from new IPs stops at the account cap; password login still works', async () => {
    const { user, number } = await account();
    const maxWrong = config.get<number>('security.codeBudget.maxWrongGuesses') as number;
    const maxCodes = config.get<number>('security.codeBudget.maxCodes') as number;
    expect(maxWrong).toBeGreaterThan(0);

    let rounds = 0;
    let compared = 0;
    // كان قبل الإصلاح يستمر بلا نهاية؛ نحاول ضعف ما يلزم
    for (let i = 0; i < 2 * Math.ceil(maxWrong / 5) + 2; i++) {
      const before = await issuedFor(user.id);
      await expect(auth.phoneStart({ phone: number }, { ip: freshIp() })).resolves.toEqual({ status: 'CODE_REQUIRED' });
      if ((await issuedFor(user.id)) === before) break;
      rounds += 1;
      compared += await guessAndBurn(phoneGuess(number));
      await age(user.id, 61);
    }

    const issued = await issuedFor(user.id);
    expect(issued).toBe(rounds);
    expect(issued).toBeLessThanOrEqual(maxCodes);
    // سقف التخمينات: لا يتجاوز عددها على هذا الحساب السقف + محاولات رمز واحد
    expect(compared).toBeLessThanOrEqual(maxWrong + 5);
    // بالقيم الافتراضية: 4 جولات (20 تخمينًا خاطئًا) ثم لا رمز جديد
    expect(rounds).toBe(Math.ceil(maxWrong / 5));

    // لا رمز حيّ بعد السقف: كل تخمين لاحق يُرفض دون مقارنة
    await expect(auth.phoneLogin({ phone: number, code: '000000' }, { ip: freshIp() })).rejects.toMatchObject({
      response: { error: 'INVALID_CODE' },
    });

    // «نسيت كلمة المرور» على الحساب نفسه (مجموعة الدخول/الاستعادة) لا يصدر رمزًا أيضًا، والرد نفسه
    const capped = await auth.forgotPassword({ identifier: number });
    const missing = await auth.forgotPassword({ identifier: phone() });
    expect(capped).toEqual(missing);
    expect(await issuedFor(user.id)).toBe(issued);

    // تنبيه واحد للمالك، بلا الرقم كاملًا ولا أي رمز
    const notices = await prisma.staffNotification.findMany({ where: { type: 'auth.code_limit', entityType: 'User' } });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ entityType: 'User', entityId: user.id });
    const text = JSON.stringify(notices[0]);
    expect(text).not.toContain(number);
    expect(text).not.toContain(number.slice(4, 10));

    // الدخول بكلمة المرور لا يتأثر بالسقف
    const pair = await auth.login({ identifier: number, password }, { ip: freshIp(), userAgent: 'customer-phone' });
    expect(pair.accessToken).toBeDefined();
  });

  it('the cap covers forgot-password + reset-password the same way, with an identical answer', async () => {
    const { user, number } = await account();
    const maxWrong = config.get<number>('security.codeBudget.maxWrongGuesses') as number;

    let issued = 0;
    let compared = 0;
    for (let i = 0; i < 2 * Math.ceil(maxWrong / 5) + 2; i++) {
      const answer = await auth.forgotPassword({ identifier: number });
      expect(answer).toEqual(await auth.forgotPassword({ identifier: phone() }));
      const now = await issuedFor(user.id);
      if (now === issued) break;
      issued = now;
      compared += await guessAndBurn(resetGuess(number));
      await age(user.id, 61);
    }
    expect(issued).toBe(Math.ceil(maxWrong / 5));
    expect(compared).toBeLessThanOrEqual(maxWrong + 5);
  });

  it('an escalating wait between codes applies in relay mode too, without changing the sign-in answer', async () => {
    const { user, number } = await account();
    const start = () => auth.phoneStart({ phone: number }, { ip: freshIp() });
    await expect(start()).resolves.toEqual({ status: 'CODE_REQUIRED' });
    await guessAndBurn(phoneGuess(number));
    // الرمز احترق بالتخمينات: طلب فوري لا يصدر رمزًا جديدًا، والرد كما هو
    await expect(start()).resolves.toEqual({ status: 'CODE_REQUIRED' });
    expect(await issuedFor(user.id)).toBe(1);
    // بعد المهلة الأولى (دقيقة) يصدر الرمز الثاني
    await age(user.id, 2);
    await start();
    expect(await issuedFor(user.id)).toBe(2);
    await guessAndBurn(phoneGuess(number));
    // المهلة الثانية أطول (دقيقتان): دقيقة ونصف لا تكفي
    await age(user.id, 1.5);
    await start();
    expect(await issuedFor(user.id)).toBe(2);
    await age(user.id, 1);
    await start();
    expect(await issuedFor(user.id)).toBe(3);
  });

  it('a staff account never signs in by code alone: no PHONE_LOGIN code, the same answer, and a generic refusal', async () => {
    const { user, number } = await account('support');
    const customer = await account();
    const forStaff = await auth.phoneStart({ phone: number }, { ip: freshIp() });
    const forCustomer = await auth.phoneStart({ phone: customer.number }, { ip: freshIp() });
    expect(forStaff).toEqual(forCustomer);
    expect(await issuedFor(user.id)).toBe(0);
    expect(await issuedFor(customer.user.id)).toBe(1);

    // حتى لو بقي رمز دخول حيّ من قبل (أُصدر قبل هذا الإصدار) لا يفتح الحساب
    await prisma.verificationToken.create({
      data: { userId: user.id, purpose: 'PHONE_LOGIN', codeHash: codes.digest(user.id, 'PHONE_LOGIN', '424242'), expiresAt: new Date(Date.now() + 600_000) },
    });
    await expect(auth.phoneLogin({ phone: number, code: '424242' }, { ip: freshIp() })).rejects.toMatchObject({
      response: { error: 'INVALID_CODE' },
    });
    expect(await prisma.verificationToken.count({ where: { userId: user.id, consumedAt: null } })).toBe(1);
  });

  it("the owner's reset codes have a stricter budget; the owner's password still works", async () => {
    const { user, number } = await account('super_admin');
    const staffWrong = config.get<number>('security.codeBudget.staffMaxWrongGuesses') as number;
    expect(staffWrong).toBe(5);

    let issued = 0;
    for (let i = 0; i < 4; i++) {
      expect(await auth.forgotPassword({ identifier: number })).toEqual(await auth.forgotPassword({ identifier: phone() }));
      const now = await issuedFor(user.id);
      if (now === issued) break;
      issued = now;
      await guessAndBurn(resetGuess(number));
      await age(user.id, 61);
    }
    // جولة واحدة (5 تخمينات) ثم لا رمز جديد
    expect(issued).toBe(1);
    const notice = await prisma.staffNotification.findFirstOrThrow({ where: { type: 'auth.code_limit', entityId: user.id } });
    expect(notice.priority).toBe('URGENT');
    await expect(auth.login({ identifier: number, password }, { ip: freshIp() })).resolves.toHaveProperty('accessToken');
  });

  it('staff can reopen a blocked customer: the count starts again after a marker, audited, nothing deleted', async () => {
    const { user, number } = await account();
    const { user: boss } = await account('super_admin');
    await capped(user.id);
    await auth.forgotPassword({ identifier: number });
    expect(await issuedFor(user.id)).toBe(0);
    expect(await prisma.staffNotification.count({ where: { type: 'auth.code_limit', entityId: user.id, resolvedAt: null } })).toBe(1);

    await expect(codes.reopenBudget(user.id, { id: boss.id, roles: ['super_admin'] })).resolves.toEqual({ reopened: ['access', 'verify'] });
    await auth.forgotPassword({ identifier: number });
    expect(await issuedFor(user.id)).toBe(1);
    // لا حذف: التخمينات القديمة باقية، وعلامة إعادة الفتح فوقها
    expect(await prisma.loginAttempt.count({ where: { identifier: `otp:access:${user.id}`, success: false } })).toBe(20);
    expect(await prisma.auditLog.count({ where: { action: 'auth.code_budget_reset', entityId: user.id, userId: boss.id } })).toBe(1);
    expect(await prisma.staffNotification.count({ where: { type: 'auth.code_limit', entityId: user.id, resolvedAt: null } })).toBe(0);

    // سقف جديد في اليوم نفسه بعد إعادة الفتح: تنبيه جديد (بعد أن احترق الرمز الحي بالتخمينات)
    await prisma.verificationToken.updateMany({ where: { userId: user.id }, data: { consumedAt: new Date() } });
    await age(user.id, 1);
    await capped(user.id);
    await age(user.id, 61);
    await auth.forgotPassword({ identifier: number });
    expect(await prisma.staffNotification.count({ where: { type: 'auth.code_limit', entityId: user.id, resolvedAt: null } })).toBe(1);
  });

  it("only the owner can reopen a staff account's codes", async () => {
    const { user } = await account('support');
    const { user: helper } = await account('support');
    await expect(codes.reopenBudget(user.id, { id: helper.id, roles: ['support'] })).rejects.toMatchObject({
      response: { error: 'CODE_BUDGET_STAFF_ACCOUNT' },
    });
  });

  it('past a few accounts a day the per-account notices turn into one urgent summary', async () => {
    const perDay = config.get<number>('security.codeBudget.alertAccountsPerDay') as number;
    for (let i = 0; i < perDay + 2; i++) {
      const { user, number } = await account();
      await capped(user.id);
      await auth.forgotPassword({ identifier: number });
    }
    expect(await prisma.staffNotification.count({ where: { type: 'auth.code_limit', entityType: 'User' } })).toBe(perDay);
    const summary = await prisma.staffNotification.findMany({ where: { type: 'auth.code_limit', entityType: null } });
    expect(summary).toHaveLength(1);
    expect(summary[0].priority).toBe('URGENT');
  });

  it('a platform-wide wave of wrong guesses raises one urgent notice an hour', async () => {
    const limit = config.get<number>('security.codeBudget.globalWrongPerHour') as number;
    await prisma.loginAttempt.createMany({
      data: Array.from({ length: limit - 1 }, (_, i) => ({ identifier: `otp:access:${randomUUID()}-${i}`, ipAddress: 'account', success: false })),
    });
    const { number } = await account();
    await auth.phoneStart({ phone: number }, { ip: freshIp() });
    await expect(phoneGuess(number)(freshIp())).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
    await expect(phoneGuess(number)(freshIp())).rejects.toMatchObject({ response: { error: 'INVALID_CODE' } });
    const spikes = await prisma.staffNotification.findMany({ where: { type: 'auth.code_spike' } });
    expect(spikes).toHaveLength(1);
    expect(spikes[0].priority).toBe('URGENT');
  });

  it('parallel requests for one account issue a single code', async () => {
    const number = phone();
    const user = await prisma.user.create({ data: { phone: number, fullName: 'Racer', phoneVerifiedAt: new Date() } });
    const direct = new CodesService(prisma, crypto, config, new CaptureSmsSender(), new CaptureEmailSender(), staff);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => direct.issue(user, 'PASSWORD_RESET', { kind: 'phone', to: number }, { onCooldown: 'skip' })),
    );
    expect(results.filter((r) => r === 'SENT')).toHaveLength(1);
    // من لم يحصل على القفل فورًا يُرد كالمهلة، دون انتظار يمسك اتصالات المجمع
    expect(results.filter((r) => r !== 'SENT').every((r) => r === 'COOLDOWN')).toBe(true);
    expect(await issuedFor(user.id)).toBe(1);
  });

  it('new codes are stored as a keyed HMAC, never as a plain SHA-256 of the code', async () => {
    const number = phone();
    const user = await prisma.user.create({ data: { phone: number, fullName: 'Hmac', phoneVerifiedAt: new Date() } });
    const direct = new CodesService(prisma, crypto, config, new CaptureSmsSender(), new CaptureEmailSender(), staff);
    await direct.issue(user, 'PHONE_LOGIN', { kind: 'phone', to: number });
    const code = captureOutbox.lastCode(number) as string;
    const row = await prisma.verificationToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.codeHash).not.toBe(crypto.sha256(code));
    expect(row.codeHash.startsWith('h1:')).toBe(true);
    // بصمة غرض لا تصلح لغرض آخر ولا لحساب آخر
    expect(direct.digest(user.id, 'PASSWORD_RESET', code)).not.toBe(row.codeHash);
    expect(direct.digest(randomUUID(), 'PHONE_LOGIN', code)).not.toBe(row.codeHash);
    expect(direct.digest(user.id, 'PHONE_LOGIN', code)).toBe(row.codeHash);
    await direct.consume(user.id, 'PHONE_LOGIN', code, { kind: 'phone', to: number });
  });
});
