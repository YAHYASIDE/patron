import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { isOwnerActor } from '../auth/account-roles';

/** موضع واحد يحفظ نصًا مشفّرًا: كيف يُقرأ وكيف يُكتب من جديد. أسماء ثابتة هنا، لا مدخل من المستخدم. */
interface Target {
  key: string;
  label: string;
  table: string;
  /** التعبير الذي يعطي النص المشفّر. */
  read: string;
  /** شرط إضافي (مثل: مدخلات حساسة لم تُمحَ). */
  where?: string;
  /** جملة SET تكتب النص الجديد مكان القديم. */
  set: (value: string) => Prisma.Sql;
}

const col = (name: string) => (value: string) => Prisma.sql`${Prisma.raw(`"${name}"`)} = ${value}`;

/** كل ما يُشفَّر بـ ENCRYPTION_KEY في القاعدة. موضع جديد مشفّر = سطر جديد هنا. */
export const ENCRYPTED_TARGETS: Target[] = [
  { key: 'twoFa', label: 'أسرار التحقق بخطوتين', table: 'users', read: '"twoFaSecretEnc"', set: col('twoFaSecretEnc') },
  { key: 'verification', label: 'رموز التحقق المعلّقة', table: 'verification_tokens', read: '"codeEnc"', set: col('codeEnc') },
  { key: 'stockCodes', label: 'مخزون الأكواد', table: 'product_codes', read: '"codeEnc"', set: col('codeEnc') },
  { key: 'stockSerials', label: 'الأرقام التسلسلية للمخزون', table: 'product_codes', read: '"serialEnc"', set: col('serialEnc') },
  { key: 'providerKeys', label: 'مفاتيح الموردين', table: 'providers', read: '"apiKeyEnc"', set: col('apiKeyEnc') },
  { key: 'providerSecrets', label: 'أسرار الموردين', table: 'providers', read: '"apiSecretEnc"', set: col('apiSecretEnc') },
  { key: 'delivered', label: 'الأكواد المسلّمة للزبائن', table: 'order_results', read: '"valueEnc"', set: col('valueEnc') },
  { key: 'held', label: 'أكواد الموردين المحفوظة', table: 'supplier_held_results', read: '"valueEnc"', set: col('valueEnc') },
  {
    key: 'orderInputs', label: 'بيانات الطلبات الحساسة', table: 'order_inputs', read: '"value"',
    where: `"isSensitive" AND "value" <> '[purged]'`, set: col('value'),
  },
  {
    key: 'quoteInputs', label: 'بيانات عروض الأسعار الحساسة', table: 'quote_item_inputs', read: '"value"',
    where: `"isSensitive" AND "value" <> '[purged]' AND "value" <> ''`, set: col('value'),
  },
  {
    key: 'providerCalls', label: 'نسخ الأكواد في سجل الموردين', table: 'provider_calls', read: `"responseBody"->>'codesEnc'`,
    set: (v) => Prisma.sql`"responseBody" = jsonb_set("responseBody", '{codesEnc}', to_jsonb(${v}::text))`,
  },
  {
    key: 'gdrive', label: 'ربط Google Drive', table: 'system_settings', read: `"value" #>> '{}'`,
    where: `"key" = 'backup.gdrive.refresh_token'`, set: (v) => Prisma.sql`"value" = to_jsonb(${v}::text)`,
  },
];

const BATCH = 500;

export type TargetReport = { key: string; label: string; total: number; current: number; old: number; unreadable: number; reencrypted: number };

/**
 * تدوير مفتاح التشفير، للمالك وحده:
 *  1. يُضبط على الخادم مفتاح جديد في ENCRYPTION_KEY، والقديم في ENCRYPTION_KEY_PREVIOUS.
 *     كل شيء يبقى مقروءًا (CryptoService يجرّب القديم).
 *  2. «أعد التشفير» يمرّ على كل موضع مشفّر ويكتبه بالمفتاح الجديد، دفعةً دفعة، ولا يكتب
 *     إلا إن لم يتغيّر النص منذ قُرئ (لا يضيع تعديل متزامن).
 *  3. حين يصير «على المفتاح القديم: 0» يُحذف ENCRYPTION_KEY_PREVIOUS من الخادم.
 * ما لا يفتحه أي مفتاح يُعدّ «غير مقروء» ولا يُلمس أبدًا.
 */
