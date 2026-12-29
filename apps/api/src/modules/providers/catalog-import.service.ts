import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DeliveryMode, Prisma, ProductType } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { CatalogCensusService, CATEGORIES } from './catalog-census.service';
import { IMPORT_KEY, importPlan, type ImportGroup } from './catalog-import';
import { CENSUS_KEY } from './catalog-census';
import { artUrl } from '../../bootstrap/catalog-pack';
import { brandOf, supplierBrand, supplierNames } from '../../bootstrap/supplier-names';

/** أقصى ما يُضاف في دفعة واحدة؛ الباقي في الدفعة التالية. */
export const IMPORT_BATCH = 500;
/** علامات الإضافة التلقائية بعد النشر، كل واحدة مرة. */
// v3: بعد قبول قسائم Rewarble للخدمات (Spotify، ChatGPT…) تُضاف مرة واحدة
export const AUTO_KEYS = ['supplier.catalog_import.auto.v1', 'supplier.catalog_import.auto.v2', 'supplier.catalog_import.auto.v3'];
/** أقصى دفعات متتالية في إضافة تلقائية واحدة. */
const MAX_AUTO_BATCHES = 5;
/** منتجات تُكتب في معاملة واحدة. */
const CHUNK = 50;

const CATEGORY_FOR: Record<string, string> = { 'Top Up': 'games', 'Gift Cards': 'gift-cards' };
const TYPE_FOR: Record<string, ProductType> = { 'Top Up': ProductType.GAME_TOPUP, 'Gift Cards': ProductType.GIFT_CARD };
type CatalogRead = NonNullable<Awaited<ReturnType<CatalogCensusService['readCatalog']>>>;
const PLAYER_ID = [{ key: 'player_id', labelAr: 'معرّف اللاعب (ID)', labelEn: 'Player ID', type: 'text', required: true, regex: '^[A-Za-z0-9._@#:-]{3,64}$', sensitive: false }];

/**
 * يضيف إلى المتجر كل عرض عند GamesDrop قابل للبيع وليس عندنا: ظاهرًا، بالشراء التلقائي،
 * بسعر = سعر المورّد + 10% وأقصى تكلفة = سعر المورّد + 3%. لا يشتري شيئًا الآن: الشراء
 * بعد دفع زبون فقط، وبفحص السعر الحي قبله (يرفض فوق أقصى تكلفة). لا يعدّل منتجًا موجودًا.
 */
@Injectable()
export class CatalogImportService implements OnApplicationBootstrap {
  private readonly log = new Logger(CatalogImportService.name);
  private running = false;

  constructor(
    private prisma: PrismaService,
    private census: CatalogCensusService,
    private staff: StaffNotificationsService,
  ) {}

