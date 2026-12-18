import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';

export type UploadKind = 'payment_proof' | 'topup_proof' | 'logo' | 'banner';

/** نوع صف الإيصال الذي يرفقه الزبون لطلب شحن محفظته. */
export const TOPUP_PROOF_KIND = 'topup_proof';

/** An uploaded file as multer hands it over (memory storage). */
export interface IncomingFile {
  buffer: Buffer;
  size: number;
}

/**
 * سقف الإيصالات لكل تحويل (ولكل طلب USDT). الإيصالات لا تُحذف أبدًا، فهذا الحد وحده يمنع
 * رفعًا متكررًا من ملء قاعدة البيانات؛ الحادي عشر يُرفض ولا يُمحى قديم لإفساح المكان.
 */
export const MAX_PROOFS_PER_PAYMENT = 10;
export const PROOF_LIMIT_MESSAGE =
  `بلغتَ الحد الأقصى لإيصالات هذا التحويل (${MAX_PROOFS_PER_PAYMENT}). تواصل معنا إن احتجت إلى إرسال إيصال آخر.`;

/** The phone compresses receipts; this is the ceiling for a logo or a banner picture. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/**
 * The type comes from the file's first bytes, never from its name or the
 * browser's claim, so a script renamed .jpg is refused.
 */
export function sniffImage(buf: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

/** Images kept in the database: transfer receipts (private) and shop pictures (public). */
@Injectable()
export class UploadsService {
  constructor(private prisma: PrismaService) {}

  private check(file: IncomingFile | undefined) {
    if (!file?.buffer?.length) throw new BadRequestException('Attach an image');
    if (file.size > MAX_UPLOAD_BYTES) throw new BadRequestException('The image is too large (4 MB at most)');
    const mime = sniffImage(file.buffer);
    if (!mime) throw new BadRequestException('Only JPEG, PNG or WebP images');
    return mime;
  }

  /** A logo or banner picture anyone may load. */
  async savePublic(kind: Exclude<UploadKind, 'payment_proof' | 'topup_proof'>, file: IncomingFile | undefined, userId: string) {
    const mime = this.check(file);
    const row = await this.prisma.upload.create({
      data: { kind, mime, size: file!.size, data: new Uint8Array(file!.buffer), isPublic: true, userId },
      select: { id: true },
    });
    return { id: row.id, path: `/uploads/${row.id}` };
  }

  /**
   * The customer's receipt for a transfer. كل إيصال يُحفظ ولا يُحذف أبدًا: إيصال جديد
   * يُضاف إلى ما سبقه، والأحدث (createdAt تنازليًا) هو الحالي. `guard` runs first inside the same transaction (locks and re-checks of the
   * caller), so a refused receipt is never stored.
   */
  async saveProof(
    paymentId: string,
    file: IncomingFile | undefined,
    userId: string,
    guard?: (tx: Prisma.TransactionClient) => Promise<void>,
  ) {
    const mime = this.check(file);
    const row = await this.prisma.$transaction(async (tx) => {
      await guard?.(tx);
      // إرفاق الإيصال نشاط على الدفعة: يمنح الزبون مهلة كاملة قبل أن يُعدّ طلبه متروكًا
      await tx.payment.updateMany({ where: { id: paymentId }, data: { updatedAt: new Date() } });
      return tx.upload.create({
        data: { kind: 'payment_proof', mime, size: file!.size, data: new Uint8Array(file!.buffer), isPublic: false, userId, paymentId },
        select: { id: true },
      });
    });
    return { proofId: row.id };
  }

  /**
   * إيصال تحويل لشحن المحفظة، بالفحص نفسه (نوع من أول البايتات، 4MB على الأكثر). لا يُحذف أبدًا:
   * الجديد يُضاف والأحدث هو الحالي. `guard` يقفل الطلب ويعيد الفحص داخل معاملة الحفظ نفسها.
   */
  async saveTopupProof(
    walletTopupId: string,
    file: IncomingFile | undefined,
    userId: string,
    guard: (tx: Prisma.TransactionClient) => Promise<void>,
  ) {
    const mime = this.check(file);
    const row = await this.prisma.$transaction(async (tx) => {
      await guard(tx);
      return tx.upload.create({
        data: { kind: TOPUP_PROOF_KIND, mime, size: file!.size, data: new Uint8Array(file!.buffer), isPublic: false, userId, walletTopupId },
        select: { id: true },
      });
    });
    return { proofId: row.id };
  }

  async hasProof(paymentId: string): Promise<boolean> {
    return (await this.prisma.upload.count({ where: { paymentId, kind: 'payment_proof' } })) > 0;
  }

  async getPublic(id: string) {
    const row = await this.prisma.upload.findFirst({ where: { id, isPublic: true }, select: { mime: true, data: true } });
    if (!row) throw new NotFoundException('Image not found');
    return row;
  }

  /**
   * إيصال الدفعة: الأحدث إن لم يُحدَّد، أو إيصال سابق بعينه بشرط أن يكون لهذه الدفعة نفسها
   * (رقم إيصال دفعة أخرى يُعامل كأنه غير موجود).
   */
  async getProof(paymentId: string, proofId?: string) {
    const row = await this.prisma.upload.findFirst({
      where: { ...(proofId && { id: proofId }), paymentId, kind: 'payment_proof' },
      orderBy: { createdAt: 'desc' },
      select: { mime: true, data: true },
    });
    if (!row) throw new NotFoundException('No receipt for this payment');
    return row;
  }
}
