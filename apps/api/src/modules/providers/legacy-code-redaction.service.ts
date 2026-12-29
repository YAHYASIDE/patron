import { Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';

/** علامة الإنجاز في system_settings: تعمل المهمة حتى لا يبقى سطر فيه رموز ظاهرة ثم تتوقف. */
export const REDACT_KEY = 'supplier.legacy_codes_redacted.v1';
const BATCH = 200;
/** سبب الحجز لرمز وُجد في السجل القديم ولم يكن ضمن ما سُلّم للزبون. */
export const LEGACY_LOG_REASON = 'legacy_log';

type Found = { resultType: string; value: string };

/** لم يُحفظ كل رمز مفقود محجوزًا: تُلغى المعاملة كلها (لا نسخ ناقص) ويبقى السطر لتشغيل لاحق. */
class NotKept extends Error {}

/** المفاتيح التي تحمل الرموز في الرد القديم، كما هي (أيًا كان شكلها) لنسختها المشفّرة في السطر نفسه. */
const CODE_KEYS = ['pin', 'serial', 'codes'] as const;
function codeFieldsOf(body: unknown): Record<string, unknown> {
  const b = (body ?? {}) as Record<string, unknown>;
  return Object.fromEntries(CODE_KEYS.filter((k) => k in b).map((k) => [k, b[k]]));
}

/** الرموز الظاهرة في ردّ مورّد محفوظ كما كان يحفظه محوّلا FoxReload وFazerCards قبل الأمر 002. */
export function plainCodesIn(body: unknown): Found[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  const b = body as { pin?: unknown; serial?: unknown; codes?: unknown };
  const out: Found[] = [];
  const add = (resultType: string, v: unknown) => {
    if (typeof v === 'string' && v.trim()) out.push({ resultType, value: v.trim() });
    // رمز رقمي (PIN بأرقام فقط) رمزٌ أيضًا
    else if (typeof v === 'number' && Number.isFinite(v)) out.push({ resultType, value: String(v) });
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
 * يُستبدل النص في السجل بنسخة مشفّرة منه (codesEnc) في المعاملة نفسها؛ والسطر بلا بند يُشفَّر في مكانه فقط.
 * يعمل بعد التشغيل حتى ينتهي، ولا تُكتب علامة الإنجاز ما بقي سطر لم يُنقَّح، فيعيده التشغيل التالي.
 */
@Injectable()
export class LegacyCodeRedactionService implements OnApplicationBootstrap {
  private readonly log = new Logger(LegacyCodeRedactionService.name);

  /** سطور لم تُنظَّف في هذا التشغيل (لم يُحفظ كل رموزها): لا تُعاد في دفعات هذا التشغيل، ويعيدها التشغيل التالي. */
  private skipped = new Set<string>();

  constructor(
    private prisma: PrismaService,
    private crypto: CryptoService,
    @Optional() private staff?: StaffNotificationsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => {
      void this.runOnce().catch((e) => this.log.warn(`legacy code redaction failed: ${(e as Error).message}`));
    }, 90_000).unref();
  }

  async runOnce() {
    if (await this.prisma.systemSetting.findUnique({ where: { key: REDACT_KEY } })) return null;
    const totals = { rows: 0, held: 0, skipped: 0 };
    this.skipped.clear();
    for (;;) {
      const done = await this.batch();
      totals.rows += done.rows;
      totals.held += done.held;
      totals.skipped += done.skipped;
      if (done.rows + done.skipped < BATCH) break;
    }
    // سطر بقي بنصه الظاهر: لا علامة إنجاز، فيُعاد في التشغيل التالي (المحاولة آمنة التكرار)
    if (!totals.skipped) await this.prisma.systemSetting.upsert({
      where: { key: REDACT_KEY },
      create: { key: REDACT_KEY, group: 'providers', value: { at: new Date().toISOString(), ...totals }, description: 'حذف رموز المورّد الظاهرة من سجل الاستدعاءات' },
      update: { value: { at: new Date().toISOString(), ...totals } },
    });
    this.log.log(`legacy supplier codes redacted from provider_calls: ${totals.rows} rows, ${totals.held} codes kept as held results, ${totals.skipped} rows left untouched`);
    await this.noticeOwner(totals);
    return totals;
  }

  /** تنبيه واحد للمالك بما حُجز من رموز السجل القديم (ولا رمز في نصه). */
  private async noticeOwner(totals: { rows: number; held: number; skipped: number }) {
    if (!this.staff || (!totals.held && !totals.skipped)) return;
    await this.staff.notify({
      type: 'supplier.legacy_codes_held',
      priority: totals.skipped ? 'URGENT' : 'HIGH',
      title: `رموز مورّد من السجل القديم حُفظت محجوزة (${totals.held})`,
      body: `وُجد في سجل استدعاءات المورّدين القديم ${totals.held} رمزًا لم تكن بين ما سُلّم للزبائن، فحُفظت مشفّرة في `
        + '«الأكواد المحجوزة» لبنودها (السبب: السجل القديم) وحُذف نصها الظاهر من السجل. راجعها من صفحات الطلبات.'
        + (totals.skipped ? ` ${totals.skipped} سطرًا لم يُنظَّف لأن حفظ رموزه لم يكتمل: بقيت كما هي وتُعاد محاولتها عند التشغيل التالي.` : ''),
      dedupeKey: REDACT_KEY,
      data: { ...totals },
    });
  }

  /** دفعة واحدة: { rows: سطور نُظّفت، held: رموز نُسخت إلى المحجوزة، skipped: سطور تُركت كما هي }. */
  async batch(): Promise<{ rows: number; held: number; skipped: number }> {
    const skip = [...this.skipped];
    const rows = await this.prisma.$queryRaw<Array<{ id: string; orderItemId: string | null; providerId: string }>>`
      SELECT "id", "orderItemId", "providerId" FROM provider_calls
      -- السطر بلا بند يُختار أيضًا: لا مكان لحجز رموزه، فتُشفَّر في مكانها
      WHERE "responseBody" IS NOT NULL AND jsonb_typeof("responseBody") = 'object'
        AND ("responseBody" ? 'pin' OR "responseBody" ? 'serial' OR "responseBody" ? 'codes')
        AND NOT ("id"::text = ANY(${skip}::text[]))
      ORDER BY "createdAt" ASC
      LIMIT ${BATCH}`;
    let held = 0;
    let redacted = 0;
    let skipped = 0;
    for (const { id } of rows) {
      const done = await this.prisma.$transaction(async (tx) => {
        const row = await tx.providerCall.findUniqueOrThrow({
          where: { id },
          select: { id: true, orderItemId: true, providerId: true, responseBody: true },
        });
        const found = plainCodesIn(row.responseBody);
        let copied = 0;
        if (found.length && row.orderItemId) {
          const delivered = await tx.orderResult.findMany({ where: { orderItemId: row.orderItemId }, select: { valueEnc: true } });
          const values = new Set(delivered.map((r) => this.decryptOrNull(r.valueEnc)));
          // مرجع فريد لكل سطر سجل (لا لكل طلب عند المورّد): سطران للطلب نفسه برموز مختلفة لا يتصادمان
          const missing = found.map((f, position) => ({ ...f, position })).filter((f) => !values.has(f.value));
          if (missing.length) {
            const { count } = await tx.supplierHeldResult.createMany({
              data: missing.map((f) => ({
                orderItemId: row.orderItemId!,
                providerId: row.providerId,
                providerRef: `legacy:${row.id}`,
                reason: LEGACY_LOG_REASON,
                resultType: f.resultType,
                valueEnc: this.crypto.encrypt(f.value),
                position: f.position,
              })),
              skipDuplicates: true,
            });
            // التحقق مما حُفظ فعلًا لهذا السطر لا من عدد المُدرَج: ما حفظه تشغيل سابق يُقبل إن كان الرمز نفسه في موضعه
            const kept = await tx.supplierHeldResult.findMany({
              where: { orderItemId: row.orderItemId, providerRef: `legacy:${row.id}` },
              select: { position: true, valueEnc: true },
            });
            const at = new Map(kept.map((k) => [k.position, this.decryptOrNull(k.valueEnc)]));
            // لم يُحفظ كل رمز: يُلغى النسخ كله ولا يُحذف شيء من السجل
            if (missing.some((f) => at.get(f.position) !== f.value)) throw new NotKept();
            copied = count;
          }
        }
        // بعد النسخ المشفّر فقط يُستبدل النص في السجل بنسخة مشفّرة منه (لا يضيع رمز أيًا كان شكله)
        const codesEnc = this.crypto.encrypt(JSON.stringify(codeFieldsOf(row.responseBody)));
        await tx.$executeRaw`
          UPDATE provider_calls SET "responseBody" = ("responseBody" - 'pin' - 'serial' - 'codes')
            || jsonb_build_object('redactedCodes', ${found.length}::int, 'codesEnc', ${codesEnc}::text)
          WHERE "id" = ${row.id}::uuid`;
        return { copied, redacted: true };
      }).catch((e: unknown) => {
        if (e instanceof NotKept) return { copied: 0, redacted: false };
        throw e;
      });
      held += done.copied;
      if (done.redacted) {
        redacted += 1;
      } else {
        skipped += 1;
        this.skipped.add(id);
        this.log.error(`provider call ${id}: not every legacy code could be kept as a held result; left unredacted`);
      }
    }
    return { rows: redacted, held, skipped };
  }

  private decryptOrNull(valueEnc: string): string | null {
    try {
      return this.crypto.decrypt(valueEnc);
    } catch {
      return null;
    }
  }
}
