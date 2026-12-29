import { VerificationPurpose } from '@prisma/client';

import { PrismaService } from '../common/prisma/prisma.service';
import { CryptoService } from '../common/crypto/crypto.service';
import { CodesService, Destination } from '../modules/auth/codes.service';
import { maskContact } from '../modules/auth/identifier';

/** المالك من طرفية الخادم: مخرج الطوارئ لا يوقفه سقف رموز الحساب (قد يكون تحت هجوم). */
const BREAK_GLASS = { staffIssued: true } as const;

/** مدة رمز الطوارئ حين يُطبع في الطرفية. */
const SHELL_CODE_TTL_MS = 15 * 60_000;

export type OwnerResetResult =
  /** أُرسل بالطريقة المعتادة (بريد أو رسالة نصية آلية): لا يُطبع شيء سرّي. */
  | { channel: 'sent'; to: string }
  /** لا قناة آلية تصل المالك: يُطبع الرمز وحده في طرفية الخادم (طرفية المالك نفسه). */
  | { channel: 'shell'; code: string; identifier: string };

/**
 * مخرج الطوارئ للمالك إن فقد الدخول: يصدر رمز إعادة تعيين كلمة المرور لحساب المالك
 * (super_admin) من طرفية الخادم. لا يضع كلمة مرور ولا يطبع شيئًا غير الرمز؛ كلمة المرور
 * الجديدة يختارها المالك بالرمز عبر POST /auth/reset-password كأي زبون.
 * `identifier` (بريد أو رقم) يلزم فقط إن كان للمتجر أكثر من مالك.
 *
 * التحقق بخطوتين: المالك الذي فقد هاتفه لا ينفعه رمز إعادة التعيين وحده. معرّف الرمز
 * الصادر من هنا يُكتب في سجل التدقيق (`after.tokenId`)، وإعادة التعيين الناجحة بهذا الرمز
 * بعينه تعطّل التحقق بخطوتين للمالك (AuthService.isBreakGlassReset). أي رمز آخر لا يعطّله.
 */
export async function issueOwnerResetCode(
  prisma: PrismaService,
  codes: CodesService,
  crypto: CryptoService,
  identifier?: string,
): Promise<OwnerResetResult> {
  const wanted = identifier?.trim().toLowerCase();
  const owners = await prisma.user.findMany({
    where: {
      deletedAt: null,
      roles: { some: { role: { name: 'super_admin' } } },
      ...(wanted && { OR: [{ email: wanted }, { phone: wanted }] }),
    },
    select: { id: true, email: true, phone: true, locale: true },
  });
  if (owners.length === 0) throw new Error('لا يوجد حساب مالك (super_admin) بهذه البيانات.');
  if (owners.length > 1) throw new Error('للمتجر أكثر من مالك: مرّر بريد المالك أو رقمه بعد الأمر.');
  const [owner] = owners;

  const { result, tokenId } = await issue(prisma, codes, crypto, owner);
  // الرمز نفسه لا يدخل سجل التدقيق؛ معرّفه فقط، ليعطّل التحقق بخطوتين عند استعماله
  await prisma.auditLog.create({
    data: {
      userId: owner.id, action: 'auth.owner_break_glass', entityType: 'User', entityId: owner.id,
      after: { channel: result.channel, tokenId },
    },
  });
  return result;
}

/** معرّف الرمز الحيّ الذي صدر للتو (رمز واحد حيّ لكل غرض). */
async function liveTokenId(prisma: PrismaService, userId: string, purpose: VerificationPurpose) {
  const row = await prisma.verificationToken.findFirst({
    where: { userId, purpose, consumedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  return row?.id ?? null;
}

async function issue(
  prisma: PrismaService,
  codes: CodesService,
  crypto: CryptoService,
  owner: { id: string; email: string | null; phone: string | null; locale: string | null },
): Promise<{ result: OwnerResetResult; tokenId: string | null }> {
  const purpose = VerificationPurpose.PASSWORD_RESET;

  if (owner.email && codes.emailEnabled) {
    const dest: Destination = { kind: 'email', to: owner.email };
    await codes.issue(owner, purpose, dest, BREAK_GLASS);
    return { result: { channel: 'sent', to: maskContact(dest) }, tokenId: await liveTokenId(prisma, owner.id, purpose) };
  }

  if (owner.phone) {
    const dest: Destination = { kind: 'phone', to: owner.phone };
    await codes.issue(owner, purpose, dest, BREAK_GLASS);
    if (codes.canDeliverPrivately(dest)) {
      return { result: { channel: 'sent', to: maskContact(dest) }, tokenId: await liveTokenId(prisma, owner.id, purpose) };
    }
    // قناة «المالك يرسل بنفسه»: الرمز محفوظ مشفّرًا لصفحة الرموز، والمالك خارجها الآن
    const row = await prisma.verificationToken.findFirst({
      where: { userId: owner.id, purpose, consumedAt: null, codeEnc: { not: null } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, codeEnc: true },
    });
    if (!row?.codeEnc) throw new Error('تعذّر إصدار الرمز، حاول مجددًا.');
    return { result: { channel: 'shell', code: crypto.decrypt(row.codeEnc), identifier: owner.phone }, tokenId: row.id };
  }

  // بريد بلا خدمة إرسال: رمز يُطبع هنا وحده، برمز واحد حيّ كالعادة
  const code = crypto.randomNumericCode(6);
  await prisma.verificationToken.updateMany({
    where: { userId: owner.id, purpose, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  const created = await prisma.verificationToken.create({
    data: {
      userId: owner.id, purpose, codeHash: codes.digest(owner.id, purpose, code), destination: owner.email,
      expiresAt: new Date(Date.now() + SHELL_CODE_TTL_MS),
    },
  });
  return { result: { channel: 'shell', code, identifier: owner.email as string }, tokenId: created.id };
}
