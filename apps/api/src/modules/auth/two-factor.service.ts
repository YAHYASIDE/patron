import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { isOwnerActor, isStaffAccount, roleNamesOf } from './account-roles';
import { generateBackupCodes, generateTotpSecret, isBackupCodeShape, otpauthUrl, verifyTotp } from './totp';
import { DisableTwoFactorDto, EnableTwoFactorDto } from './dto/auth.dto';

export interface TwoFactorMeta {
  ip?: string;
  userAgent?: string;
}

/** حالة «غير مفعّل» كاملة: لا سر ولا رموز احتياطية ولا خطوة سابقة. */
export const clearedTwoFactor = {
  twoFaEnabled: false,
  twoFaSecretEnc: null,
  twoFaBackupHashes: [],
  twoFaLastStep: null,
};

type SecondFactorUser = Pick<User, 'id' | 'twoFaSecretEnc' | 'twoFaLastStep'>;

/**
 * يتحقق من العامل الثاني لحساب مفعّل: رمز TOTP من 6 أرقام أو رمز احتياطي من 10 أحرف.
 * - رمز TOTP يُقبل مرة واحدة: خطوته يجب أن تكون بعد `twoFaLastStep`، وتُكتب بشرط ذري
 *   فلا يمر طلبان متوازيان بالرمز نفسه.
 * - الرمز الاحتياطي يُحذف من القائمة ذريًا (array_remove) فلا يُستعمل مرتين.
 * يعيد نوع العامل الذي قُبل، أو `null` إن رُفض (دون كشف السبب).
 */
export async function consumeSecondFactor(
  prisma: PrismaService,
  crypto: CryptoService,
  user: SecondFactorUser,
  code: string,
): Promise<'totp' | 'backup' | null> {
  if (!user.twoFaSecretEnc) return null;
  if (/^\d{6}$/.test(code)) {
    const step = verifyTotp(crypto.decrypt(user.twoFaSecretEnc), code);
    if (step === null || (user.twoFaLastStep !== null && step <= user.twoFaLastStep)) return null;
    const { count } = await prisma.user.updateMany({
      where: { id: user.id, OR: [{ twoFaLastStep: null }, { twoFaLastStep: { lt: step } }] },
      data: { twoFaLastStep: step },
    });
    return count === 1 ? 'totp' : null;
  }
  if (isBackupCodeShape(code)) {
    const hash = crypto.sha256(code);
    const count = await prisma.$executeRaw`
      UPDATE "users" SET "twoFaBackupHashes" = array_remove("twoFaBackupHashes", ${hash})
      WHERE "id" = ${user.id}::uuid AND ${hash} = ANY("twoFaBackupHashes")`;
    return count === 1 ? 'backup' : null;
  }
  return null;
}

const totpInvalid = () => new BadRequestException({ error: 'TOTP_INVALID', message: 'رمز التحقق غير صحيح' });

