import {
  BadGatewayException, BadRequestException, ConflictException, HttpException, HttpStatus, Inject, Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, VerificationPurpose } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { SMS_SENDER, SmsSender } from './senders/sms-sender';
import { EMAIL_SENDER, EmailSender } from './senders/email-sender';
import { codeEmail } from './senders/messages';
import {
  ACCOUNT_SCOPE, BudgetVerdict, GROUP_LABEL, budgetIdentifier, budgetSettings, groupOf, judgeBudget, maskForAlert, purposesOf,
} from './code-budget';
import { isStaffAccount, roleNamesOf } from './account-roles';

/** Where a code goes: an E.164 number or an email address. */
export interface Destination {
  kind: 'phone' | 'email';
  to: string;
}

/** LIMITED: بلغ الحساب سقف الرموز فلم يصدر شيء (في وضع `skip` فقط؛ وإلا 429). */
export type IssueResult = 'SENT' | 'REUSED' | 'COOLDOWN' | 'LIMITED';

/** Rows whose code only the provider knows (Twilio Verify) carry this instead of a digest. */
const PROVIDER_PREFIX = 'provider:';
/**
 * الرموز الجديدة: HMAC بمفتاح خادمي مشتق. ما لا يبدأ بهذه البادئة ولا بـ`provider:`
 * رمز قديم خُزّن بـ SHA-256 مجرد، يُقبل حتى تنتهي صلاحيته (30 دقيقة على الأكثر).
 */
const HMAC_PREFIX = 'h1:';

export const invalidCode = () =>
  new BadRequestException({ error: 'INVALID_CODE', message: 'Invalid or expired code' });

const resendCooldown = (retryAfter: number) => new HttpException(
  { error: 'RESEND_COOLDOWN', message: `Wait ${retryAfter}s before asking for another code`, retryAfter },
  HttpStatus.TOO_MANY_REQUESTS,
);

const codeLimit = (retryAfter: number) => new HttpException(
  {
    error: 'CODE_LIMIT_REACHED',
    message: 'Too many codes for this account for now. Sign in with your password or passkey, or try again later.',
    retryAfter,
  },
  HttpStatus.TOO_MANY_REQUESTS,
);

type IssueOutcome = { done: 'REUSED' } | { refused: Extract<BudgetVerdict, { ok: false }> } | { row: { id: string } };

export const emailNotConfigured = () =>
  new BadRequestException({ error: 'EMAIL_NOT_CONFIGURED', message: 'Email codes are not available yet' });

/**
 * One-time codes for every purpose (sign-in, verification, reset, recovery):
 * random 6 digits, stored as a keyed HMAC digest, short-lived, attempt-limited and
 * single use. Delivery goes through the configured providers; the code itself
 * never reaches a log, a response or the audit trail.
 * كل حساب له سقف رموز وتخمينات لا يعتمد على IP، ومهلة متصاعدة بين الرموز (code-budget.ts).
 */
@Injectable()
export class CodesService {
  constructor(
    private prisma: PrismaService,
    private crypto: CryptoService,
    private config: ConfigService,
    @Inject(SMS_SENDER) private sms: SmsSender,
    @Inject(EMAIL_SENDER) private email: EmailSender,
    private staff: StaffNotificationsService,
  ) {}

  get emailEnabled() {
    return this.email.enabled;
  }

  get smsProvider() {
    return this.sms.name;
  }

  /** True when a code can reach this destination without a staff member reading it. */
  canDeliverPrivately(dest: Destination) {
    return dest.kind === 'email' ? this.email.enabled : !this.sms.relayedByStaff;
  }

