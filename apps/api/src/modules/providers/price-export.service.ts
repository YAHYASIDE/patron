import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createReadStream, createWriteStream } from 'fs';
import { mkdir, readdir, rename, rm, stat } from 'fs/promises';
import { once } from 'events';
import { tmpdir } from 'os';
import { join } from 'path';
import { pipeline } from 'stream/promises';
import { createGunzip, createGzip, type Gzip } from 'zlib';
import { Readable } from 'stream';

import { PrismaService } from '../../common/prisma/prisma.service';
import { ProviderRegistry } from './provider-registry.service';
import { GamesDropAdapter } from './adapters/gamesdrop.adapter';
import { ReloadlyAdapter } from './adapters/reloadly.adapter';
import { BulkEpinAdapter, BULKEPIN_KINDS } from './adapters/bulkepin.adapter';
import { FazerCardsAdapter } from './adapters/fazercards.adapter';
import { exportFazerCards } from './fazercards-export';
import { CATEGORIES, withRetry } from './catalog-census.service';
import { pageRows, type Paged, type RlGiftProduct } from './reloadly-census';
import type { AirtimeOperator } from './intl-airtime';
import {
  COLUMNS, EXPORT_PREFIX, bulkepinRow, exportFileName, gamesdropRow, headerLine, isExportFile, linkKey, PRICE_EXPORT_KEY, reloadlyGiftRows,
  reloadlyOperatorRows, rowLine, storedRow, type ExportRow, type StoredLink,
} from './price-export';
import { CARD_REVIEW_KEY, MAX_CARD_UPLOAD, parseCardReview, type CardReview } from './prepaid-card-snapshot';
import { EXCLUDED } from './catalog-import';
import { TOPUPS_LOCK_KEY } from './supplier-topups';

/** قفل استيراد الشحن لم يُجدَّد منذ ساعة = ميت (كما في SupplierTopupsService). */
const TOPUPS_LOCK_STALE_MS = 60 * 60_000;

/** صفحة GamesDrop: 1000 عرض (الحدّ الذي يقبله searchCatalog)، وحدّ أمان لعدد الصفحات لكل فئة. */
const GD_PAGE = 1000;
const GD_MAX_PAGES = 150;
const RL_PAGE = 200;
const RL_GIFT_MAX_PAGES = 100;
const RL_OPERATOR_MAX_PAGES = 50;
/** Bulk Epin: صفحة منتجات 200 (حدّه)، وحدّ أمان لعدد المنتجات لكل نوع (كل منتج نداء /offers). */
const BE_PAGE = 200;
const BE_MAX_PRODUCTS = 1500;
/** انتظار 429 عند Bulk Epin: Retry-After الموثّق 60 ثانية. */
const BE_RETRY_WAIT_MS = [60_000, 60_000];
const DB_PAGE = 500;
/** تشغيل لم يُحدَّث منذ هذه المدة يُعدّ منقطعًا (أُعيد تشغيل الخادم)، فيُسمح ببدء غيره. */
export const STALE_MS = 10 * 60_000;
/** أقل فاصل بين حفظَي التقدّم (كتابة صف في system_settings). */
const PROGRESS_EVERY_MS = 3_000;

/** المورّدون بترتيب التصدير. */
export const SECTIONS = ['GamesDrop', 'Reloadly بطاقات', 'Reloadly شحن', 'Bulk Epin', 'FoxReload', 'FazerCards'] as const;
type Section = (typeof SECTIONS)[number];

export interface SupplierState {
  state: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  rows: number;
  reason?: string;
}

export interface LastFile {
  name: string;
  size: number;
  rows: number;
  finishedAt: string;
}

export interface ExportStatus {
  state: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  heartbeatAt: string;
  totalRows: number;
  suppliers: Record<string, SupplierState>;
  /** ملف هذا التشغيل (بعد نجاحه). */
  fileName: string | null;
  sizeBytes: number | null;
  /** آخر ملف ناجح، يبقى قابلًا للتنزيل وإن فشل تشغيل لاحق. */
  lastFile: LastFile | null;
  error?: string;
}

