import { randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DeliveryMode, Prisma, ProductType } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { artUrl } from '../../bootstrap/catalog-pack';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { ProviderRegistry } from './provider-registry.service';
import { BulkEpinAdapter, parseBulkEpinSku } from './adapters/bulkepin.adapter';
import { catalogOffersOf, FazerCardsAdapter, parseFazerSku } from './adapters/fazercards.adapter';
import type { SchemaField, TopupField } from './adapters/topup-fields';
import { withRetry } from './catalog-census.service';
import { PRICE_EXPORT_KEY } from './price-export';
import { STALE_MS as EXPORT_STALE_MS } from './price-export.service';
import { hasMetaKey, lowestSellUsd, stepFor, type FollowContext, type FollowDecision } from './price-follow';
import { currencyStepsOf, usdRatesOf } from './price-context';
import { PRICE_WATCH_KEY, readSettings } from './price-watch';
import { nameTokens } from './supplier-match';
import { requiresSecretLogin } from './sensitive-inputs';
import { OWNER_HIDDEN } from '../catalog/trial-mode';
import {
  BLOCKING_REASONS, excludeReason, followPlan, EXCLUDE_REASONS, gameSlugFor, gameSpec, GONE_FLAG, goneAllowed, goneDecisions, groupKeyOf, inputSchemaOf,
  LINK_GONE_KEY, linkCap, mruPrice, planGroup, schemaFields, schemaSignature, splitGroup, SYSTEM_STOP_FLAGS, UNLINKED_KEY, TOPUP_META, TOPUP_SKU_PREFIX, TOPUPS_KEY, TOPUPS_LOCK_KEY, TOPUPS_PENDING_KEY, topupNames,
  type ExcludeReason, type GoneLink, type GoneProduct, type GroupPlan, type MergeCandidate, type PlanContext, type ReadOffer, type SnapshotOffer,
  type TopupSupplier,
} from './supplier-topups';

/** قفل لم يُجدَّد منذ هذه المدة يُعدّ ميتًا (عملية انتهت فجأة). */
const LOCK_STALE_MIN = 60;
/** لا تشغيل مجدول مرتين في أقل من هذا. */
const MIN_GAP_MS = 20 * 3600_000;
/** محاولات الاستئناف لتشغيل منقطع قبل التوقف وتنبيه المالك (لا حلقة لا تنتهي إن كان الاستيراد نفسه يُسقط الخادم). */
const MAX_RESUMES = 3;
/** صفحة منتجات Bulk Epin (حدّه 200)، وحدّ أمان لعدد الفئات. */
const BE_PAGE = 200;
const BE_MAX_PRODUCTS = 1500;
/** انتظار 429 عند Bulk Epin: Retry-After الموثّق 60 ثانية. */
const BE_RETRY_WAIT_MS = [60_000, 60_000];
const FZ_MAX_CATEGORIES = 3000;
/** صفوف اللقطة في أمر SQL واحد. */
const SNAPSHOT_CHUNK = 200;
/** مجموعات تُخطَّط في صفحة واحدة، ومنتجات تُكتب في معاملة واحدة، وراحة قصيرة بين المعاملات. */
const GROUP_PAGE = 500;
const CREATE_CHUNK = 50;
const CHUNK_PAUSE_MS = 150;
/** صفوف التحديث بالجملة في أمر واحد. */
const SQL_CHUNK = 500;

const LABEL: Record<TopupSupplier, string> = { bulkepin: 'Bulk Epin', fazercards: 'FazerCards' };
/** علامات الإيقاف التي تُبقي المنتج مخفيًا (لحساب الظهور بعد رفع علامة). */
const STOP_SQL = Prisma.sql`ARRAY[${Prisma.join(SYSTEM_STOP_FLAGS.map((f) => Prisma.sql`${f}`))}]::text[]`;

export interface SupplierRun {
  state: 'done' | 'failed' | 'skipped';
  offers: number;
  complete: boolean;
  /** «اختفى» طُبّق على هذا المورّد (قراءة كاملة ≥ 80% من السابقة). */
  goneApplied: boolean;
  /** عدد عروض آخر قراءة كاملة لهذا المورّد. */
  lastComplete?: number;
  reason?: string;
}

export interface TopupsSummary {
  at: string;
  finishedAt: string | null;
  source: string;
  crawlId: string;
  suppliers: Partial<Record<TopupSupplier, SupplierRun>>;
  groups: number;
  created: number;
  merged: number;
  linksAdded: number;
  existing: number;
  /** منتجات حذفها المالك: لا تُعاد. */
  deletedKept: number;
  /** مجموعات لم تُضف، بحسب السبب. */
  excluded: Partial<Record<ExcludeReason, number>>;
  hidden: number;
  shown: number;
  linksDisabled: number;
  linksEnabled: number;
  raised: number;
  stopped: number;
  jumps: number;
  resumed: number;
  failed: number;
  errors: string[];
}

type Found = { id: string; code: TopupSupplier };
/** سياق المخطِّط القابل للتحديث أثناء التشغيل (ما يُنشأ يُضاف إليه فلا يُعاد في الصفحة التالية). */
type Ctx = Omit<PlanContext, 'linked' | 'bfSkus' | 'productProviders' | 'productSchemas'> & {
  linked: Map<string, string>; bfSkus: Map<string, { id: string; deleted: boolean }>; productProviders: Map<string, Set<string>>;
  productSchemas: Map<string, SchemaField[]>;
};

/** المورّدون الذين حذف المالك ربطهم بالمنتج (metadata.supplierUnlinked). */
function unlinkedOf(metadata: unknown): Set<string> {
  const m = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>)[UNLINKED_KEY] : null;
  return new Set(m && typeof m === 'object' && !Array.isArray(m) ? Object.keys(m) : []);
}
/** تشغيل بدأ ولم ينتهِ (TOPUPS_PENDING_KEY). */
type Pending = { at: string; source: string; actorId: string | null; attempt: number };
type SnapRow = Omit<SnapshotOffer, 'providerId' | 'supplier'>;
type PriceRow = {
  id: string; sku: string; isActive: boolean; sellPrice: Prisma.Decimal; costPrice: Prisma.Decimal | null; discountPercent: number | null;
  metadata: Prisma.JsonValue; prices: Array<{ id: string; currencyCode: string; sellPrice: Prisma.Decimal }>;
  providers: Array<{ id: string; providerId: string; providerSku: string; providerCost: Prisma.Decimal; isActive: boolean }>;
};

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/Bearer\s+\S+/gi, 'Bearer ***').slice(0, 200);
const pause = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());
const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * «كل منتجات الشحن من المورّدين» (Bulk Epin وFazerCards، الشحن المباشر). تشغيل واحد في كل وقت بقفل في
 * system_settings (ولا يعمل مع «تصدير أسعار الشراء» الذي يقرأ المورّدين أنفسهم):
 * 1. يقرأ عروض الشحن عند Bulk Epin ثم FazerCards (واحدًا بعد الآخر، بفاصل يحترم حدّ القراءة) ويحفظها في
 *    لقطة supplier_offers صفحةً صفحة (الذاكرة محدودة)؛
 * 2. يجمع كل عرض مع نظيره عند المورّد الآخر، ويضيف منتجًا واحدًا لكل مجموعة صالحة بسعر أرخص تكلفة + 10%، مربوطًا
 *    بالمورّدين معًا، أو يضيف الروابط إلى منتج GamesDrop هو العرض نفسه بثقة عالية (دون تغيير سعره)؛
 * 3. بعد قراءة كاملة فقط: يوقف رابط العرض الذي اختفى ويخفي المنتج الذي لم يبقَ له رابط (supplierGone)، ويعيدهما
 *    حين يعود العرض، ولا يُظهر أبدًا ما أخفاه المالك أو جمّد سعره أو أوقفته قفزة السعر؛
 * 4. يتابع أسعار منتجاته من اللقطة نفسها بقاعدة المالك المشتركة (followDecision)، بلا سؤال حي لكل منتج.
 * لا يشتري شيئًا ولا يحذف شيئًا. أول تشغيل بزر المالك فقط، ثم كل ليلة.
 */
