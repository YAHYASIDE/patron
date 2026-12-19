import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { refOf } from './supplier-order';

/** علامة الإنجاز في system_settings: تعمل المهمة حتى لا يبقى سطر فيه رموز ظاهرة ثم تتوقف. */
export const REDACT_KEY = 'supplier.legacy_codes_redacted.v1';
const BATCH = 200;
/** سبب الحجز لرمز وُجد في السجل القديم ولم يكن ضمن ما سُلّم للزبون. */
export const LEGACY_LOG_REASON = 'legacy_log';

type Found = { resultType: string; value: string };

/** الرموز الظاهرة في ردّ مورّد محفوظ كما كان يحفظه محوّلا FoxReload وFazerCards قبل الأمر 002. */
export function plainCodesIn(body: unknown): Found[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  const b = body as { pin?: unknown; serial?: unknown; codes?: unknown };
  const out: Found[] = [];
  const add = (resultType: string, v: unknown) => {
    if (typeof v === 'string' && v.trim()) out.push({ resultType, value: v.trim() });
    else if (v && typeof v === 'object') {
      // FazerCards القديم: { code, serial } أو { pin }
      const o = v as { code?: unknown; pin?: unknown; serial?: unknown };
      add('code', o.code ?? o.pin);
      if (o.serial !== undefined) add('serial', o.serial);
    }
  };
  add('code', b.pin);
  add('serial', b.serial);
  if (Array.isArray(b.codes)) b.codes.forEach((c) => add('code', c));
  return out;
}

/**
 * سطور provider_calls القديمة التي حُفظت فيها رموز المورّد نصًّا (FoxReload: pin/serial، FazerCards القديم: codes).
 * لا يضيع رمز: ما لم يكن بين نتائج البند المسلّمة (المشفّرة) يُنسخ أولًا مشفّرًا إلى supplier_held_results، ثم
 * يُحذف من السجل في المعاملة نفسها. يعمل مرة بعد التشغيل حتى ينتهي، ولا يكتب أي رمز في السجلات.
 */
@Injectable()
export class LegacyCodeRedactionService implements OnApplicationBootstrap {
  private readonly log = new Logger(LegacyCodeRedactionService.name);

  constructor(private prisma: PrismaService, private crypto: CryptoService) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => {
      void this.runOnce().catch((e) => this.log.warn(`legacy code redaction failed: ${(e as Error).message}`));
    }, 90_000).unref();
  }

  async runOnce() {
    if (await this.prisma.systemSetting.findUnique({ where: { key: REDACT_KEY } })) return null;
    const totals = { rows: 0, held: 0 };
    for (;;) {
      const done = await this.batch();
      totals.rows += done.rows;
      totals.held += done.held;
      if (done.rows < BATCH) break;
    }
    await this.prisma.systemSetting.upsert({
      where: { key: REDACT_KEY },
      create: { key: REDACT_KEY, group: 'providers', value: { at: new Date().toISOString(), ...totals }, description: 'حذف رموز المورّد الظاهرة من سجل الاستدعاءات' },
      update: { value: { at: new Date().toISOString(), ...totals } },
    });
    this.log.log(`legacy supplier codes redacted from provider_calls: ${totals.rows} rows, ${totals.held} codes kept as held results`);
    return totals;
  }

  /** دفعة واحدة: { rows: سطور نُظّفت، held: رموز نُسخت إلى المحجوزة }. */
  async batch(): Promise<{ rows: number; held: number }> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string; orderItemId: string | null; providerId: string }>>`
      SELECT "id", "orderItemId", "providerId" FROM provider_calls
      -- سطر بلا بند لا مكان لحجز رموزه: يبقى كما هو (لا يضيع رمز)
      WHERE "orderItemId" IS NOT NULL AND "responseBody" IS NOT NULL AND jsonb_typeof("responseBody") = 'object'
        AND ("responseBody" ? 'pin' OR "responseBody" ? 'serial' OR "responseBody" ? 'codes')
      ORDER BY "createdAt" ASC
      LIMIT ${BATCH}`;
    let held = 0;
    for (const { id } of rows) {
      held += await this.prisma.$transaction(async (tx) => {
        const row = await tx.providerCall.findUniqueOrThrow({
          where: { id },
          select: { id: true, orderItemId: true, providerId: true, responseBody: true },
        });
        const found = plainCodesIn(row.responseBody);
        let copied = 0;
        if (found.length && row.orderItemId) {
          const delivered = await tx.orderResult.findMany({ where: { orderItemId: row.orderItemId }, select: { valueEnc: true } });
          const values = new Set(delivered.map((r) => {
            try {
              return this.crypto.decrypt(r.valueEnc);
            } catch {
              return null;
            }
          }));
          const missing = found.filter((f) => !values.has(f.value));
          if (missing.length) {
            const { count } = await tx.supplierHeldResult.createMany({
              data: missing.map((f, position) => ({
                orderItemId: row.orderItemId!,
                providerId: row.providerId,
                providerRef: refOf(row.responseBody) ?? `call:${row.id}`,
                reason: LEGACY_LOG_REASON,
                resultType: f.resultType,
                valueEnc: this.crypto.encrypt(f.value),
                position,
              })),
              skipDuplicates: true,
            });
            copied = count;
          }
        }
        // بعد النسخ المشفّر فقط يُحذف النص من السجل؛ يبقى ما يدل على وجوده
        await tx.$executeRaw`
          UPDATE provider_calls SET "responseBody" = ("responseBody" - 'pin' - 'serial' - 'codes')
            || jsonb_build_object('redactedCodes', ${found.length}::int)
          WHERE "id" = ${row.id}::uuid`;
        return copied;
      });
    }
    return { rows: rows.length, held };
  }
}