/** رسالة خطأ قصيرة للحالة والسجل: دون جسم رد المورّد (قد يحمل تفاصيل الحساب). */
const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/Bearer\s+\S+/gi, 'Bearer ***').slice(0, 200);

/** كاتب CSV مضغوط مجرى: كل صفحة تُكتب ثم تُنسى، مع احترام الضغط الخلفي (backpressure). */
export class GzipCsvWriter {
  private readonly gzip: Gzip = createGzip({ level: 6 });
  private readonly done: Promise<void>;

  constructor(path: string) {
    this.done = pipeline(this.gzip, createWriteStream(path, { mode: 0o600 }));
    // خطأ قبل انتظار done لا يُترك بلا معالج
    this.done.catch(() => undefined);
  }

  async write(chunk: string) {
    if (!chunk) return;
    if (!this.gzip.write(chunk)) await Promise.race([once(this.gzip, 'drain'), this.done]);
  }

  async end() {
    this.gzip.end();
    await this.done;
  }

  abort() {
    this.gzip.destroy();
  }
}

/**
 * تصدير أسعار الشراء من كل المورّدين المرتبطين إلى ملف CSV مضغوط على الخادم (قراءة فقط: لا شراء ولا
 * تعديل على المنتجات أو الأسعار). يعمل في الخلفية، تشغيل واحد في كل وقت بقفل في system_settings،
 * ويقرأ كل كتالوج صفحةً صفحةً ويكتبها فورًا (ذاكرة الخادم 512MB). المفاتيح لا تُكتب في الملف ولا الحالة.
 */
@Injectable()
export class PriceExportService {
  private readonly log = new Logger(PriceExportService.name);
  readonly dir = process.env.PRICE_EXPORT_DIR || join(tmpdir(), 'patron-exports');
  /** التشغيل الجاري في هذه العملية (للاختبارات ولإيقاف بدء ثانٍ). */
  running: Promise<void> | null = null;
  /** فاصل بين نداءات /offers عند Bulk Epin: حدّ القراءة 120 في الدقيقة لكل مفتاح، فنبقى تحت 90. */
  bulkEpinPaceMs = 700;

  constructor(private prisma: PrismaService, private registry: ProviderRegistry) {}