  /**
   * Make and send a code.
   * - `private`: staff must never see it (account recovery), so the owner-relay
   *   channel is refused.
   * - `onCooldown`: asking again within the cooldown, the escalating wait or past
   *   the account's cap either answers 429 (`throw`, the default: RESEND_COOLDOWN
   *   or CODE_LIMIT_REACHED, with retryAfter) or quietly sends nothing (`skip`,
   *   for answers that must look the same either way).
   * - `staffIssued`: أصدره موظف بعد مراجعة (الاستعادة) أو المالك من طرفية الخادم: كل رمز
   *   يحتاج فعلًا بشريًا، فلا يخضع لسقف الحساب (التخمينات عليه تُعدّ كالعادة).
   * The relay channel keeps today's behaviour: asking again reuses the live code
   * the owner may already have sent.
   */
  async issue(
    user: { id: string; locale?: string | null },
    purpose: VerificationPurpose,
    dest: Destination,
    opts: { private?: boolean; onCooldown?: 'throw' | 'skip'; staffIssued?: boolean } = {},
  ): Promise<IssueResult> {
    if (dest.kind === 'email' && !this.email.enabled) throw emailNotConfigured();
    const relay = dest.kind === 'phone' && this.sms.relayedByStaff;
    if (relay && opts.private) {
      throw new ConflictException({
        error: 'PRIVATE_CHANNEL_UNAVAILABLE',
        message: 'No automatic channel can deliver this code without staff seeing it',
      });
    }

    const providerMakesCode = dest.kind === 'phone' && this.sms.providerChecksCode;
    const code = providerMakesCode ? null : this.crypto.randomNumericCode(6);
    const ttl = relay
      ? (this.config.get<number>('security.relayedOtpTtlSeconds') ?? 1800)
      : dest.kind === 'email'
        ? (this.config.get<number>('security.emailOtpTtlSeconds') ?? 900)
        : (this.config.get<number>('security.smsOtpTtlSeconds') ?? 600);

    const now = Date.now();
    const outcome = await this.prisma.$transaction(async (tx): Promise<IssueOutcome> => {
      // طلبات الحساب الواحد تمر واحدًا تلو الآخر: لا يتجاوز سباقُ طلبات متوازية المهلة أو السقف
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`otp-issue:${user.id}`}, 0))`;

      if (relay) {
        const live = await tx.verificationToken.findFirst({
          // رمز حيّ للوجهة نفسها فقط: رقم آخر يحتاج رمزًا جديدًا (القديم يُحرق أدناه)
          where: { userId: user.id, purpose, consumedAt: null, codeEnc: { not: null }, destination: dest.to, expiresAt: { gt: new Date(now) } },
          orderBy: { createdAt: 'desc' },
        });
        if (live) return { done: 'REUSED' };
      } else {
        const cooldown = this.config.get<number>('security.resendCooldownSeconds') ?? 60;
        const recent = await tx.verificationToken.findFirst({
          where: { userId: user.id, purpose, createdAt: { gt: new Date(now - cooldown * 1000) } },
          orderBy: { createdAt: 'desc' },
        });
        if (recent) {
          const retryAfter = Math.max(1, Math.ceil((recent.createdAt.getTime() + cooldown * 1000 - now) / 1000));
          return { refused: { ok: false, reason: 'gap', retryAfter } };
        }
      }

      if (!opts.staffIssued) {
        const verdict = await this.budgetVerdict(tx, user.id, purpose, now);
        if (!verdict.ok) return { refused: verdict };
      }

      // only one live code per purpose
      await tx.verificationToken.updateMany({
        where: { userId: user.id, purpose, consumedAt: null },
        data: { consumedAt: new Date(now) },
      });
      const row = await tx.verificationToken.create({
        data: {
          userId: user.id,
          purpose,
          codeHash: code ? this.digest(user.id, purpose, code) : `${PROVIDER_PREFIX}${this.crypto.randomToken(16)}`,
          codeEnc: relay && code ? this.crypto.encrypt(code) : undefined,
          // الوجهة تُحفظ مع الرمز: رقم لم يُثبت بعد لا يُكتب في الحساب إلا بعد التوثيق
          destination: dest.to,
          expiresAt: new Date(now + ttl * 1000),
        },
      });
      return { row };
    });

    if ('done' in outcome) return outcome.done;
    if ('refused' in outcome) {
      const { reason, retryAfter } = outcome.refused;
      if (reason === 'cap') await this.alertCapped(user.id, purpose);
      if (opts.onCooldown === 'skip') return reason === 'cap' ? 'LIMITED' : 'COOLDOWN';
      throw reason === 'cap' ? codeLimit(retryAfter) : resendCooldown(retryAfter);
    }
    const { row } = outcome;

    try {
      if (dest.kind === 'email') {
        await this.email.send({ to: dest.to, ...codeEmail(purpose, code as string, Math.round(ttl / 60), user.locale) });
      } else {
        await this.sms.send(dest.to, code, purpose);
      }
    } catch {
      // a code nobody received must not stay usable
      await this.prisma.verificationToken.update({ where: { id: row.id }, data: { consumedAt: new Date() } });
      throw new BadGatewayException({
        error: dest.kind === 'email' ? 'EMAIL_SEND_FAILED' : 'SMS_SEND_FAILED',
        message: 'We could not send the code. Try again in a moment.',
      });
    }
    return 'SENT';
  }

  /**
   * Check and burn a code. Every guess counts before it is compared, so
   * parallel guesses cannot exceed the limit, and only one caller can consume it.
   * كل تخمين قورن بالرمز يُسجّل على الحساب (خطأ أو صواب) لسقف الحساب ومهلته.
   */
  async consume(userId: string, purpose: VerificationPurpose, code: string, dest?: Destination) {
    const token = await this.prisma.verificationToken.findFirst({
      where: { userId, purpose, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!token || token.expiresAt < new Date()) throw invalidCode();

    const max = this.config.get<number>('security.maxCodeAttempts') ?? 5;
    const bumped = await this.prisma.verificationToken.update({
      where: { id: token.id },
      data: { attempts: { increment: 1 } },
    });
    if ((bumped?.attempts ?? token.attempts + 1) > max) {
      await this.prisma.verificationToken.updateMany({ where: { id: token.id, consumedAt: null }, data: { consumedAt: new Date() } });
      throw new BadRequestException({ error: 'CODE_ATTEMPTS_EXCEEDED', message: 'Too many attempts — request a new code' });
    }

    let ok: boolean;
    if (token.codeHash.startsWith(PROVIDER_PREFIX)) {
      if (dest?.kind !== 'phone') throw invalidCode();
      try {
        ok = await this.sms.check(dest.to, code);
      } catch {
        throw new BadGatewayException({ error: 'SMS_CHECK_FAILED', message: 'We could not check the code. Try again in a moment.' });
      }
    } else if (token.codeHash.startsWith(HMAC_PREFIX)) {
      ok = this.crypto.timingSafeEquals(token.codeHash, this.digest(userId, purpose, code));
    } else {
      // رمز حيّ قديم خُزّن بـ SHA-256 قبل هذا الإصدار: يُقبل حتى تنتهي صلاحيته
      ok = this.crypto.timingSafeEquals(token.codeHash, this.crypto.sha256(code));
    }
    if (!ok) {
      await this.recordGuess(userId, purpose, false);
      throw invalidCode();
    }

    const { count } = await this.prisma.verificationToken.updateMany({
      where: { id: token.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (count !== 1) throw invalidCode();
    await this.recordGuess(userId, purpose, true);
  }

  /** بصمة الرمز المخزنة: HMAC مربوط بالحساب والغرض، فبصمة رمز لا تصلح لحساب أو غرض آخر. */
  digest(userId: string, purpose: VerificationPurpose, code: string) {
    return `${HMAC_PREFIX}${this.crypto.hmac(`${userId}:${purpose}:${code}`, 'otp-code')}`;
  }

  /** حكم سقف الحساب ومهلته داخل معاملة الإصدار (بعد قفل الحساب). */
  private async budgetVerdict(tx: Prisma.TransactionClient, userId: string, purpose: VerificationPurpose, now: number) {
    const b = budgetSettings(this.config);
    const group = groupOf(purpose);
    const since = new Date(now - b.windowMs);
    const identifier = budgetIdentifier(group, userId);
    const codes = await tx.verificationToken.findMany({
      where: { userId, purpose: { in: purposesOf(group) }, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: b.maxCodes,
      select: { createdAt: true, purpose: true },
    });
    const wrong = await tx.loginAttempt.findMany({
      where: { identifier, success: false, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: b.maxWrong,
      select: { createdAt: true },
    });
    const lastOk = await tx.loginAttempt.findFirst({
      where: { identifier, success: true, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    return judgeBudget(b, now, purpose, codes, wrong.map((w) => w.createdAt), lastOk?.createdAt);
  }

  /** يسجّل تخمينًا قورن بالرمز؛ إن بلغت الأخطاء السقف يُنبَّه المالك مرة واحدة. */
  private async recordGuess(userId: string, purpose: VerificationPurpose, success: boolean) {
    const group = groupOf(purpose);
    const identifier = budgetIdentifier(group, userId);
    await this.prisma.loginAttempt.create({
      data: { identifier, ipAddress: ACCOUNT_SCOPE, success, reason: success ? undefined : `wrong_code:${purpose}` },
    });
    if (success) return;
    const b = budgetSettings(this.config);
    const wrong = await this.prisma.loginAttempt.count({
      where: { identifier, success: false, createdAt: { gte: new Date(Date.now() - b.windowMs) } },
    });
    if (wrong >= b.maxWrong) await this.alertCapped(userId, purpose);
  }

  /**
   * تنبيه المالك/الموظفين: حساب بلغ سقف الرموز. مرة واحدة لكل حساب ومجموعة ويوم (لا يعاد
   * فتحه بتكرار الطلبات)، بلا أي رمز، والرقم مخفي إلا رمز الدولة وآخر رقمين.
   */
  private async alertCapped(userId: string, purpose: VerificationPurpose) {
    const group = groupOf(purpose);
    const hours = Math.round(budgetSettings(this.config).windowMs / 3_600_000);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { fullName: true, phone: true, email: true, roles: { select: { role: { select: { name: true } } } } },
    });
    const staffAccount = isStaffAccount(roleNamesOf(user?.roles));
    const contact = maskForAlert(user?.phone ? { kind: 'phone', to: user.phone } : user?.email ? { kind: 'email', to: user.email } : null);
    await this.staff.notifyOnce({
      type: 'auth.code_limit',
      priority: staffAccount ? 'URGENT' : 'HIGH',
      title: staffAccount ? 'محاولات تخمين رموز على حساب موظف' : 'حساب بلغ حدّ رموز التحقق',
      body:
        `${user?.fullName ?? 'حساب'} (${contact}): كثرت ${GROUP_LABEL[group]} أو التخمينات الخاطئة عليها خلال ${hours} ساعة، ` +
        'فأُوقف إصدار رموز جديدة لهذا الحساب مؤقتًا. الدخول بكلمة المرور أو البصمة لا يتأثر. ' +
        'إن لم يكن صاحب الحساب من يطلب الرموز فقد تكون محاولة استيلاء.',
      link: `/customers/${userId}`,
      dedupeKey: `auth.code_limit:${group}:${userId}:${new Date().toISOString().slice(0, 10)}`,
      entityType: 'User',
      entityId: userId,
      data: { group },
    });
  }
}