/**
 * التحقق بخطوتين (TOTP) الاختياري لحسابات الموظفين والمالك. البصمة (WebAuthn) مربوطة
 * بنطاق المتجر فلا تصلح عاملًا ثانيًا للوحة الإدارة، لذلك تطبيق مصادقة على الهاتف.
 * السر مشفّر في `twoFaSecretEnc`، والرموز الاحتياطية بصمات sha256 فقط. لا سر ولا رمز
 * يدخل سجل التدقيق.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    private prisma: PrismaService,
    private crypto: CryptoService,
  ) {}

  private async loadStaff(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: { roles: { select: { role: { select: { name: true } } } } },
    });
    if (!user) throw new NotFoundException({ error: 'USER_NOT_FOUND', message: 'User not found' });
    // ميزة للموظفين والمالك: الزبون يدخل برقمه ورمز واتساب، فلا يحميه عامل على كلمة المرور وحدها
    if (!isStaffAccount(roleNamesOf(user.roles))) {
      throw new ForbiddenException({ error: 'STAFF_ONLY', message: 'التحقق بخطوتين متاح لحسابات الموظفين فقط' });
    }
    return user;
  }

  private audit(userId: string, action: string, meta: TwoFactorMeta, entityId = userId, after?: Prisma.InputJsonObject) {
    return this.prisma.auditLog.create({
      data: { userId, action, entityType: 'User', entityId, ipAddress: meta.ip, userAgent: meta.userAgent, ...(after && { after }) },
    });
  }

  /** سر جديد غير مفعّل بعد: يُعاد مرة واحدة ليُضاف إلى تطبيق المصادقة، ثم يؤكَّد برمز منه. */
  async setup(userId: string, meta: TwoFactorMeta) {
    const user = await this.loadStaff(userId);
    if (user.twoFaEnabled) {
      throw new BadRequestException({ error: 'TWO_FA_ALREADY_ENABLED', message: 'التحقق بخطوتين مفعّل بالفعل' });
    }
    const secret = generateTotpSecret();
    await this.prisma.user.update({
      where: { id: user.id },
      data: { twoFaSecretEnc: this.crypto.encrypt(secret), twoFaEnabled: false, twoFaLastStep: null, twoFaBackupHashes: [] },
    });
    await this.audit(user.id, 'auth.2fa_setup', meta);
    const label = user.email ?? user.phone ?? user.id;
    return { secret, otpauthUrl: otpauthUrl(label, secret) };
  }

  /** يؤكد السر برمز من التطبيق، فيُفعَّل ويُعاد 8 رموز احتياطية تظهر هذه المرة فقط. */
  async enable(userId: string, dto: EnableTwoFactorDto, meta: TwoFactorMeta) {
    const user = await this.loadStaff(userId);
    if (user.twoFaEnabled) {
      throw new BadRequestException({ error: 'TWO_FA_ALREADY_ENABLED', message: 'التحقق بخطوتين مفعّل بالفعل' });
    }
    if (!user.twoFaSecretEnc) {
      throw new BadRequestException({ error: 'TWO_FA_SETUP_REQUIRED', message: 'ابدأ الإعداد أولًا' });
    }
    const step = verifyTotp(this.crypto.decrypt(user.twoFaSecretEnc), dto.code);
    if (step === null) throw totpInvalid();

    const backupCodes = generateBackupCodes();
    // التفعيل بشرط أنه لم يُفعَّل بعد: طلبان متوازيان لا يولّدان قائمتين
    const { count } = await this.prisma.user.updateMany({
      where: { id: user.id, twoFaEnabled: false, twoFaSecretEnc: user.twoFaSecretEnc },
      data: {
        twoFaEnabled: true,
        twoFaLastStep: step,
        twoFaBackupHashes: backupCodes.map((c) => this.crypto.sha256(c)),
      },
    });
    if (count !== 1) {
      throw new BadRequestException({ error: 'TWO_FA_ALREADY_ENABLED', message: 'التحقق بخطوتين مفعّل بالفعل' });
    }
    await this.audit(user.id, 'auth.2fa_enabled', meta);
    return { backupCodes };
  }

  /** الإيقاف يلزمه كلمة المرور ورمز من التطبيق أو رمز احتياطي؛ يُمسح السر والرموز. */
  async disable(userId: string, dto: DisableTwoFactorDto, meta: TwoFactorMeta) {
    const user = await this.loadStaff(userId);
    if (!user.twoFaEnabled) {
      throw new BadRequestException({ error: 'TWO_FA_NOT_ENABLED', message: 'التحقق بخطوتين غير مفعّل' });
    }
    // 400 لا 401: العميل يقرأ 401 على طلب مسجّل الدخول كانتهاء الجلسة
    if (!user.passwordHash || !(await this.crypto.verifyPassword(dto.password, user.passwordHash))) {
      throw new BadRequestException({ error: 'WRONG_PASSWORD', message: 'كلمة المرور غير صحيحة' });
    }
    const factor = await consumeSecondFactor(this.prisma, this.crypto, user, dto.code);
    if (!factor) throw totpInvalid();

    await this.prisma.user.update({ where: { id: user.id }, data: clearedTwoFactor });
    await this.audit(user.id, 'auth.2fa_disabled', meta, user.id, { factor });
    return { twoFaEnabled: false };
  }

  /**
   * حماية دخول الموظفين، للمالك وحده: كل حساب موظف (أي دور غير الزبون والمندوب) مع حالة
   * التحقق بخطوتين وعدد البصمات، ليلغي التحقق لمن فقد هاتفه. لا سر ولا رمز في الرد.
   */
  async staffSecurity(actor: { roles?: string[] }) {
    if (!isOwnerActor(actor)) {
      throw new ForbiddenException({ error: 'OWNER_ONLY', message: 'هذه القائمة للمالك وحده' });
    }
    const rows = await this.prisma.user.findMany({
      where: { deletedAt: null, roles: { some: { role: { name: { notIn: ['customer', 'agent'] } } } } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, fullName: true, email: true, phone: true, twoFaEnabled: true, lastLoginAt: true, isBlocked: true,
        roles: { select: { role: { select: { name: true } } } },
        _count: { select: { passkeys: true } },
      },
    });
    return rows.map(({ roles, _count, ...r }) => ({ ...r, roles: roleNamesOf(roles), passkeyCount: _count.passkeys }));
  }

  /**
   * المالك وحده (super_admin) يلغي التحقق بخطوتين لموظف فقد هاتفه. بعدها يدخل الموظف
   * بكلمة المرور ويعيد التفعيل من الإعدادات.
   */
  async adminReset(targetId: string, actor: { id: string; roles?: string[] }, meta: TwoFactorMeta) {
    if (!isOwnerActor(actor)) {
      throw new ForbiddenException({ error: 'OWNER_ONLY', message: 'لا يلغي التحقق بخطوتين إلا المالك' });
    }
    const target = await this.prisma.user.findFirst({ where: { id: targetId, deletedAt: null }, select: { id: true, twoFaEnabled: true } });
    if (!target) throw new NotFoundException({ error: 'USER_NOT_FOUND', message: 'User not found' });
    await this.prisma.user.update({ where: { id: target.id }, data: clearedTwoFactor });
    await this.audit(actor.id, 'auth.2fa_reset_by_owner', meta, target.id, { wasEnabled: target.twoFaEnabled });
    return { twoFaEnabled: false };
  }
}