  /**
   * الدفعة الأولى تُضاف وحدها مرة واحدة بعد النشر (طلب المالك: «أضفها كلها»)، بعد إحصاء الكتالوج؛
   * الدفعات التالية بزر «أضف الناقص من المورّد».
   */
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => {
      void this.autoOnce().catch((e) => this.log.error(`catalog import failed: ${(e as Error).message}`));
    }, 3 * 60_000).unref();
  }

  /**
   * إضافة تلقائية مرة واحدة لكل علامة في AUTO_KEYS: الأولى (17 ديسمبر 2026) أضافت الدفعة الأولى،
   * والثانية (طلب المالك: «أضف الدفعة الثانية تلقائيًا») تضيف ما بقي، دفعة بعد دفعة حتى ينتهي.
   */
  async autoOnce() {
    const pending = [];
    for (const key of AUTO_KEYS) {
      if (!(await this.prisma.systemSetting.findUnique({ where: { key } }))) pending.push(key);
    }
    if (!pending.length) return null;
    // الدفعة الأولى القديمة كانت تُعلَّم بوجود IMPORT_KEY نفسه
    const firstDone = !!(await this.prisma.systemSetting.findUnique({ where: { key: IMPORT_KEY } }));
    let last: Awaited<ReturnType<CatalogImportService['run']>> | null = null;
    const shouldRun = !firstDone || pending.includes(AUTO_KEYS[AUTO_KEYS.length - 1]);
    // الكتالوج يُقرأ مرة واحدة لكل الدفعات: ما أُضيف في دفعة يصبح مربوطًا فلا تعيده التالية
    const read = shouldRun ? await this.census.readCatalog(CATEGORIES) : null;
    if (shouldRun && !read) last = { skipped: 'no_provider' as const };
    for (let i = 0; read && i < MAX_AUTO_BATCHES; i++) {
      last = await this.run(null, IMPORT_BATCH, read);
      if (!('created' in last) || !last.created || !last.remaining) break;
    }
    for (const key of pending) {
      await this.prisma.systemSetting.upsert({
        where: { key }, create: { key, group: 'providers', value: { at: new Date().toISOString() } }, update: {},
      });
    }
    return last;
  }

  async state() {
    const [row, census] = await Promise.all([
      this.prisma.systemSetting.findUnique({ where: { key: IMPORT_KEY } }),
      this.prisma.systemSetting.findUnique({ where: { key: CENSUS_KEY } }),
    ]);
    return { running: this.running, lastRun: row?.value ?? null, census: census?.value ?? null };
  }

  start(actorId: string | null) {
    if (this.running) return { started: false, running: true };
    void this.run(actorId).catch((e) => this.log.error(`catalog import failed: ${(e as Error).message}`));
    return { started: true, running: true };
  }

  /** @param read كتالوج مقروء سلفًا (الإضافة التلقائية تمرّره لكل دفعة)؛ بدونه يُقرأ الآن. */
  async run(actorId: string | null, max = IMPORT_BATCH, read?: CatalogRead) {
    if (this.running) return { skipped: 'running' as const };
    this.running = true;
    try {
      return await this.importOnce(actorId, max, read);
    } finally {
      this.running = false;
    }
  }

  private async importOnce(actorId: string | null, max: number, given?: CatalogRead) {
    const read = given ?? await this.census.readCatalog(CATEGORIES);
    if (!read) return { skipped: 'no_provider' as const };
    const { provider, unique } = read;
    const [links, gdSkus, categories] = await Promise.all([
      this.prisma.productProvider.findMany({ where: { providerId: provider.id }, select: { providerSku: true, productId: true } }),
      this.prisma.product.findMany({ where: { OR: [{ sku: { startsWith: 'GD-' } }, { sku: { contains: '-GD' } }] }, select: { sku: true } }),
      this.prisma.category.findMany({ where: { slug: { in: Object.values(CATEGORY_FOR) } }, select: { id: true, slug: true } }),
    ]);
    const linked = new Map(links.map((l) => [l.providerSku, l.productId]));
    // مسودة أو إضافة سابقة، ولو حُذفت؛ «GC-ROBLOX-GD<رقم>» إضافة انضمت إلى صفحة علامتها
    const taken = new Set(gdSkus.map((p) => /(?:^|-)GD-?(.+)$/.exec(p.sku)?.[1]).filter((x): x is string => !!x));
    const categoryId = new Map(categories.map((c) => [c.slug, c.id]));
    const plan = importPlan(unique, linked, taken, max);

    let created = 0;
    let games = 0;
    const failed: string[] = [];
    for (const group of plan.groups) {
      try {
        const base = await this.baseFor(group, categoryId);
        if (!base) {
          failed.push(group.productName);
          continue;
        }
        games += base.newGame ? 1 : 0;
        for (let i = 0; i < group.offers.length; i += CHUNK) {
          const chunk = group.offers.slice(i, i + CHUNK);
          await this.prisma.$transaction(async (tx) => {
            for (const offer of chunk) {
              const names = supplierNames(base.brand, base.label, offer.title);
              const nameAr = `${names.nameAr}${base.note}`.slice(0, 200);
              const nameEn = `${names.nameEn}${base.note ? ' (Rewarble voucher)' : ''}`.slice(0, 200);
              await tx.product.create({
                data: {
                  sku: base.skuPrefix ? `${base.skuPrefix}-GD${offer.offerId}` : 'GD-' + offer.offerId,
                  nameAr,
                  nameEn,
                  type: base.type,
                  categoryId: base.categoryId,
                  gameId: base.gameId,
                  imageUrl: base.imageUrl,
                  currency: 'USD',
                  maxPerOrder: base.maxPerOrder,
                  etaMinutes: base.etaMinutes,
                  delivery: DeliveryMode.AUTO_PROVIDER,
                  costPrice: offer.cost,
                  sellPrice: offer.sell,
                  isActive: true,
                  selfDelivery: false,
                  metadata: {
                    gamesdropImport: { productId: group.productId, region: offer.region, platform: offer.platform, at: new Date().toISOString() },
                  },
                  providers: {
                    create: { providerId: provider.id, providerSku: offer.offerId, providerCost: offer.maxCost, isActive: true },
                  },
                },
              });
            }
          }, { timeout: 60_000 });
          created += chunk.length;
        }
      } catch (e) {
        failed.push(group.productName);
        this.log.warn(`catalog import ${group.productName}: ${(e as Error).message}`);
      }
    }

    const summary = {
      at: new Date().toISOString(), created, newGames: games, groups: plan.groups.length,
      remaining: plan.remaining, skipped: plan.skipped, excluded: plan.excluded, failed: failed.slice(0, 50),
    };
    await this.prisma.systemSetting.upsert({
      where: { key: IMPORT_KEY },
      create: { key: IMPORT_KEY, group: 'providers', value: summary as Prisma.InputJsonValue, description: 'إضافة منتجات المورّد' },
      update: { value: summary as Prisma.InputJsonValue },
    });
    await this.prisma.auditLog.create({
      data: { userId: actorId, action: 'providers.catalog_import', entityType: 'Provider', entityId: provider.id, after: summary as Prisma.InputJsonValue },
    });
    if (created) {
      await this.staff.notify({
        type: 'supplier.catalog_import',
        priority: 'NORMAL',
        title: `أُضيف ${created} منتجًا جديدًا من المورّد`,
        body:
          `ظاهرة للزبائن وتُشترى تلقائيًا بعد تأكيد الدفع، بسعر المورّد + 10%.` +
          (plan.remaining ? ` بقي ${plan.remaining} تُضاف في الدفعة التالية.` : '') +
          ' راجع الأسماء والصور من «المنتجات» إن شئت.',
        link: '/products',
        dedupeKey: `supplier.catalog_import:${summary.at.slice(0, 10)}`,
        data: summary as Prisma.InputJsonValue,
      });
    }
    this.log.log(`catalog import ${JSON.stringify(summary)}`);
    return summary;
  }

  /**
   * لعبة المجموعة وتصنيفها وصورتها: من منتجنا المشابه، أو لعبة العلامة sup-<slug> باسمها العربي
   * وصورتها، أو (علامة لا نعرفها) لعبة جديدة باسمها عند المورّد.
   */
  private async baseFor(group: ImportGroup, categoryId: ReadonlyMap<string, string>) {
    const { brand, note } = brandOf(group.productName);
    if (group.modelProductId) {
      const m = await this.prisma.product.findUnique({
        where: { id: group.modelProductId },
        select: {
          sku: true, type: true, categoryId: true, gameId: true, imageUrl: true, maxPerOrder: true, etaMinutes: true,
          game: { select: { nameAr: true, nameEn: true } },
        },
      });
      if (m) {
        return {
          newGame: false, brand: brand ?? (m.game ? supplierBrand(m.game.nameEn) : null), note, label: m.game?.nameAr ?? group.productName,
          type: m.type, categoryId: m.categoryId, gameId: m.gameId, imageUrl: m.imageUrl, maxPerOrder: m.maxPerOrder, etaMinutes: m.etaMinutes,
          // بلا لعبة يجمع المتجر البطاقات برمزها: «GC-ROBLOX-10» ← «GC-ROBLOX-GD<رقم العرض>»
          skuPrefix: m.gameId ? null : m.sku.split('-').slice(0, -1).join('-') || null,
        };
      }
    }
    const cat = categoryId.get(CATEGORY_FOR[group.category] ?? 'games') ?? categoryId.get('games');
    if (!cat) return null;
    const slug = brand
      ? `sup-${brand.slug}`
      : `gd-${(group.productId ?? group.productName).toString().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}`;
    const existing = await this.prisma.game.findUnique({ where: { slug }, select: { id: true } });
    const game = existing ?? await this.prisma.game.create({
      data: {
        slug, nameAr: brand?.ar ?? group.productName, nameEn: brand?.en ?? group.productName, categoryId: cat, isActive: true,
        sortOrder: 500, inputSchema: group.needsPlayerId ? PLAYER_ID : [],
      },
      select: { id: true },
    });
    return {
      newGame: !existing, brand, note, label: group.productName, type: TYPE_FOR[group.category] ?? ProductType.GAME_TOPUP, categoryId: cat,
      gameId: game.id, imageUrl: brand ? artUrl(slug) : null, maxPerOrder: 5, etaMinutes: 5, skuPrefix: null,
    };
  }
}
