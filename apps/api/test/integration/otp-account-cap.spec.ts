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
    await prisma.role.upsert({ where: { name: 'super_admin' }, update: {}, create: { name: 'super_admin', isSystem: true } });
    await prisma.currency.upsert({
      where: { code: 'USD' }, update: {},
      create: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true },
    });
  });

  async function owner() {
    const number = phone();
    const role = await prisma.role.findUniqueOrThrow({ where: { name: 'super_admin' } });
    const user = await prisma.user.create({
      data: {
        phone: number, fullName: 'Owner', phoneVerifiedAt: new Date(), passwordHash: await crypto.hashPassword(password),
        roles: { create: { roleId: role.id } },
      },
    });
    return { user, number };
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
    const { user, number } = await owner();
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
    const notices = await prisma.staffNotification.findMany({ where: { type: 'auth.code_limit' } });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ entityType: 'User', entityId: user.id });
    const text = JSON.stringify(notices[0]);
    expect(text).not.toContain(number);
    expect(text).not.toContain(number.slice(4, 10));

    // الدخول بكلمة المرور لا يتأثر بالسقف
    const pair = await auth.login({ identifier: number, password }, { ip: freshIp(), userAgent: 'owner-phone' });
    expect(pair.accessToken).toBeDefined();
  });

  it('the cap covers forgot-password + reset-password the same way, with an identical answer', async () => {
    const { user, number } = await owner();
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
    const { user, number } = await owner();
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

  it('parallel requests for one account issue a single code', async () => {
    const number = phone();
    const user = await prisma.user.create({ data: { phone: number, fullName: 'Racer', phoneVerifiedAt: new Date() } });
    const direct = new CodesService(prisma, crypto, config, new CaptureSmsSender(), new CaptureEmailSender(), staff);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => direct.issue(user, 'PASSWORD_RESET', { kind: 'phone', to: number }, { onCooldown: 'skip' })),
    );
    expect(results.filter((r) => r === 'SENT')).toHaveLength(1);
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
    await direct.consume(user.id, 'PHONE_LOGIN', code, { kind: 'phone', to: number });
  });
});