  async status(): Promise<(ExportStatus & { stale: boolean }) | null> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: PRICE_EXPORT_KEY } });
    const s = row?.value as unknown as ExportStatus | undefined;
    if (!s || typeof s !== 'object' || !('state' in s)) return null;
    const stale = s.state === 'running' && Date.now() - Date.parse(s.heartbeatAt) > STALE_MS;
    return { ...s, stale };
  }

  /** يبدأ التصدير إن لم يكن جاريًا، ويعيد الحالة. */
  async start(actorId: string | null): Promise<{ started: boolean; status: ExportStatus | null; reason?: 'supplier_topups' }> {
    // «كل منتجات الشحن من المورّدين» يقرأ Bulk Epin وFazerCards الآن: حدّ القراءة مشترك، فلا يعمل الاثنان معًا
    const topups = await this.prisma.systemSetting.findUnique({ where: { key: TOPUPS_LOCK_KEY } });
    if (topups && Date.now() - topups.updatedAt.getTime() < TOPUPS_LOCK_STALE_MS) {
      return { started: false, status: await this.status(), reason: 'supplier_topups' };
    }
    const previous = await this.status();
    const now = new Date();
    const initial: ExportStatus = {
      state: 'running',
      startedAt: now.toISOString(),
      finishedAt: null,
      heartbeatAt: now.toISOString(),
      totalRows: 0,
      suppliers: Object.fromEntries(SECTIONS.map((s) => [s, { state: 'pending', rows: 0 }])),
      fileName: null,
      sizeBytes: null,
      lastFile: previous?.lastFile ?? null,
    };
    if (this.running || !(await this.acquire(initial))) return { started: false, status: await this.status() };
    await this.prisma.auditLog.create({
      data: { userId: actorId, action: 'providers.price_export.start', entityType: 'Provider', after: { startedAt: initial.startedAt } },
    });
    this.running = this.run(initial).finally(() => {
      this.running = null;
    });
    return { started: true, status: initial };
  }

  /**
   * القفل: يُكتب «جارٍ» فقط إن لم يكن تشغيل آخر جاريًا (أو كان منقطعًا منذ STALE_MS)، في أمر SQL واحد،
   * فلا يبدأ تشغيلان معًا ولو على خادمين.
   */
  private async acquire(initial: ExportStatus): Promise<boolean> {
    const value = JSON.stringify(initial);
    await this.prisma.$executeRaw`
      INSERT INTO system_settings ("key", "value", "group", "description", "updatedAt")
      VALUES (${PRICE_EXPORT_KEY}, ${'{"state":"idle"}'}::jsonb, 'providers', 'تصدير أسعار الشراء من المورّدين', now())
      ON CONFLICT ("key") DO NOTHING`;
    const got = await this.prisma.$queryRaw<Array<{ key: string }>>`
      UPDATE system_settings SET "value" = ${value}::jsonb, "updatedAt" = now()
      WHERE "key" = ${PRICE_EXPORT_KEY}
        AND ("value"->>'state' IS DISTINCT FROM 'running'
          OR ("value"->>'heartbeatAt')::timestamptz < now() - make_interval(secs => ${STALE_MS / 1000}))
      RETURNING "key"`;
    return got.length > 0;
  }

  private async save(s: ExportStatus) {
    s.heartbeatAt = new Date().toISOString();
    await this.prisma.systemSetting.update({ where: { key: PRICE_EXPORT_KEY }, data: { value: s as unknown as Prisma.InputJsonValue } });
  }

  /** ينفّذ التصدير كاملًا؛ لا يرمي (الفشل يُحفظ في الحالة). */
  async run(s: ExportStatus): Promise<void> {
    const started = new Date(s.startedAt);
    const name = exportFileName(started);
    const part = join(this.dir, `${name}.part`);
    let writer: GzipCsvWriter | null = null;
    let lastSave = 0;
    const progress = async (force = false) => {
      if (!force && Date.now() - lastSave < PROGRESS_EVERY_MS) return;
      lastSave = Date.now();
      await this.save(s);
    };
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      writer = new GzipCsvWriter(part);
      await writer.write(headerLine());
      const w = writer;
      for (const section of SECTIONS) {
        const st = s.suppliers[section];
        st.state = 'running';
        await progress(true);
        const emit = async (rows: ExportRow[]) => {
          // دفعة فارغة تُحدّث نبض التشغيل فقط (قسم طويل بلا صفوف لا يُعدّ منقطعًا)
          if (!rows.length) return progress();
          await w.write(rows.map(rowLine).join(''));
          st.rows += rows.length;
          s.totalRows += rows.length;
          await progress();
        };
        try {
          const skipped = await this.section(section, emit);
          if (skipped) {
            st.state = 'skipped';
            st.reason = skipped;
          } else {
            st.state = 'done';
          }
        } catch (e) {
          // فشل مورّد لا يوقف الباقين؛ ما كُتب منه يبقى في الملف
          st.state = 'failed';
          st.reason = errText(e);
          this.log.warn(`price export ${section}: ${st.reason}`);
        }
        this.log.log(`price export ${section} ${JSON.stringify(st)}`);
      }
      await writer.end();
      writer = null;
      const final = join(this.dir, name);
      await rename(part, final);
      await this.keepOnly(name);
      const { size } = await stat(final);
      s.state = 'done';
      s.finishedAt = new Date().toISOString();
      s.fileName = name;
      s.sizeBytes = size;
      s.lastFile = { name, size, rows: s.totalRows, finishedAt: s.finishedAt };
      await this.save(s);
      this.log.log(`price export done ${JSON.stringify({ rows: s.totalRows, size, ms: Date.now() - started.getTime() })}`);
    } catch (e) {
      writer?.abort();
      await rm(part, { force: true }).catch(() => undefined);
      s.state = 'failed';
      s.finishedAt = new Date().toISOString();
      s.error = errText(e);
      this.log.error(`price export failed: ${s.error}`);
      await this.save(s).catch(() => undefined);
    }
  }

  /** ينفّذ قسم مورّد واحد؛ يعيد سبب التخطي إن لم يكن المورّد متصلًا. */
  private section(section: Section, emit: (rows: ExportRow[]) => Promise<void>): Promise<string | null> {
    switch (section) {
      case 'GamesDrop':
        return this.gamesdrop(emit);
      case 'Reloadly بطاقات':
        return this.reloadly('giftcards', emit);
      case 'Reloadly شحن':
        return this.reloadly('topups', emit);
      case 'Bulk Epin':
        return this.bulkepin(emit);
      case 'FoxReload':
        return this.stored('foxreload', 'FoxReload', emit);
      case 'FazerCards':
        return this.fazercards(emit);
    }
  }

  private async providerOf(code: string): Promise<{ skip: string } | { provider: { id: string; isActive: boolean; isHealthy: boolean } }> {
    const p = await this.prisma.provider.findFirst({ where: { code }, select: { id: true, isActive: true, isHealthy: true } });
    if (!p) return { skip: 'غير متصل: المورّد غير مربوط' };
    if (!p.isActive) return { skip: 'غير متصل: المورّد موقوف' };
    return { provider: p };
  }

  /** رموز منتجاتنا المربوطة بمفاتيح المورّد (رابط → SKU؛ أكثر من منتج يُفصل بمسافة). */
  private async links(providerId: string, where: Prisma.ProductProviderWhereInput, keyOf: (providerSku: string) => string[]) {
    const map = new Map<string, string>();
    const rows = await this.prisma.productProvider.findMany({
      where: { providerId, product: { deletedAt: null }, ...where },
      select: { providerSku: true, product: { select: { sku: true } } },
    });
    for (const r of rows) {
      for (const k of keyOf(r.providerSku)) {
        const prev = map.get(k);
        if (!prev) map.set(k, r.product.sku);
        else if (!prev.split(' ').includes(r.product.sku)) map.set(k, `${prev} ${r.product.sku}`);
      }
    }
    return map;
  }

  /** كتالوج GamesDrop: الفئتان ثم «الكل» (ما لم يظهر فيهما = أخرى)، صفحة 1000 عرض تُكتب فور قراءتها. */
  private async gamesdrop(emit: (rows: ExportRow[]) => Promise<void>): Promise<string | null> {
    const found = await this.providerOf('gamesdrop');
    if ('skip' in found) return found.skip;
    const { adapter, creds } = await this.registry.credentialsFor(found.provider.id);
    if (!(adapter instanceof GamesDropAdapter)) return 'غير متصل: محوّل المورّد غير معروف';
    const country = typeof creds.config?.countryCode === 'string' ? creds.config.countryCode : 'MR';
    // معرّفات العروض المكتوبة فقط (نصوص قصيرة)، لا العروض نفسها
    const seen = new Set<string>();
    for (const category of [...CATEGORIES, null] as Array<string | null>) {
      for (let page = 1; page <= GD_MAX_PAGES; page++) {
        const res = await withRetry(() => adapter.searchCatalog(creds, { page, limit: GD_PAGE, strict: true, ...(category && { category }) }));
        const at = new Date().toISOString();
        const fresh = res.offers.filter((o) => !seen.has(o.sku));
        for (const o of fresh) seen.add(o.sku);
        if (fresh.length) {
          const linked = await this.links(found.provider.id, { providerSku: { in: fresh.map((o) => o.sku) } }, (k) => [k]);
          await emit(fresh.map((o) => gamesdropRow(o, category, at, linked.get(o.sku), country)));
        }
        if (res.offers.length === 0 || page * GD_PAGE >= res.total) break;
      }
    }
    return null;
  }

  /** كتالوج Reloadly (البطاقات أو مشغّلو الشحن)، صفحة 200 تُكتب فور قراءتها. GET فقط. */
  private async reloadly(service: 'giftcards' | 'topups', emit: (rows: ExportRow[]) => Promise<void>): Promise<string | null> {
    const found = await this.providerOf('reloadly');
    if ('skip' in found) return found.skip;
    const { adapter, creds } = await this.registry.credentialsFor(found.provider.id);
    if (!(adapter instanceof ReloadlyAdapter)) return 'غير متصل: محوّل المورّد غير معروف';
    const sandbox = adapter.isSandbox(creds);
    const maxPages = service === 'giftcards' ? RL_GIFT_MAX_PAGES : RL_OPERATOR_MAX_PAGES;
    const seen = new Set<number>();
    for (let page = 1; page <= maxPages; page++) {
      const path = service === 'giftcards'
        ? `/products?size=${RL_PAGE}&page=${page}`
        : `/operators?size=${RL_PAGE}&page=${page}&includeBundles=true&includeData=true&includePin=true`;
      const res = await withRetry(() => adapter.read<Paged<RlGiftProduct & AirtimeOperator> | Array<RlGiftProduct & AirtimeOperator>>(creds, service, path));
      const at = new Date().toISOString();
      const all = pageRows(res);
      const items = all.filter((x) => {
        const id = service === 'giftcards' ? x.productId : (x.operatorId ?? x.id);
        if (typeof id !== 'number' || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      if (items.length) {
        const prefixes = items.map((x) => (service === 'giftcards' ? `gc:${x.productId}:` : `${x.operatorId ?? x.id}:`));
        const linked = await this.links(
          found.provider.id,
          { OR: prefixes.map((p) => ({ providerSku: { startsWith: p } })) },
          (sku) => {
            const key = linkKey(sku);
            if (!key) return [];
            return [key, key.startsWith('gc:') ? key.replace(/^(gc:\d+:).*/, '$1*') : key.replace(/^(\d+:).*/, '$1*')];
          },
        );
        const get = (k: string) => linked.get(k);
        const rows = items.flatMap((x) => (service === 'giftcards' ? reloadlyGiftRows(x, at, get) : reloadlyOperatorRows(x, at, get)));
        await emit(sandbox ? rows.map((r) => ({ ...r, notes: r.notes ? `وضع التجربة؛ ${r.notes}` : 'وضع التجربة' })) : rows);
      }
      const pages = Array.isArray(res) ? 1 : Number(res?.totalPages ?? 0);
      if (!all.length || Array.isArray(res) || page >= pages) break;
    }
    return null;
  }

  /**
   * كتالوج Bulk Epin: لكل نوع (شحن، بطاقات، مفاتيح) صفحات GET /products ثم GET /offers لكل منتج، بفاصل
   * يحترم حدّ القراءة. قراءة فقط. الأنواع الأخرى (Steam، Telegram، الخدمات اليدوية) لا تُشترى آليًا فلا تُصدَّر.
   */
  private async bulkepin(emit: (rows: ExportRow[]) => Promise<void>): Promise<string | null> {
    const found = await this.providerOf('bulkepin');
    if ('skip' in found) return found.skip;
    const { adapter, creds } = await this.registry.credentialsFor(found.provider.id);
    if (!(adapter instanceof BulkEpinAdapter)) return 'غير متصل: محوّل المورّد غير معروف';
    const capped: string[] = [];
    for (const kind of BULKEPIN_KINDS) {
      for (let offset = 0; offset < BE_MAX_PRODUCTS; offset += BE_PAGE) {
        const page = await withRetry(() => adapter.readProducts(creds, kind, offset, BE_PAGE), 3, BE_RETRY_WAIT_MS);
        for (const product of page.items) {
          await this.pause(this.bulkEpinPaceMs);
          const offers = await withRetry(() => adapter.productOffers(creds, kind, product, true), 3, BE_RETRY_WAIT_MS);
          const at = new Date().toISOString();
          const linked = offers.length
            ? await this.links(found.provider.id, { providerSku: { in: offers.map((o) => o.sku) } }, (k) => [k])
            : new Map<string, string>();
          await emit(offers.map((o) => bulkepinRow(o, kind, at, linked.get(o.sku))));
        }
        if (page.items.length < BE_PAGE || offset + BE_PAGE >= page.total) break;
        if (offset + BE_PAGE >= BE_MAX_PRODUCTS) capped.push(kind);
      }
    }
    if (capped.length) this.log.warn(`price export Bulk Epin: stopped at ${BE_MAX_PRODUCTS} products for ${capped.join(', ')}`);
    return null;
  }

  private pause(ms: number) {
    return ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve();
  }

  /** فاصل بين قراءتين لكتالوج FazerCards (حدّ المورّد للقراءة؛ يُصفَّر في الاختبارات). */
  fazerGapMs = 600;

  /** كتالوج FazerCards حيًا (GET فقط): كل الفئات ثم عروض كل فئة، تُكتب فور قراءتها. */
  private async fazercards(emit: (rows: ExportRow[]) => Promise<void>): Promise<string | null> {
    const found = await this.providerOf('fazercards');
    if ('skip' in found) return found.skip;
    const { adapter, creds } = await this.registry.credentialsFor(found.provider.id);
    if (!(adapter instanceof FazerCardsAdapter)) return 'غير متصل: محوّل المورّد غير معروف';
    const linkedOf = (skus: string[]) => this.links(found.provider.id, { providerSku: { in: skus } }, (k) => [k]);
    await exportFazerCards(adapter, creds, emit, linkedOf, withRetry, this.fazerGapMs);
    return null;
  }

  /** مورّد قديم بلا كتالوج: صف لكل منتج مربوط به بتكلفته المحفوظة، أو «غير متصل». لا طلب إلى المورّد. */
  private async stored(code: string, label: string, emit: (rows: ExportRow[]) => Promise<void>): Promise<string | null> {
    const found = await this.providerOf(code);
    if ('skip' in found) return found.skip;
    if (!found.provider.isHealthy) return 'غير متصل: آخر فحص للمورّد فشل';
    let cursor: string | undefined;
    for (;;) {
      const rows = await this.prisma.productProvider.findMany({
        where: { providerId: found.provider.id, product: { deletedAt: null } },
        select: {
          id: true, providerSku: true, providerCost: true, isActive: true, updatedAt: true,
          product: { select: { sku: true, nameAr: true, nameEn: true, type: true, isActive: true, category: { select: { nameAr: true } } } },
        },
        orderBy: { id: 'asc' },
        take: DB_PAGE,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      await emit(rows.map((r) => storedRow(label, r as StoredLink)));
      if (rows.length < DB_PAGE) break;
      cursor = rows[rows.length - 1].id;
    }
    return null;
  }

  /** يحذف كل ملف تصدير آخر في المجلد (ومنه بقايا تشغيل انقطع)، ويُبقي `keep`. */
  private async keepOnly(keep: string) {
    for (const f of await readdir(this.dir)) {
      if (f !== keep && f.startsWith(EXPORT_PREFIX)) await rm(join(this.dir, f), { force: true }).catch(() => undefined);
    }
  }

  /**
   * آخر ملف ناجح للتنزيل: مجرى الملف المضغوط، أو مفكوكًا (CSV عادي) إن طُلب. null إن لم يوجد (أو حُذف
   * المجلد المؤقت بإعادة تشغيل الخادم).
   */
  async latestFile(plain = false): Promise<{ name: string; body: Readable; size: number | null } | null> {
    const s = await this.status();
    const name = s?.lastFile?.name;
    if (!name || !isExportFile(name)) return null;
    const path = join(this.dir, name);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return null;
    const file = createReadStream(path);
    if (!plain) return { name, body: file, size: info.size };
    const gunzip = createGunzip();
    file.on('error', (e) => gunzip.destroy(e));
    gunzip.on('close', () => file.destroy());
    return { name: name.replace(/\.gz$/, ''), body: file.pipe(gunzip), size: null };
  }

  private cardReviewRunning = false;

  async savedCardReview(): Promise<CardReview | null> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: CARD_REVIEW_KEY } });
    return (row?.value as unknown as CardReview | undefined) ?? null;
  }

  /** لقطة خاصة للموظفين؛ لا تُنشئ منتجات أو روابط ولا تُجري أي شراء. */
  async refreshCardReview(actorId: string | null, uploaded?: Buffer): Promise<CardReview> {
    if (this.cardReviewRunning) throw new ConflictException('تحديث البطاقات جارٍ الآن.');
    this.cardReviewRunning = true;
    let input: Readable | null = null;
    try {
      if (uploaded) {
        if (!uploaded.length || uploaded.length > MAX_CARD_UPLOAD) throw new BadRequestException('حجم الملف غير مسموح.');
        const raw = Readable.from([uploaded]);
        if (uploaded[0] === 0x1f && uploaded[1] === 0x8b) {
          const unzip = createGunzip();
          raw.on('error', (e) => unzip.destroy(e));
          unzip.on('close', () => raw.destroy());
          input = raw.pipe(unzip);
        } else input = raw;
      } else {
        const status = await this.status();
        if (this.running || (status?.state === 'running' && !status.stale)) {
          throw new ConflictException('انتظر اكتمال تصدير الأسعار.');
        }
        const file = await this.latestFile(true);
        if (!file) throw new NotFoundException('لا يوجد ملف تصدير محفوظ. ارفع النسخة المضغوطة أو صدّر الأسعار.');
        input = file.body;
      }
      let parsed: Awaited<ReturnType<typeof parseCardReview>>;
      try {
        parsed = await parseCardReview(input.setEncoding('utf8'), COLUMNS.map(([, label]) => label), EXCLUDED);
      } catch {
        throw new BadRequestException('ملف التصدير غير مكتمل أو غير صالح أو تجاوز حد المراجعة.');
      }
      // ملف جزئي لا يستبدل قائمة صحيحة. الفشل لا يحذف اللقطة السابقة.
      if (!parsed.rows.length) throw new BadRequestException('لم تُعثر على عروض بطاقات مطابقة. لم تتغير القائمة السابقة.');
      const review: CardReview = { ...parsed, savedAt: new Date().toISOString(), source: uploaded ? 'upload' : 'export' };
      const latest = (r: CardReview) => Math.max(0, ...r.rows.map((x) => x.pricedAt ? Date.parse(x.pricedAt) || 0 : 0));
      await this.prisma.$transaction(async (tx) => {
        // قفل على المفتاح نفسه يمنع الكتابة المتزامنة من أكثر من خادم.
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${CARD_REVIEW_KEY}))`;
        const old = await tx.systemSetting.findUnique({ where: { key: CARD_REVIEW_KEY } });
        const previous = old?.value as unknown as CardReview | undefined;
        if (previous?.rows?.length && latest(previous) > latest(review)) {
          throw new ConflictException('هذه النسخة أقدم من القائمة المحفوظة.');
        }
        const value = review as unknown as Prisma.InputJsonValue;
        await tx.systemSetting.upsert({
          where: { key: CARD_REVIEW_KEY },
          create: { key: CARD_REVIEW_KEY, value, group: 'providers', description: 'مراجعة عروض بطاقات الدفع', isPublic: false },
          update: { value, isPublic: false },
        });
        await tx.auditLog.create({ data: {
          userId: actorId, action: 'providers.prepaid_card_review.refresh', entityType: 'Provider',
          after: { scanned: review.scanned, candidates: review.rows.length, source: review.source },
        } });
      });
      return review;
    } finally {
      input?.destroy();
      this.cardReviewRunning = false;
    }
  }

  async auditDownload(actorId: string | null, name: string) {
    await this.prisma.auditLog.create({
      data: { userId: actorId, action: 'providers.price_export.download', entityType: 'Provider', after: { file: name } },
    });
  }
}