/** لعبة مجموعة شحن: معرّفها وشعارها (يصير صورة المنتجات الجديدة إن لم تُعرف بطاقة العلامة). */
type GameRef = { id: string; logoUrl: string | null };

@Injectable()
export class SupplierTopupsService {
  private readonly log = new Logger(SupplierTopupsService.name);
  running: Promise<unknown> | null = null;
  /** فاصل بين نداءات /offers عند Bulk Epin (حدّ القراءة 120 في الدقيقة لكل مفتاح). يُصفَّر في الاختبارات. */
  bulkEpinPaceMs = 700;
  /** فاصل بين قراءتين لكتالوج FazerCards. */
  fazerGapMs = 600;
  chunkPauseMs = CHUNK_PAUSE_MS;

  constructor(
    private prisma: PrismaService,
    private registry: ProviderRegistry,
    private staff: StaffNotificationsService,
  ) {}

  /** آخر ملخص، وهل التشغيل جارٍ الآن (في أي عملية). */
  async status() {
    const [last, lock] = await Promise.all([
      this.prisma.systemSetting.findUnique({ where: { key: TOPUPS_KEY } }),
      this.prisma.systemSetting.findUnique({ where: { key: TOPUPS_LOCK_KEY } }),
    ]);
    const lockedAt = lock?.updatedAt ? lock.updatedAt.getTime() : null;
    const running = !!this.running || (lockedAt !== null && Date.now() - lockedAt < LOCK_STALE_MIN * 60_000);
    return { running, lastRun: (last?.value as unknown as TopupsSummary | null) ?? null, reasons: EXCLUDE_REASONS };
  }

  /** زر المالك: يبدأ في الخلفية ويعود فورًا (202). */
  async start(actorId: string | null) {
    const s = await this.status();
    if (s.running) return { started: false, running: true };
    await this.prisma.auditLog.create({
      data: { userId: actorId, action: 'providers.supplier_topups.start', entityType: 'Provider', after: { at: new Date().toISOString() } },
    });
    this.running = this.run('manual', actorId)
      .catch((e) => this.log.error(`supplier topups failed: ${errText(e)}`))
      .finally(() => {
        this.running = null;
      });
    return { started: true, running: true };
  }

  /**
   * التشغيل. المجدول لا يعمل قبل أول تشغيل بيد المالك، ولا مرتين في أقل من 20 ساعة، ولا أثناء تصدير الأسعار.
   */
  async run(source: 'manual' | 'schedule' | 'resume', actorId: string | null = null, attempt = 0) {
    if (source === 'schedule') {
      const last = await this.prisma.systemSetting.findUnique({ where: { key: TOPUPS_KEY } });
      const at = (last?.value as { at?: string } | null)?.at;
      if (!at) return { skipped: 'never_started' as const };
      if (Date.now() - Date.parse(at) < MIN_GAP_MS) return { skipped: 'recent' as const };
    }
    if (await this.exportRunning()) return { skipped: 'price_export_running' as const };
    const token = await this.lock();
    if (!token) return { skipped: 'running' as const };
    try {
      return await this.sync(source, actorId, token, attempt);
    } finally {
      await this.unlock(token).catch((e: Error) => this.log.warn(`supplier topups unlock failed: ${e.message}`));
    }
  }