@Injectable()
export class KeyRotationService {
  private readonly log = new Logger(KeyRotationService.name);

  constructor(
    private prisma: PrismaService,
    private crypto: CryptoService,
  ) {}

  private assertOwner(actor: { roles?: string[] }) {
    if (!isOwnerActor(actor)) throw new ForbiddenException({ error: 'OWNER_ONLY', message: 'تدوير مفتاح التشفير للمالك وحده' });
  }

  /** الحالة: كم نصًا على المفتاح الحالي وكم على القديم. لا يكتب شيئًا. */
  async status(actor: { roles?: string[] }) {
    this.assertOwner(actor);
    return this.scan(false);
  }

  async reencrypt(actor: { id?: string; roles?: string[] }, meta: { ip?: string; userAgent?: string }) {
    this.assertOwner(actor);
    if (this.crypto.previousKeyCount === 0) {
      throw new BadRequestException({
        error: 'NO_PREVIOUS_KEY',
        message: 'لا مفتاح قديم على الخادم: كل البيانات على المفتاح الحالي، ولا شيء يُعاد تشفيره',
      });
    }
    const report = await this.scan(true);
    await this.prisma.auditLog.create({
      data: {
        userId: actor.id ?? null,
        action: 'security.reencrypted',
        entityType: 'Encryption',
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
        after: { reencrypted: report.totals.reencrypted, old: report.totals.old, unreadable: report.totals.unreadable },
      },
    });
    return report;
  }

  private async scan(write: boolean) {
    const targets: TargetReport[] = [];
    for (const t of ENCRYPTED_TARGETS) targets.push(await this.scanTarget(t, write));
    const sum = (k: keyof Omit<TargetReport, 'key' | 'label'>) => targets.reduce((n, r) => n + r[k], 0);
    return {
      previousKeys: this.crypto.previousKeyCount,
      targets,
      totals: { total: sum('total'), current: sum('current'), old: sum('old'), unreadable: sum('unreadable'), reencrypted: sum('reencrypted') },
    };
  }

  private async scanTarget(t: Target, write: boolean): Promise<TargetReport> {
    const r: TargetReport = { key: t.key, label: t.label, total: 0, current: 0, old: 0, unreadable: 0, reencrypted: 0 };
    const idCol = t.table === 'system_settings' ? '"key"' : '"id"::text';
    let last = '';
    for (;;) {
      const rows = await this.prisma.$queryRaw<Array<{ id: string; v: string }>>(Prisma.sql`
        SELECT ${Prisma.raw(idCol)} AS id, ${Prisma.raw(t.read)} AS v
        FROM ${Prisma.raw(`"${t.table}"`)}
        WHERE ${Prisma.raw(t.read)} IS NOT NULL ${Prisma.raw(t.where ? `AND ${t.where}` : '')}
          AND ${Prisma.raw(idCol)} > ${last}
        ORDER BY ${Prisma.raw(idCol)} LIMIT ${BATCH}`);
      if (rows.length === 0) break;
      for (const row of rows) {
        r.total++;
        let opened: { plain: string; keyIndex: number };
        try {
          opened = this.crypto.open(row.v);
        } catch {
          r.unreadable++;
          continue;
        }
        if (opened.keyIndex === 0) {
          r.current++;
          continue;
        }
        r.old++;
        if (!write) continue;
        const changed = await this.prisma.$executeRaw(Prisma.sql`
          UPDATE ${Prisma.raw(`"${t.table}"`)} SET ${t.set(this.crypto.encrypt(opened.plain))}
          WHERE ${Prisma.raw(idCol)} = ${row.id} AND ${Prisma.raw(t.read)} = ${row.v}`);
        if (changed > 0) {
          r.reencrypted++;
          r.old--;
          r.current++;
        }
      }
      last = rows[rows.length - 1].id;
      if (rows.length < BATCH) break;
    }
    if (write && r.reencrypted) this.log.log(`re-encrypted ${r.reencrypted} in ${t.key}`);
    return r;
  }
}