  /**
   * يستأنف تشغيلًا قطعته إعادة تشغيل الخادم (فحص كل 10 دقائق). التشغيل المنقطع: علامة TOPUPS_PENDING_KEY باقية،
   * أو (قبل وجود العلامة) ضغطة زر في سجل التدقيق بعد آخر تشغيل انتهى. الإعادة آمنة: المنتج الموجود (BF-TU-) أو
   * المربوط يُعرف فلا يُضاف مرتين. القفل نفسه يمنع تشغيلين معًا، ويُنتظر حتى يُعدّ قفل التشغيل الميت قديمًا.
   */
  async resumeIfInterrupted() {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: TOPUPS_PENDING_KEY } });
    const p = (row?.value as unknown as Pending | null) ?? (await this.pressedNotFinished());
    if (!p) return { skipped: 'nothing' as const };
    if (p.attempt >= MAX_RESUMES) {
      await this.prisma.systemSetting.deleteMany({ where: { key: TOPUPS_PENDING_KEY } });
      await this.staff.notify({
        type: 'supplier.topups_import',
        priority: 'HIGH',
        title: 'كل منتجات الشحن من المورّدين',
        body: `انقطع الاستيراد ${p.attempt} مرات ولم يكتمل، فتوقفت محاولات الاستئناف. اضغط الزر مرة أخرى من صفحة المورّدين.`,
        link: '/suppliers',
        dedupeKey: `supplier.topups_import.gave_up:${p.at.slice(0, 16)}`,
      });
      this.log.warn(`supplier topups resume gave up after ${p.attempt} attempts`);
      return { skipped: 'gave_up' as const };
    }
    this.log.log(`supplier topups resuming (attempt ${p.attempt + 1}, started ${p.at})`);
    return this.run('resume', p.actorId, p.attempt + 1);
  }

  /** زر المالك ضُغط بعد آخر تشغيل انتهى (تشغيل قُطع قبل أن تُكتب علامة الاستئناف). */
  private async pressedNotFinished(): Promise<Pending | null> {
    const last = await this.prisma.systemSetting.findUnique({ where: { key: TOPUPS_KEY } });
    const at = (last?.value as { at?: string } | null)?.at;
    const press = await this.prisma.auditLog.findFirst({
      where: { action: 'providers.supplier_topups.start', ...(at && { createdAt: { gt: new Date(at) } }) },
      orderBy: { createdAt: 'desc' },
      select: { userId: true, createdAt: true },
    });
    return press ? { at: press.createdAt.toISOString(), source: 'manual', actorId: press.userId, attempt: 0 } : null;
  }

  private async markPending(p: Pending) {
    const value = p as unknown as Prisma.InputJsonValue;
    await this.prisma.systemSetting.upsert({
      where: { key: TOPUPS_PENDING_KEY },
      create: { key: TOPUPS_PENDING_KEY, group: 'providers', value, description: 'استيراد الشحن: تشغيل بدأ ولم ينتهِ (للاستئناف)' },
      update: { value },
    });
  }

  // ─── القفل ───

  /** تصدير أسعار الشراء يقرأ المورّدين أنفسهم: لا يعمل الاثنان معًا (حدّ القراءة مشترك). */
  private async exportRunning() {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: PRICE_EXPORT_KEY } });
    const v = row?.value as { state?: string; heartbeatAt?: string } | null;
    return v?.state === 'running' && !!v.heartbeatAt && Date.now() - Date.parse(v.heartbeatAt) < EXPORT_STALE_MS;
  }

  private async lock(): Promise<string | null> {
    const token = randomUUID();
    const rows = await this.prisma.$queryRaw<Array<{ key: string }>>`
      INSERT INTO system_settings (key, value, "group", description, "isPublic", "updatedAt")
      VALUES (${TOPUPS_LOCK_KEY}, jsonb_build_object('by', ${token}::text, 'at', now()), 'providers', 'قفل استيراد الشحن من المورّدين', false, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now()
      WHERE system_settings."updatedAt" < now() - make_interval(mins => ${LOCK_STALE_MIN}::int)
      RETURNING key`;
    return rows.length ? token : null;
  }

  private async touch(token: string) {
    await this.prisma.$executeRaw`
      UPDATE system_settings SET "updatedAt" = now() WHERE key = ${TOPUPS_LOCK_KEY} AND value->>'by' = ${token}`;
  }

  private async unlock(token: string) {
    await this.prisma.$executeRaw`DELETE FROM system_settings WHERE key = ${TOPUPS_LOCK_KEY} AND value->>'by' = ${token}`;
  }

  // ─── التشغيل ───

  private async sync(source: string, actorId: string | null, token: string, attempt = 0): Promise<TopupsSummary> {
    const startedAt = new Date();
    await this.markPending({ at: startedAt.toISOString(), source, actorId, attempt });
    const crawlId = randomUUID();
    const previous = (await this.prisma.systemSetting.findUnique({ where: { key: TOPUPS_KEY } }))?.value as unknown as TopupsSummary | null;
    const s: TopupsSummary = {
      at: startedAt.toISOString(), finishedAt: null, source, crawlId, suppliers: {}, groups: 0, created: 0, merged: 0, linksAdded: 0,
      existing: 0, deletedKept: 0, excluded: {}, hidden: 0, shown: 0, linksDisabled: 0, linksEnabled: 0, raised: 0, stopped: 0, jumps: 0,
      resumed: 0, failed: 0, errors: [],
    };

    const found: Found[] = [];
    for (const code of ['bulkepin', 'fazercards'] as const) {
      const p = await this.prisma.provider.findFirst({ where: { code }, select: { id: true, isActive: true } });
      if (!p || !p.isActive) {
        s.suppliers[code] = { state: 'skipped', offers: 0, complete: false, goneApplied: false, reason: p ? 'المورّد موقوف' : 'غير مربوط' };
        continue;
      }
      // قراءة متتالية: مورّد ثم الآخر، لا معًا
      const r = await this.crawl(code, p.id, crawlId, token, s.errors);
      const prev = previous?.suppliers?.[code];
      // آخر قراءة كاملة (لا تُنسى بعد قراءة ناقصة): المرجع الذي تُقاس عليه نسبة 80%
      const prevCount = prev?.lastComplete ?? (prev && prev.state === 'done' && prev.complete ? prev.offers : null);
      r.lastComplete = r.complete ? r.offers : prevCount ?? undefined;
      r.goneApplied = goneAllowed(r.complete, prevCount, r.offers);
      s.suppliers[code] = r;
      found.push({ id: p.id, code });
      await this.touch(token);
    }
    if (!found.length) {
      s.finishedAt = new Date().toISOString();
      await this.save(s);
      await this.clearPending();
      return s;
    }

    // العروض التي اختفت (قراءة كاملة يُعتمد عليها فقط)
    for (const f of found) {
      if (!s.suppliers[f.code]?.goneApplied) continue;
      await this.prisma.$executeRaw`
        UPDATE supplier_offers SET "goneAt" = now()
        WHERE "providerId" = ${f.id}::uuid AND "crawlId" <> ${crawlId}::uuid AND "goneAt" IS NULL`;
    }

    await this.importGroups(found, crawlId, s, token);
    await this.applyGone(found, crawlId, startedAt, s);
    await this.followPrices(found, crawlId, s);

    s.finishedAt = new Date().toISOString();
    s.errors = s.errors.slice(0, 30);
    await this.save(s);
    await this.clearPending();
    await this.prisma.auditLog.create({
      data: { userId: actorId, action: 'providers.supplier_topups', entityType: 'Provider', after: s as unknown as Prisma.InputJsonValue },
    });
    await this.notify(s);
    this.log.log(`supplier topups ${JSON.stringify(s).slice(0, 4000)}`);
    return s;
  }

  private async clearPending() {
    await this.prisma.systemSetting.deleteMany({ where: { key: TOPUPS_PENDING_KEY } });
  }

  private async save(s: TopupsSummary) {
    const value = s as unknown as Prisma.InputJsonValue;
    await this.prisma.systemSetting.upsert({
      where: { key: TOPUPS_KEY },
      create: { key: TOPUPS_KEY, group: 'providers', value, description: 'كل منتجات الشحن من المورّدين: آخر تشغيل' },
      update: { value },
    });
  }

  // ─── القراءة ───

  /** يقرأ عروض الشحن عند مورّد واحد ويكتبها في اللقطة فئةً فئة. لا يرمي: الفشل يجعل القراءة ناقصة. */
  private async crawl(code: TopupSupplier, providerId: string, crawlId: string, token: string, errors: string[]): Promise<SupplierRun> {
    const run: SupplierRun = { state: 'done', offers: 0, complete: true, goneApplied: false };
    const write = async (rows: SnapRow[]) => {
      run.offers += rows.length;
      for (const c of chunks(rows, SNAPSHOT_CHUNK)) await this.upsertSnapshot(providerId, crawlId, c);
    };
    try {
      const { adapter, creds } = await this.registry.credentialsFor(providerId);
      if (code === 'bulkepin') {
        if (!(adapter instanceof BulkEpinAdapter)) throw new Error('محوّل المورّد غير معروف');
        let read = 0;
        for (let offset = 0; offset < BE_MAX_PRODUCTS; offset += BE_PAGE) {
          const page = await withRetry(() => adapter.readProducts(creds, 'topups', offset, BE_PAGE), 3, BE_RETRY_WAIT_MS);
          for (const product of page.items) {
            await pause(this.bulkEpinPaceMs);
            try {
              const cat = await withRetry(() => adapter.topupCategory(creds, product), 3, BE_RETRY_WAIT_MS);
              if (!cat) continue;
              await write(cat.offers.map((o) => snapRow(`topups:${cat.categoryId}:${o.offerId}`, cat.categoryId, o.offerId, cat.categoryName, o.name, cat.region ?? null, {
                price: Number.isFinite(o.price) ? o.price : null, inStock: o.inStock, manual: o.manual, freeRange: o.freeRange, fields: o.fields,
              })));
            } catch (e) {
              run.complete = false;
              errors.push(`${LABEL[code]} ${errText(e)}`);
            }
            if (++read % 20 === 0) await this.touch(token);
          }
          if (page.items.length < BE_PAGE || offset + BE_PAGE >= page.total) break;
          if (offset + BE_PAGE >= BE_MAX_PRODUCTS) run.complete = false;
        }
      } else {
        if (!(adapter instanceof FazerCardsAdapter)) throw new Error('محوّل المورّد غير معروف');
        const categories = await withRetry(() => adapter.listCategories(creds, 'tu', true));
        if (categories.length > FZ_MAX_CATEGORIES) run.complete = false;
        let read = 0;
        for (const c of categories.slice(0, FZ_MAX_CATEGORIES)) {
          await pause(this.fazerGapMs);
          try {
            const r = await withRetry(() => adapter.readOffers(creds, 'tu', c.id));
            const fields: TopupField[] = r.fields.map((f) => ({
              key: f.key, ...(f.label && { label: f.label }), ...(f.type && { type: f.type }), required: f.required ?? true,
              ...(f.options?.length && { options: f.options }),
            }));
            const cat = catalogOffersOf(c, r);
            await write(r.offers.map((o, i) => snapRow(cat[i].sku, c.id, o.id, r.name || c.name, o.name, r.region ?? c.region ?? null, {
              price: Number.isFinite(o.price) && o.price > 0 ? o.price : null, inStock: cat[i].inStock && Number.isFinite(o.price) && o.price > 0,
              manual: !!o.manual, freeRange: !!o.freeRange, fields,
            })));
          } catch (e) {
            run.complete = false;
            errors.push(`${LABEL[code]} ${errText(e)}`);
          }
          if (++read % 20 === 0) await this.touch(token);
        }
      }
    } catch (e) {
      run.state = run.offers ? 'done' : 'failed';
      run.complete = false;
      run.reason = errText(e);
      errors.push(`${LABEL[code]} ${run.reason}`);
    }
    this.log.log(`supplier topups crawl ${code} ${JSON.stringify(run)}`);
    return run;
  }

  /** يكتب صفوف اللقطة أو يحدّثها (العرض نفسه = صف واحد لكل مورّد). */
  private async upsertSnapshot(providerId: string, crawlId: string, rows: SnapRow[]) {
    if (!rows.length) return;
    await this.prisma.$executeRaw`
      INSERT INTO supplier_offers (id, "providerId", "providerSku", kind, "groupKey", "categoryName", name, region, price, "inStock", fields,
        "excludeReason", "crawlId", "firstSeenAt", "lastSeenAt", "goneAt")
      SELECT gen_random_uuid(), ${providerId}::uuid, v.sku, 'topup', v.gk, v.cat, v.name, v.region, v.price, v.stock, v.fields::jsonb,
        v.reason, ${crawlId}::uuid, now(), now(), NULL
      FROM unnest(
        ${rows.map((r) => r.providerSku)}::text[], ${rows.map((r) => r.groupKey)}::text[], ${rows.map((r) => r.categoryName)}::text[],
        ${rows.map((r) => r.name)}::text[], ${rows.map((r) => r.region)}::text[], ${rows.map((r) => r.price)}::numeric[],
        ${rows.map((r) => r.inStock)}::boolean[], ${rows.map((r) => JSON.stringify(r.fields))}::text[], ${rows.map((r) => r.excludeReason)}::text[]
      ) AS v(sku, gk, cat, name, region, price, stock, fields, reason)
      ON CONFLICT ("providerId", "providerSku") DO UPDATE SET
        "groupKey" = EXCLUDED."groupKey", "categoryName" = EXCLUDED."categoryName", name = EXCLUDED.name, region = EXCLUDED.region,
        price = EXCLUDED.price, "inStock" = EXCLUDED."inStock", fields = EXCLUDED.fields, "excludeReason" = EXCLUDED."excludeReason",
        "crawlId" = EXCLUDED."crawlId", "lastSeenAt" = now(), "goneAt" = NULL`;
  }

  // ─── الإضافة والدمج ───

  private async importGroups(found: Found[], crawlId: string, s: TopupsSummary, token: string) {
    const supplierIds = new Set(found.map((f) => f.id));
    const codeOf = new Map(found.map((f) => [f.id, f.code]));
    const ctx = await this.planContext([...supplierIds]);
    const category = await this.prisma.category.findUnique({ where: { slug: 'games' }, select: { id: true } });
    if (!category) {
      s.errors.push('تصنيف الألعاب (games) غير موجود');
      return;
    }
    const games = await this.gameSignatures();
    const gameIds = new Map<string, GameRef>();
    const [rates, steps] = await Promise.all([usdRatesOf(this.prisma, ['MRU']), currencyStepsOf(this.prisma, ['MRU'])]);
    const mruStep = stepFor('MRU', steps);

    let last = '';
    for (;;) {
      const keys = (await this.prisma.$queryRaw<Array<{ groupKey: string }>>`
        SELECT DISTINCT "groupKey" FROM supplier_offers
        WHERE "crawlId" = ${crawlId}::uuid AND "groupKey" > ${last}
        ORDER BY "groupKey" LIMIT ${GROUP_PAGE}`).map((r) => r.groupKey);
      if (!keys.length) break;
      last = keys[keys.length - 1];
      const rows = await this.prisma.supplierOffer.findMany({
        where: { groupKey: { in: keys }, goneAt: null, providerId: { in: [...supplierIds] } },
        orderBy: [{ groupKey: 'asc' }, { providerSku: 'asc' }],
      });
      const groups = new Map<string, SnapshotOffer[]>();
      for (const r of rows) {
        const o = toSnapshot(r, codeOf.get(r.providerId)!);
        if (!o) continue;
        const list = groups.get(o.groupKey) ?? [];
        list.push(o);
        groups.set(o.groupKey, list);
      }
      const creates: Array<Extract<GroupPlan, { kind: 'create' }>> = [];
      const additions: Array<{ productId: string; merge: boolean; links: Array<{ providerId: string; providerSku: string; cost: number }> }> = [];
      const owners: Array<{ productId: string; rows: Array<{ providerId: string; providerSku: string }> }> = [];
      for (const list of [...groups.values()].flatMap(splitGroup)) {
        s.groups++;
        const plan = planGroup(list, ctx, supplierIds);
        switch (plan.kind) {
          case 'excluded': {
            const reason = plan.reasons[0];
            if (reason) s.excluded[reason] = (s.excluded[reason] ?? 0) + 1;
            break;
          }
          case 'deleted':
            s.deletedKept++;
            break;
          case 'existing':
          case 'merge':
            if (plan.kind === 'merge') s.merged++;
            else s.existing++;
            owners.push({ productId: plan.productId, rows: list });
            if (plan.addLinks.length) additions.push({ productId: plan.productId, merge: plan.kind === 'merge', links: plan.addLinks });
            break;
          case 'create': {
            const mru = mruPrice(plan.sell, rates.get('MRU'), mruStep);
            if (mru !== null && mru <= 0) break;
            creates.push(plan);
            break;
          }
        }
      }

      for (const c of chunks(creates, CREATE_CHUNK)) {
        const made = await this.createProducts(c, category.id, games, gameIds, s);
        for (const [i, id] of made) {
          const plan = c[i];
          ctx.bfSkus.set(plan.sku, { id, deleted: false });
          ctx.productProviders.set(id, new Set(plan.links.map((l) => l.providerId)));
          ctx.productSchemas.set(id, schemaFields(inputSchemaOf(plan.fields)));
          for (const l of plan.links) ctx.linked.set(`${l.providerId}|${l.providerSku}`, id);
          owners.push({ productId: id, rows: plan.links.map((l) => ({ providerId: l.providerId, providerSku: l.providerSku })) });
        }
        await pause(this.chunkPauseMs);
      }
      for (const a of additions) s.linksAdded += await this.addLinks(a.productId, a.links, ctx, a.merge);
      await this.setOwners(owners);
      await this.touch(token);
    }
  }

  /** ما يحتاجه المخطِّط من قاعدة البيانات (مرة لكل تشغيل). */
  private async planContext(supplierIds: string[]): Promise<Ctx> {
    const links = await this.prisma.productProvider.findMany({
      where: { providerId: { in: supplierIds } },
      select: { providerId: true, providerSku: true, productId: true, product: { select: { deletedAt: true } } },
    });
    const linked = new Map<string, string>();
    const deleted = new Set<string>();
    for (const l of links) {
      linked.set(`${l.providerId}|${l.providerSku}`, l.productId);
      if (l.product.deletedAt) deleted.add(l.productId);
    }
    const bf = await this.prisma.product.findMany({ where: { sku: { startsWith: TOPUP_SKU_PREFIX } }, select: { id: true, sku: true, deletedAt: true } });
    const bfSkus = new Map(bf.map((p) => [p.sku, { id: p.id, deleted: !!p.deletedAt }]));
    for (const p of bf) if (p.deletedAt) deleted.add(p.id);
    const productProviders = new Map<string, Set<string>>();
    const ids = [...new Set([...links.map((l) => l.productId), ...bf.map((p) => p.id)])];
    const productSchemas = new Map<string, SchemaField[]>();
    const unlinked = new Map<string, Set<string>>();
    for (const c of chunks(ids, 5000)) {
      const rows = await this.prisma.productProvider.findMany({ where: { productId: { in: c } }, select: { productId: true, providerId: true } });
      for (const r of rows) {
        const set = productProviders.get(r.productId) ?? new Set<string>();
        set.add(r.providerId);
        productProviders.set(r.productId, set);
      }
      const products = await this.prisma.product.findMany({
        where: { id: { in: c } }, select: { id: true, metadata: true, game: { select: { inputSchema: true } } },
      });
      for (const p of products) {
        productSchemas.set(p.id, schemaFields(p.game?.inputSchema));
        const removed = unlinkedOf(p.metadata);
        if (removed.size) unlinked.set(p.id, removed);
      }
    }
    // مرشحو الدمج: شحن مباشر نبيعه عبر GamesDrop (رابط مفعّل، تسليم آلي)
    const candidates = new Map<string, MergeCandidate[]>();
    const gd = await this.prisma.product.findMany({
      where: {
        deletedAt: null, delivery: DeliveryMode.AUTO_PROVIDER, type: ProductType.GAME_TOPUP, NOT: { sku: { startsWith: TOPUP_SKU_PREFIX } },
        providers: { some: { isActive: true, provider: { code: 'gamesdrop' } } },
      },
      select: { id: true, nameEn: true, metadata: true, game: { select: { inputSchema: true } }, providers: { select: { providerId: true } } },
    });
    for (const p of gd) {
      const tokens = nameTokens(p.nameEn, [], 'ours');
      if (!tokens.numbers.length) continue;
      const key = tokens.numbers.join(' ');
      const list = candidates.get(key) ?? [];
      const schema = schemaFields(p.game?.inputSchema);
      list.push({ id: p.id, tokens, schema, providers: new Set(p.providers.map((x) => x.providerId)) });
      candidates.set(key, list);
      productSchemas.set(p.id, schema);
      const removed = unlinkedOf(p.metadata);
      if (removed.size) unlinked.set(p.id, removed);
    }
    return { linked, deleted, bfSkus, productProviders, productSchemas, unlinked, candidates, claimed: new Set() };
  }

  /** توقيع حقول ألعاب sup- و bf- الموجودة (المحذوفة null: لا تُستعمل). */
  private async gameSignatures() {
    const rows = await this.prisma.game.findMany({
      where: { OR: [{ slug: { startsWith: 'sup-' } }, { slug: { startsWith: 'bf-' } }] },
      select: { slug: true, inputSchema: true, deletedAt: true },
    });
    return new Map<string, string | null>(rows.map((g) => [g.slug, g.deletedAt ? null : schemaSignature(g.inputSchema)]));
  }

  /** لعبة المجموعة: تُستعمل الموجودة بالحقول نفسها، وإلا تُنشأ (مرة) بحقول العرض. */
  private async ensureGame(plan: Extract<GroupPlan, { kind: 'create' }>, categoryId: string, games: Map<string, string | null>, ids: Map<string, GameRef>) {
    const spec = gameSpec(plan.category, plan.categoryName);
    const schema = inputSchemaOf(plan.fields);
    const sig = schemaSignature(schema);
    const slug = gameSlugFor(spec, sig, games);
    const known = ids.get(slug);
    if (known) return { ...known, spec };
    const existing = await this.prisma.game.findUnique({ where: { slug }, select: { id: true, logoUrl: true } });
    const game = existing ?? await this.prisma.game.upsert({
      where: { slug },
      create: {
        slug, nameAr: spec.nameAr, nameEn: spec.nameEn, categoryId, isActive: !requiresSecretLogin(schema), sortOrder: 600,
        ...(spec.artSlug && { logoUrl: artUrl(spec.artSlug) }),
        inputSchema: schema as unknown as Prisma.InputJsonValue,
      },
      update: {},
      select: { id: true, logoUrl: true },
    });
    games.set(slug, existing ? games.get(slug) ?? sig : sig);
    ids.set(slug, { id: game.id, logoUrl: game.logoUrl });
    return { id: game.id, logoUrl: game.logoUrl, spec };
  }

  /**
   * ينشئ منتجات دفعة واحدة (حتى 50) في معاملة واحدة مع روابطها. إن فشلت المعاملة (رابط أخذه غيره في الأثناء
   * مثلًا) يُعاد كل منتج وحده، فلا يُسقط منتج واحد الدفعة كلها. يعيد [موضعه في الدفعة، معرّفه].
   */
  private async createProducts(
    plans: Array<Extract<GroupPlan, { kind: 'create' }>>, categoryId: string, games: Map<string, string | null>, ids: Map<string, GameRef>,
    s: TopupsSummary,
  ): Promise<Array<[number, string]>> {
    const at = new Date().toISOString();
    const data: Array<{ index: number; input: Prisma.ProductCreateInput }> = [];
    for (let i = 0; i < plans.length; i++) {
      const plan = plans[i];
      try {
        const { id: gameId, logoUrl, spec } = await this.ensureGame(plan, categoryId, games, ids);
        const names = topupNames(spec, plan.categoryName, plan.name);
        // قاعدة المالك: عرض يطلب كلمة مرور أو رمز دخول يُضاف مخفيًا بعلامة ownerHidden، فلا تُظهره المزامنة ولا وضع التجربة
        const hidden = requiresSecretLogin(inputSchemaOf(plan.fields));
        data.push({
          index: i,
          input: {
            sku: plan.sku, nameAr: names.nameAr, nameEn: names.nameEn, type: ProductType.GAME_TOPUP,
            category: { connect: { id: categoryId } }, game: { connect: { id: gameId } },
            // صورة المنتج: بطاقة العلامة إن عُرفت، وإلا شعار اللعبة (أيقونة المتجر الرسمية التي أضافها ترحيل الصور)
            imageUrl: spec.artSlug ? artUrl(spec.artSlug) : logoUrl ?? null, currency: 'USD',
            // شحنة واحدة لكل بند: المورّدان يرفضان الكمية الأكبر في الشحن المباشر
            maxPerOrder: 1, etaMinutes: 5, delivery: DeliveryMode.AUTO_PROVIDER, costPrice: plan.cost, sellPrice: plan.sell,
            isActive: !hidden, selfDelivery: false,
            metadata: {
              [TOPUP_META]: { group: groupKeyOf(plan.category, plan.offer), category: plan.category, offer: plan.offer, at },
              ...(hidden && { [OWNER_HIDDEN]: true }),
            },
            providers: {
              create: plan.links.map((l) => ({
                provider: { connect: { id: l.providerId } }, providerSku: l.providerSku, providerCost: l.providerCost, priority: l.priority, isActive: true,
              })),
            },
          },
        });
      } catch (e) {
        s.failed++;
        s.errors.push(`game ${plan.categoryName}: ${errText(e)}`);
      }
    }
    const made: Array<[number, string]> = [];
    try {
      const rows = await this.prisma.$transaction(
        (tx) => Promise.all(data.map((d) => tx.product.create({ data: d.input, select: { id: true } }))),
        { timeout: 60_000 },
      );
      rows.forEach((r, j) => made.push([data[j].index, r.id]));
    } catch {
      for (const d of data) {
        try {
          const r = await this.prisma.product.create({ data: d.input, select: { id: true } });
          made.push([d.index, r.id]);
        } catch (e) {
          s.failed++;
          s.errors.push(`${plans[d.index].sku}: ${errText(e)}`);
        }
      }
    }
    s.created += made.length;
    return made;
  }

  /**
   * يضيف روابط المورّدين إلى منتج موجود (مدموج مع GamesDrop أو منتجنا نفسه): لا يغيّر سعر بيعه ولا تكلفته؛ حدّ
   * الشراء = maxCost تحت أقل سعر بيع له، ولا رابط لمورّد سعره يبلغ سعر البيع. الأولوية بعد روابطه الحالية.
   */
  private async addLinks(productId: string, links: Array<{ providerId: string; providerSku: string; cost: number }>, ctx: Ctx, merge: boolean) {
    const p = await this.prisma.product.findFirst({
      where: { id: productId, deletedAt: null },
      select: {
        sellPrice: true, discountPercent: true, prices: { where: { isActive: true }, select: { currencyCode: true, sellPrice: true } },
        providers: { select: { priority: true } },
      },
    });
    if (!p) return 0;
    const codes = p.prices.map((x) => x.currencyCode);
    const rates = await usdRatesOf(this.prisma, codes);
    const sellUsd = lowestSellUsd({
      sellPrice: Number(p.sellPrice), discountPercent: p.discountPercent,
      fixed: p.prices.map((x, i) => ({ id: String(i), currencyCode: x.currencyCode, sellPrice: Number(x.sellPrice) })),
    }, rates);
    let priority = p.providers.length ? Math.max(...p.providers.map((x) => x.priority)) + 1 : 0;
    let added = 0;
    for (const l of links) {
      const cap = linkCap(l.cost, sellUsd);
      if (cap === null) continue;
      try {
        await this.prisma.productProvider.create({
          data: { productId, providerId: l.providerId, providerSku: l.providerSku, providerCost: cap, priority: priority++, isActive: true },
        });
        ctx.linked.set(`${l.providerId}|${l.providerSku}`, productId);
        const set = ctx.productProviders.get(productId) ?? new Set<string>();
        set.add(l.providerId);
        ctx.productProviders.set(productId, set);
        added++;
      } catch (e) {
        // رابط أخذه غيره في الأثناء (القيود الفريدة): لا شيء
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }
    if (added && merge) {
      await this.prisma.auditLog.create({
        data: { userId: null, action: 'providers.supplier_topups.merge', entityType: 'Product', entityId: productId, after: { links } as Prisma.InputJsonValue },
      });
    }
    return added;
  }

  /** يكتب في اللقطة المنتج الذي تخصّه كل مجموعة (للإحصاء ولمتابعة الأسعار). */
  private async setOwners(owners: Array<{ productId: string; rows: Array<{ providerId: string; providerSku: string }> }>) {
    const pairs = owners.flatMap((o) => o.rows.map((r) => ({ productId: o.productId, providerId: r.providerId, sku: r.providerSku })));
    for (const c of chunks(pairs, SQL_CHUNK)) {
      await this.prisma.$executeRaw`
        UPDATE supplier_offers so SET "productId" = v.pid
        FROM unnest(${c.map((x) => x.productId)}::uuid[], ${c.map((x) => x.providerId)}::uuid[], ${c.map((x) => x.sku)}::text[]) AS v(pid, prov, sku)
        WHERE so."providerId" = v.prov AND so."providerSku" = v.sku AND so."productId" IS DISTINCT FROM v.pid`;
    }
  }

  // ─── الاختفاء والعودة ───

  private async applyGone(found: Found[], crawlId: string, startedAt: Date, s: TopupsSummary) {
    const ids = found.map((f) => f.id);
    const allowed = new Set(found.filter((f) => s.suppliers[f.code]?.goneApplied).map((f) => f.id));
    // روابط المورّدين التي في اللقطة: قُرئت الآن، أو اختفت في هذا التشغيل
    const rows = await this.prisma.$queryRaw<Array<{ productId: string; seen: boolean; gone: boolean; reason: string | null; providerId: string; providerSku: string }>>`
      SELECT pp."productId", so."crawlId" = ${crawlId}::uuid AS seen, (so."goneAt" IS NOT NULL AND so."goneAt" >= ${startedAt}) AS gone,
        so."excludeReason" AS reason, pp."providerId", pp."providerSku"
      FROM product_providers pp
      JOIN supplier_offers so ON so."providerId" = pp."providerId" AND so."providerSku" = pp."providerSku"
      JOIN products p ON p.id = pp."productId"
      WHERE pp."providerId" = ANY(${ids}::uuid[]) AND p."deletedAt" IS NULL`;
    const state = new Map<string, GoneLink['seen']>();
    for (const r of rows) {
      // عرض قُرئ الآن وصار ممنوعًا (يدوي، مبلغ حر، موريتانيا، كلمة مستبعدة): يُوقف رابطه ولا يُعاد
      const blocked = r.seen && r.reason !== null && BLOCKING_REASONS.has(r.reason as ExcludeReason);
      state.set(`${r.providerId}|${r.providerSku}`, blocked ? 'blocked' : r.seen ? 'seen' : r.gone && allowed.has(r.providerId) ? 'gone' : 'unknown');
    }
    const productIds = [...new Set(rows.map((r) => r.productId))];
    const decisions = { disable: 0, block: 0, enable: 0, hide: 0, show: 0 };
    for (const c of chunks(productIds, SQL_CHUNK)) {
      const products = await this.prisma.product.findMany({
        where: { id: { in: c }, deletedAt: null },
        select: { id: true, isActive: true, metadata: true, providers: { select: { id: true, providerId: true, providerSku: true, isActive: true } } },
      });
      const list: GoneProduct[] = products.map((p) => ({
        id: p.id, isActive: p.isActive, metadata: p.metadata,
        links: p.providers.map((l) => ({ ...l, seen: state.get(`${l.providerId}|${l.providerSku}`) ?? 'unknown' })),
      }));
      const d = goneDecisions(list);
      decisions.disable += await this.disableLinks(d.disable);
      decisions.block += await this.blockLinks(d.block);
      decisions.enable += await this.enableLinks(d.enable);
      decisions.hide += await this.hideGone(d.hide);
      decisions.show += await this.showBack(d.show);
      await this.markBackLocked(d.backLocked);
    }
    s.linksDisabled = decisions.disable + decisions.block;
    s.linksEnabled = decisions.enable;
    s.hidden = decisions.hide;
    s.shown = decisions.show;
  }

  /** يوقف روابط صار عرضها ممنوعًا، ويمحو علامة «اختفى» عنها فلا يعيدها شيء آليًا. */
  private async blockLinks(links: Array<{ linkId: string; productId: string; providerId: string }>) {
    let n = 0;
    for (const c of chunks(links, SQL_CHUNK)) {
      n += await this.prisma.$transaction(async (tx) => {
        const done = await tx.$executeRaw`
          UPDATE product_providers SET "isActive" = false, "updatedAt" = now()
          WHERE id = ANY(${c.map((x) => x.linkId)}::uuid[]) AND "isActive" = true`;
        await tx.$executeRaw`
          UPDATE products p SET metadata = jsonb_set(p.metadata, ${[LINK_GONE_KEY]}::text[], (p.metadata->${LINK_GONE_KEY}::text) - v.keys),
            "updatedAt" = now()
          FROM (
            SELECT t.pid, array_agg(t.prov::text) AS keys
            FROM unnest(${c.map((x) => x.productId)}::uuid[], ${c.map((x) => x.providerId)}::uuid[]) AS t(pid, prov)
            GROUP BY t.pid
          ) v
          WHERE p.id = v.pid AND jsonb_typeof(p.metadata->${LINK_GONE_KEY}::text) = 'object'`;
        return done;
      }, { timeout: 60_000 });
    }
    return n;
  }

  /** يوقف روابط اختفى عرضها ويعلّمها (العلامة أولًا في المعاملة نفسها: رابط موقوف بلا علامة = أوقفه المالك). */
  private async disableLinks(links: Array<{ linkId: string; productId: string; providerId: string; providerSku: string }>) {
    let n = 0;
    for (const c of chunks(links, SQL_CHUNK)) {
      n += await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          UPDATE products p SET metadata = COALESCE(p.metadata, '{}'::jsonb)
            || jsonb_build_object(${LINK_GONE_KEY}::text, COALESCE(p.metadata->${LINK_GONE_KEY}::text, '{}'::jsonb) || v.obj), "updatedAt" = now()
          FROM (
            SELECT t.pid, jsonb_object_agg(t.prov::text, jsonb_build_object('at', now(), 'sku', t.sku)) AS obj
            FROM unnest(${c.map((x) => x.productId)}::uuid[], ${c.map((x) => x.providerId)}::uuid[], ${c.map((x) => x.providerSku)}::text[]) AS t(pid, prov, sku)
            GROUP BY t.pid
          ) v
          WHERE p.id = v.pid AND p."deletedAt" IS NULL`;
        return tx.$executeRaw`
          UPDATE product_providers SET "isActive" = false, "updatedAt" = now()
          WHERE id = ANY(${c.map((x) => x.linkId)}::uuid[]) AND "isActive" = true`;
      }, { timeout: 60_000 });
    }
    return n;
  }

  /** يعيد روابط أوقفناها نحن (عليها العلامة) وعاد عرضها، ويرفع العلامة. ما أوقفه المالك لا يُلمس. */
  private async enableLinks(links: Array<{ linkId: string; productId: string; providerId: string }>) {
    let n = 0;
    for (const c of chunks(links, SQL_CHUNK)) {
      n += await this.prisma.$transaction(async (tx) => {
        const done = await tx.$executeRaw`
          UPDATE product_providers pp SET "isActive" = true, "updatedAt" = now()
          FROM products p
          WHERE pp.id = ANY(${c.map((x) => x.linkId)}::uuid[]) AND pp."isActive" = false AND p.id = pp."productId"
            AND COALESCE(p.metadata->${LINK_GONE_KEY}::text, '{}'::jsonb) ? pp."providerId"::text`;
        await tx.$executeRaw`
          UPDATE products p SET metadata = jsonb_set(p.metadata, ${[LINK_GONE_KEY]}::text[], (p.metadata->${LINK_GONE_KEY}::text) - v.keys),
            "updatedAt" = now()
          FROM (
            SELECT t.pid, array_agg(t.prov::text) AS keys
            FROM unnest(${c.map((x) => x.productId)}::uuid[], ${c.map((x) => x.providerId)}::uuid[]) AS t(pid, prov)
            GROUP BY t.pid
          ) v
          WHERE p.id = v.pid AND p.metadata ? ${LINK_GONE_KEY}::text`;
        return done;
      }, { timeout: 60_000 });
    }
    return n;
  }

  /** يخفي منتجًا لم يبقَ له رابط مفعّل (محروس بالصف الحالي): لا يُعلَّم ما أخفاه المالك. */
  private async hideGone(ids: string[]) {
    let n = 0;
    const info = JSON.stringify({ at: new Date().toISOString() });
    for (const c of chunks(ids, SQL_CHUNK)) {
      n += await this.prisma.$executeRaw`
        UPDATE products p SET "isActive" = false,
          metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object(${GONE_FLAG}::text, ${info}::jsonb), "updatedAt" = now()
        WHERE p.id = ANY(${c}::uuid[]) AND p."deletedAt" IS NULL
          AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? ${GONE_FLAG}::text)
          AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? 'ownerHidden')
          AND (p."isActive" = true OR COALESCE(p.metadata, '{}'::jsonb) ?| ${STOP_SQL})
          AND NOT EXISTS (SELECT 1 FROM product_providers pp WHERE pp."productId" = p.id AND pp."isActive" = true)`;
    }
    return n;
  }

  /** يرفع supplierGone عمّا عاد له رابط، ويُظهره إن لم تبقَ علامة إيقاف أخرى. لا يُظهر مخفيًا بيد المالك ولا مجمّد السعر. */
  private async showBack(ids: string[]) {
    let n = 0;
    for (const c of chunks(ids, SQL_CHUNK)) {
      n += await this.prisma.$executeRaw`
        UPDATE products p SET metadata = p.metadata - ${GONE_FLAG}::text,
          "isActive" = NOT ((p.metadata - ${GONE_FLAG}::text) ?| ${STOP_SQL}), "updatedAt" = now()
        WHERE p.id = ANY(${c}::uuid[]) AND p."deletedAt" IS NULL AND p.metadata ? ${GONE_FLAG}::text
          AND NOT (p.metadata ? 'ownerHidden') AND NOT (p.metadata ? 'priceLocked')
          AND EXISTS (SELECT 1 FROM product_providers pp WHERE pp."productId" = p.id AND pp."isActive" = true)`;
    }
    return n;
  }

  /** سعره مجمّد: يبقى مخفيًا وتُكتب «عاد» في العلامة، فيقرّر المالك بإظهاره بيده. */
  private async markBackLocked(ids: string[]) {
    const at = new Date().toISOString();
    for (const c of chunks(ids, SQL_CHUNK)) {
      await this.prisma.$executeRaw`
        UPDATE products p SET metadata = jsonb_set(p.metadata, ${[GONE_FLAG, 'returnedAt']}::text[], to_jsonb(${at}::text)), "updatedAt" = now()
        WHERE p.id = ANY(${c}::uuid[]) AND jsonb_typeof(p.metadata->${GONE_FLAG}::text) = 'object'`;
    }
  }

  // ─── متابعة الأسعار ───

  /**
   * قاعدة المالك المشتركة (followDecision) على منتجات الاستيراد، بأرخص تكلفة مقروءة الآن بين روابطه المفعّلة
   * (من اللقطة، لا سؤال حي). ولمنتجات GamesDrop المدموجة: حدّ شراء روابط المورّدين الجديدين يُرفع فقط (سعرها
   * يتابعه فحص الأسعار اليومي).
   */
  private async followPrices(found: Found[], crawlId: string, s: TopupsSummary) {
    const ids = found.map((f) => f.id);
    const minMarginPercent = readSettings((await this.prisma.systemSetting.findUnique({ where: { key: PRICE_WATCH_KEY } }))?.value).minMarginPercent;
    let cursor: string | undefined;
    for (;;) {
      const products: PriceRow[] = await this.prisma.product.findMany({
        where: {
          deletedAt: null, providers: { some: { providerId: { in: ids } } },
          OR: [{ isActive: true }, { metadata: { path: ['lockedStop'], not: Prisma.AnyNull } }, { metadata: { path: ['priceJumpStop'], not: Prisma.AnyNull } }],
        },
        select: {
          id: true, sku: true, isActive: true, sellPrice: true, costPrice: true, discountPercent: true, metadata: true,
          prices: { where: { isActive: true }, select: { id: true, currencyCode: true, sellPrice: true } },
          providers: { select: { id: true, providerId: true, providerSku: true, providerCost: true, isActive: true } },
        },
        orderBy: { id: 'asc' },
        take: SQL_CHUNK,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      if (!products.length) break;
      cursor = products[products.length - 1].id;
      const skus = products.flatMap((p) => p.providers.filter((l) => ids.includes(l.providerId)).map((l) => l.providerSku));
      // ما قُرئ في هذا التشغيل فقط (متوفر أو لا)؛ ما لم يُقرأ لا يُحكم به
      const snap = await this.prisma.supplierOffer.findMany({
        where: { providerId: { in: ids }, providerSku: { in: skus }, crawlId },
        select: { providerId: true, providerSku: true, price: true, inStock: true },
      });
      const read = new Map<string, ReadOffer>(snap.map((x) => [`${x.providerId}|${x.providerSku}`, { inStock: x.inStock, price: x.price !== null ? Number(x.price) : null }]));
      const codes = [...new Set(products.flatMap((p) => p.prices.map((x) => x.currencyCode)))];
      const [rates, steps] = await Promise.all([usdRatesOf(this.prisma, codes), currencyStepsOf(this.prisma, codes)]);
      await this.followPage(products, read, new Set(ids), { rates, steps, minMarginPercent }, s);
      if (products.length < SQL_CHUNK) break;
    }
  }

  private async followPage(products: PriceRow[], read: Map<string, ReadOffer>, ids: Set<string>, ctx: FollowContext, s: TopupsSummary) {
    type Raise = { productId: string; from: number; sellPrice: number; cost: number; fixed: FollowDecision['fixed'] };
    const raises: Raise[] = [];
    const costs: Array<{ productId: string; cost: number }> = [];
    const limits: Array<{ linkId: string; providerCost: number }> = [];
    // حدود شراء تتبع رفعًا: لا تُكتب إلا إن كُتب الرفع نفسه
    const raiseLimits = new Map<string, Array<{ linkId: string; providerCost: number }>>();
    const stops: Array<{ productId: string; key: 'lockedStop' | 'priceJumpStop'; info: Record<string, unknown> }> = [];
    const resumes: string[] = [];
    const at = new Date().toISOString();
    for (const p of products) {
      const plan = followPlan({
        id: p.id, sku: p.sku, sellPrice: Number(p.sellPrice), costPrice: p.costPrice !== null ? Number(p.costPrice) : null,
        discountPercent: p.discountPercent, metadata: p.metadata,
        fixed: p.prices.map((x) => ({ id: x.id, currencyCode: x.currencyCode, sellPrice: Number(x.sellPrice) })),
        links: p.providers.map((l) => ({ ...l, providerCost: Number(l.providerCost) })),
      }, read, ids, ctx);
      if (plan.kind === 'skip') continue;
      if (plan.kind === 'caps') {
        limits.push(...plan.limits);
        continue;
      }
      const { decision: d, cost } = plan;
      const lastCost = p.costPrice !== null ? Number(p.costPrice) : null;
      if (d.action === 'raise') {
        raises.push({ productId: p.id, from: Number(p.sellPrice), sellPrice: d.sellPrice, cost, fixed: d.fixed });
        raiseLimits.set(p.id, plan.limits);
        if (d.reactivate && hasMetaKey(p.metadata, 'lockedStop')) resumes.push(p.id);
        continue;
      }
      if (d.action === 'jump_stop') {
        if (!hasMetaKey(p.metadata, 'priceJumpStop')) stops.push({ productId: p.id, key: 'priceJumpStop', info: { at, cost, lastCost, sellUsd: d.sellUsdBefore } });
        continue;
      }
      if (d.action === 'stop' && d.deactivate) stops.push({ productId: p.id, key: 'lockedStop', info: { at, cost, sellUsd: d.sellUsdBefore } });
      if (d.reactivate && hasMetaKey(p.metadata, 'lockedStop')) resumes.push(p.id);
      if (lastCost === null || Math.abs(cost - lastCost) > 1e-9) costs.push({ productId: p.id, cost });
      limits.push(...plan.limits);
    }

    const written = await this.writePrices(raises);
    s.raised += written.size;
    for (const id of written) limits.push(...(raiseLimits.get(id) ?? []));
    for (const st of stops) {
      const n = await this.setStop(st.productId, st.key, st.info);
      if (st.key === 'priceJumpStop') s.jumps += n;
      else s.stopped += n;
    }
    const resumable = resumes.filter((id) => !raises.some((r) => r.productId === id) || written.has(id));
    s.resumed += await this.clearStop(resumable, 'lockedStop');
    for (const c of chunks(costs, SQL_CHUNK)) {
      await this.prisma.$executeRaw`
        UPDATE products p SET "costPrice" = v.cost, "updatedAt" = now()
        FROM unnest(${c.map((r) => r.productId)}::uuid[], ${c.map((r) => r.cost)}::numeric[]) AS v(id, cost)
        WHERE p.id = v.id AND p."deletedAt" IS NULL`;
    }
    for (const c of chunks(limits, SQL_CHUNK)) {
      await this.prisma.$executeRaw`
        UPDATE product_providers pp SET "providerCost" = v.cost, "updatedAt" = now()
        FROM unnest(${c.map((r) => r.linkId)}::uuid[], ${c.map((r) => r.providerCost)}::numeric[]) AS v(id, cost)
        WHERE pp.id = v.id AND pp."providerCost" < v.cost`;
    }
  }

  /**
   * رفع الأسعار في معاملة واحدة للدفعة: السعر والتكلفة معًا، محروسًا بالسعر المقروء وعدم التجميد والحذف، ثم
   * الأسعار الثابتة للصفوف التي كُتبت فقط (كما في رصيد الدول: انقطاع في الوسط لا يضاعف الرفع).
   */
  private async writePrices(raises: Array<{ productId: string; from: number; sellPrice: number; cost: number; fixed: FollowDecision['fixed'] }>) {
    const done = new Set<string>();
    for (const chunk of chunks(raises, SQL_CHUNK)) {
      const ok = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE products p SET "sellPrice" = v.sell, "costPrice" = v.cost, "updatedAt" = now()
          FROM unnest(
            ${chunk.map((r) => r.productId)}::uuid[], ${chunk.map((r) => r.sellPrice)}::numeric[],
            ${chunk.map((r) => r.cost)}::numeric[], ${chunk.map((r) => r.from)}::numeric[]
          ) AS v(id, sell, cost, old)
          WHERE p.id = v.id AND p."sellPrice" = v.old AND p."deletedAt" IS NULL
            AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? 'priceLocked')
          RETURNING p.id`;
        const ok = new Set(rows.map((r) => r.id));
        const fixed = chunk.filter((r) => ok.has(r.productId)).flatMap((r) => r.fixed);
        if (fixed.length) {
          await tx.$executeRaw`
            UPDATE product_prices pp SET "sellPrice" = v.sell, "updatedAt" = now()
            FROM unnest(${fixed.map((f) => f.id)}::uuid[], ${fixed.map((f) => f.to)}::numeric[], ${fixed.map((f) => f.from)}::numeric[]) AS v(id, sell, old)
            WHERE pp.id = v.id AND pp."isActive" = true AND pp."sellPrice" = v.old`;
        }
        return ok;
      }, { timeout: 120_000 });
      for (const id of ok) done.add(id);
    }
    return done;
  }

  /** علامة إيقاف (التجميد أو قفزة السعر) على الصف الحالي؛ إيقاف التجميد فقط ما زال مجمّدًا. */
  private async setStop(productId: string, key: 'lockedStop' | 'priceJumpStop', info: Record<string, unknown>) {
    const guard = key === 'lockedStop' ? Prisma.sql`AND COALESCE(p.metadata, '{}'::jsonb) ? 'priceLocked'` : Prisma.empty;
    return this.prisma.$executeRaw`
      UPDATE products p SET "isActive" = false,
        metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object(${key}::text, ${JSON.stringify(info)}::jsonb), "updatedAt" = now()
      WHERE p.id = ${productId}::uuid AND p."deletedAt" IS NULL AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? ${key}::text) ${guard}`;
  }

  private async clearStop(ids: string[], key: 'lockedStop') {
    if (!ids.length) return 0;
    return this.prisma.$executeRaw`
      UPDATE products p SET metadata = p.metadata - ${key}::text,
        "isActive" = NOT ((p.metadata - ${key}::text) ?| ${STOP_SQL}) AND NOT (p.metadata ? 'ownerHidden'), "updatedAt" = now()
      WHERE p.id = ANY(${ids}::uuid[]) AND p."deletedAt" IS NULL AND p.metadata ? ${key}::text`;
  }

  /** تنبيه واحد لكل تشغيل غيّر شيئًا. */
  private async notify(s: TopupsSummary) {
    if (!s.created && !s.merged && !s.hidden && !s.jumps && !s.stopped) return;
    const parts = [
      s.created ? `أُضيف ${s.created} منتج شحن جديد بسعر أرخص مورّد + 10%، مربوطًا بـ Bulk Epin وFazerCards معًا.` : '',
      s.merged ? `رُبط ${s.merged} منتجًا نبيعه عبر GamesDrop بالعرض نفسه عندهما (لم يتغيّر سعره).` : '',
      s.hidden ? `أُخفي ${s.hidden} منتجًا لم يعد عند أي مورّد (يعود وحده إن عاد).` : '',
      s.jumps ? `توقف ${s.jumps} منتجًا قفزت تكلفته أكثر من 3 أضعاف وينتظرك.` : '',
      s.stopped ? `توقف ${s.stopped} منتجًا سعره مجمّد لأن التكلفة بلغته.` : '',
    ].filter(Boolean);
    await this.staff.notify({
      type: 'supplier.topups_import',
      priority: s.jumps || s.stopped ? 'HIGH' : 'NORMAL',
      title: 'كل منتجات الشحن من المورّدين',
      body: parts.join(' '),
      link: '/suppliers',
      dedupeKey: `supplier.topups_import:${s.at.slice(0, 10)}`,
      data: { created: s.created, merged: s.merged, hidden: s.hidden, jumps: s.jumps, stopped: s.stopped } as Prisma.InputJsonValue,
    });
  }
}

/** صف لقطة من عرض مقروء، مع سبب استبعاده الآن. */
function snapRow(
  providerSku: string, category: string, offer: string, categoryName: string, name: string, region: string | null,
  o: { price: number | null; inStock: boolean; manual: boolean; freeRange: boolean; fields: TopupField[] },
): SnapRow {
  return {
    providerSku, groupKey: groupKeyOf(category, offer), category, offer,
    categoryName: categoryName.slice(0, 200), name: name.slice(0, 200), region: region ? region.slice(0, 60) : null,
    price: o.price, inStock: o.inStock, fields: o.fields,
    excludeReason: excludeReason({ categoryName, name, region, price: o.price, inStock: o.inStock, manual: o.manual, freeRange: o.freeRange, fields: o.fields }),
  };
}

/** صف اللقطة من قاعدة البيانات ← SnapshotOffer، أو null لمعرّف لا يُفهم. */
function toSnapshot(
  r: { providerId: string; providerSku: string; groupKey: string; categoryName: string; name: string; region: string | null; price: Prisma.Decimal | null; inStock: boolean; fields: Prisma.JsonValue; excludeReason: string | null },
  supplier: TopupSupplier,
): SnapshotOffer | null {
  const ids = supplier === 'bulkepin' ? parseBulkEpinSku(r.providerSku) : parseFazerSku(r.providerSku);
  if (!ids) return null;
  const [category, offer] = 'productId' in ids ? [ids.productId, ids.offerId] : [ids.category, ids.offer];
  return {
    providerId: r.providerId, supplier, providerSku: r.providerSku, groupKey: r.groupKey, category, offer,
    categoryName: r.categoryName, name: r.name, region: r.region, price: r.price !== null ? Number(r.price) : null, inStock: r.inStock,
    fields: Array.isArray(r.fields) ? (r.fields as unknown as TopupField[]) : [],
    excludeReason: (r.excludeReason as ExcludeReason | null) ?? null,
  };
}
