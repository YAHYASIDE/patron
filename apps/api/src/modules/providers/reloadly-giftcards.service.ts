import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DeliveryMode, Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { maxCost } from '../../bootstrap/supplier-pack';
import { ProviderRegistry } from './provider-registry.service';
import { GIFT_PREFIX, ReloadlyAdapter } from './adapters/reloadly.adapter';
import { applyReloadlyArt, reloadlyLogo } from './reloadly-art';
import { withRetry } from './catalog-census.service';
import { pageRows, type Paged, type RlGiftProduct } from './reloadly-census';
import {
  GiftLinker, linkedTag, linkTarget, planNewLinks, RELOADLY_GIFTCARDS_KEY, RELOADLY_UNLINKED_KEY,
} from './reloadly-giftcards';

/** بعد الإقلاع بـ 20 دقيقة: بعد إحصاء Reloadly ورصيد الدول، فلا تتزاحم القراءات على خادم صغير. */
const BOOT_DELAY_MS = 20 * 60_000;
/** لا ربط كامل مرتين في أقل من هذا (الإقلاع + المهمة اليومية)؛ زر اللوحة يتجاوزه. */
const MIN_GAP_MS = 20 * 3600_000;
const GIFT_PAGE = 200;
const MAX_GIFT_PAGES = 100;
const DB_PAGE = 2000;
const CHUNK = 500;
/** مفاتيح الألعاب ليست بطاقات تُطابق. */
const SKIP_CATEGORIES = ['pc-keys'];

/** يضيف معرّف منتج إلى قائمة «فكّ المالك ربطه» (تُستدعى عند حذف ربط gc: من اللوحة). */
export async function rememberUnlinked(prisma: PrismaService, productId: string) {
  await prisma.$executeRaw`
    INSERT INTO system_settings (key, value, "group", description, "isPublic", "updatedAt")
    VALUES (${RELOADLY_UNLINKED_KEY}, jsonb_build_object('productIds', jsonb_build_array(${productId}::text)), 'providers',
      'منتجات فكّ المالك ربطها ببطاقات Reloadly: لا تُربط ثانية', false, now())
    ON CONFLICT (key) DO UPDATE SET
      value = jsonb_build_object('productIds',
        CASE WHEN COALESCE(system_settings.value->'productIds', '[]'::jsonb) ? ${productId}::text
          THEN system_settings.value->'productIds'
          ELSE COALESCE(system_settings.value->'productIds', '[]'::jsonb) || jsonb_build_array(${productId}::text) END),
      "updatedAt" = now()`;
}

/**
 * ربط Reloadly كمورّد ثانٍ لبطاقات الهدايا: مرة بعد الإقلاع (20 دقيقة) ويوميًا، وزر في اللوحة.
 *
 * - يقرأ منتجات المتجر المربوطة بـ GamesDrop والمفعّل تسليمها الآلي، ثم كتالوج بطاقات Reloadly صفحةً صفحة،
 *   ويطابقهما بالعلامة والعملة والقيمة والدولة نفسها تمامًا (منطق الإحصاء نفسه)؛
 * - لكل منتج مطابق بلا ربط Reloadly: ربط جديد `gc:<productId>:<القيمة>` مفعّل، بأولوية ربط GamesDrop نفسها
 *   (فيحسم السعر الحي عند كل طلب)، وحدّ شراء maxCost(تكلفة Reloadly، سعر البيع)؛
 * - الروابط الموجودة: تُحدَّث تكلفتها القصوى فقط. لا يمسّ سعر المنتج ولا تكلفته ولا طريقة تسليمه ولا ربط
 *   GamesDrop أبدًا (الأسعار تتبع قاعدة price-watch لمورّد GamesDrop)؛
 * - منتج فكّ المالك ربطه (حذفه من اللوحة) لا يُربط ثانية، وربط أطفأه المالك يبقى مطفأً.
 * لا يشتري شيئًا: الشراء بعد دفع زبون فقط، بفحص السعر الحي في المحوّل.
 */
@Injectable()
export class ReloadlyGiftcardsService implements OnApplicationBootstrap {
  private readonly log = new Logger(ReloadlyGiftcardsService.name);
  private running: Promise<Record<string, unknown>> | null = null;

  constructor(
    private prisma: PrismaService,
    private registry: ProviderRegistry,
    private staff: StaffNotificationsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => {
      void this.run('boot').catch((e) => this.log.error(`reloadly giftcards link failed: ${(e as Error).message}`));
    }, BOOT_DELAY_MS).unref();
  }

  /** تشغيل جارٍ في العملية نفسها ينتظره الطلب الثاني. الكتابة آمنة للتكرار (قيود الفرادة). */
  run(source: 'boot' | 'schedule' | 'manual') {
    this.running ??= this.runNow(source).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runNow(source: 'boot' | 'schedule' | 'manual'): Promise<Record<string, unknown>> {
    if (source !== 'manual') {
      const last = await this.prisma.systemSetting.findUnique({ where: { key: RELOADLY_GIFTCARDS_KEY } });
      const at = (last?.value as { at?: string } | null)?.at;
      if (at && Date.now() - Date.parse(at) < MIN_GAP_MS) return { skipped: 'recent' };
    }
    const provider = await this.prisma.provider.findFirst({ where: { code: 'reloadly', isActive: true }, select: { id: true } });
    if (!provider) return { skipped: 'no_provider' };
    const { adapter, creds } = await this.registry.credentialsFor(provider.id);
    if (!(adapter instanceof ReloadlyAdapter)) return { skipped: 'no_provider' };

    // حساب بغير الدولار: تكاليفه ليست بعملة أسعارنا، فلا ربط (يُتخطّى، ولا يُمسّ شيء)
    const balance = await adapter.getBalance(creds).catch(() => null);
    if (balance && balance.currency.toUpperCase() !== 'USD') {
      return this.save(provider.id, { at: new Date().toISOString(), source, skipped: 'non_usd_account', currency: balance.currency });
    }

    const started = Date.now();
    const unlinked = await this.unlinkedIds();
    const existing = await this.prisma.productProvider.findMany({
      where: { providerId: provider.id }, select: { id: true, productId: true, providerSku: true, providerCost: true },
    });
    const takenSkus = new Set(existing.map((l) => l.providerSku));
    const linkedProducts = new Set(existing.map((l) => l.productId));
    const giftLinks = existing.filter((l) => l.providerSku.startsWith(GIFT_PREFIX));
    const linker = new GiftLinker(new Set(giftLinks.map((l) => linkedTag(l.providerSku)).filter((t): t is string => !!t)));
    const sells = await this.loadTargets(linker, provider.id, linkedProducts, unlinked);

    const errors: string[] = [];
    let complete = false;
    let pagesRead = 0;
    const seen = new Set<number>();
    const images = new Map<number, string>();
    try {
      for (let page = 1; page <= MAX_GIFT_PAGES; page++) {
        const res = await withRetry(() => adapter.read<Paged<RlGiftProduct> | RlGiftProduct[]>(
          creds, 'giftcards', `/products?size=${GIFT_PAGE}&page=${page}`,
        ));
        pagesRead++;
        const rows = pageRows(res);
        for (const p of rows) {
          if (typeof p?.productId === 'number') {
            if (seen.has(p.productId)) continue;
            seen.add(p.productId);
            const logo = reloadlyLogo(p.logoUrls, 'gift');
            if (logo) images.set(p.productId, logo);
          }
          linker.add(p);
        }
        const pages = Array.isArray(res) ? 1 : Number(res?.totalPages ?? 0);
        if (!rows.length || Array.isArray(res) || page >= pages) {
          complete = true;
          break;
        }
      }
    } catch (e) {
      errors.push(`giftcards page ${pagesRead + 1}: ${(e as Error).message}`.slice(0, 200));
    }

    const { links, noMargin } = planNewLinks(linker.best.values(), takenSkus);
    const created = await this.createLinks(provider.id, links);
    const costs = await this.updateCosts(giftLinks, linker.linkedCosts, sells);
    // الصور عملية منفصلة بعد العمل المعتاد؛ تعذر الصورة لا يعطل مزامنة السعر.
    const imagesUpdated = adapter.isSandbox(creds) ? 0 : await applyReloadlyArt(this.prisma, provider.id, images, 'gift')
      .catch(() => { this.log.warn('تعذر تحديث صور بطاقات Reloadly'); return 0; });

    const summary = {
      at: new Date().toISOString(),
      source,
      durationMs: Date.now() - started,
      sandbox: adapter.isSandbox(creds),
      complete,
      pagesRead,
      offers: linker.offers,
      nonUsdOffers: linker.nonUsd,
      shopCandidates: linker.size,
      matched: linker.best.size,
      created,
      noMargin,
      existing: giftLinks.length,
      costsUpdated: costs,
      imagesUpdated,
      ownerUnlinked: unlinked.size,
      totalLinked: giftLinks.length + created,
      errors,
    };
    await this.save(provider.id, summary);
    if (created > 0) await this.notify(created, summary.totalLinked);
    this.log.log(`reloadly giftcards link ${JSON.stringify(summary).slice(0, 7000)}`);
    return summary;
  }

  /**
   * منتجات المتجر المرشّحة صفحةً صفحة: بالدولار، غير محذوفة، تسليمها آلي، ولها ربط GamesDrop مفعّل.
   * ما له ربط Reloadly أو فكّه المالك لا يُرشَّح لربط جديد. يعيد أسعار البيع (بعد الخصم) لكل منتج مربوط
   * بـ Reloadly لتحديث حدّ الشراء.
   */
  private async loadTargets(linker: GiftLinker, providerId: string, linked: Set<string>, unlinked: Set<string>) {
    const sells = new Map<string, number>();
    let cursor: string | undefined;
    for (;;) {
      const rows = await this.prisma.product.findMany({
        where: {
          deletedAt: null,
          category: { slug: { notIn: SKIP_CATEGORIES } },
          providers: { some: { provider: { code: 'gamesdrop' } } },
        },
        select: {
          id: true, sku: true, nameEn: true, currency: true, costPrice: true, sellPrice: true, discountPercent: true, metadata: true,
          delivery: true,
          game: { select: { nameEn: true } },
          providers: { select: { providerId: true, providerCost: true, priority: true, isActive: true, provider: { select: { code: true } } } },
        },
        orderBy: { id: 'asc' },
        take: DB_PAGE,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      for (const p of rows) {
        const sellUsd = Math.round(Number(p.sellPrice) * (1 - (p.discountPercent ?? 0) / 100) * 100) / 100;
        if (p.providers.some((l) => l.providerId === providerId)) sells.set(p.id, sellUsd);
        if (linked.has(p.id) || unlinked.has(p.id)) continue;
        const gd = p.providers.find((l) => l.provider.code === 'gamesdrop');
        // التسليم الآلي عند GamesDrop أطفأه المالك: المنتج يدوي، فلا يُشترى من أي مورّد
        if (!gd?.isActive || p.delivery !== DeliveryMode.AUTO_PROVIDER) continue;
        const t = linkTarget({
          id: p.id, sku: p.sku, nameEn: p.nameEn, currency: p.currency.trim(), costPrice: p.costPrice, providerCost: gd.providerCost,
          metadata: p.metadata, gameNameEn: p.game?.nameEn ?? null, sellPrice: p.sellPrice, discountPercent: p.discountPercent,
          gdPriority: gd.priority,
        });
        if (t) linker.addTarget(t);
      }
      if (rows.length < DB_PAGE) break;
      cursor = rows[rows.length - 1].id;
    }
    return sells;
  }

  /** الروابط الجديدة دفعةً دفعة؛ ما سبقه ربط (تشغيل متزامن) يُتخطّى بقيود الفرادة. */
  private async createLinks(providerId: string, links: ReturnType<typeof planNewLinks>['links']) {
    let created = 0;
    for (let i = 0; i < links.length; i += CHUNK) {
      const chunk = links.slice(i, i + CHUNK);
      const res = await this.prisma.productProvider.createMany({
        data: chunk.map((l) => ({
          productId: l.productId, providerId, providerSku: l.providerSku, providerCost: l.providerCost, priority: l.priority, isActive: true,
        })),
        skipDuplicates: true,
      });
      created += res.count;
    }
    return created;
  }

  /**
   * حدّ الشراء للروابط الموجودة = maxCost(تكلفة Reloadly الآن، سعر البيع الآن)، قيمة مطلقة لا تتراكم. لا يمسّ
   * تفعيل الربط ولا شيئًا في المنتج. رابط لم يعد عرضه في الكتالوج يبقى كما هو (يرفضه فحص السعر عند الشراء).
   */
  private async updateCosts(
    giftLinks: Array<{ id: string; productId: string; providerSku: string; providerCost: Prisma.Decimal }>,
    costs: Map<string, number>,
    sells: Map<string, number>,
  ) {
    const rows: Array<{ id: string; cost: number }> = [];
    for (const l of giftLinks) {
      const tag = linkedTag(l.providerSku);
      const cost = tag ? costs.get(tag) : undefined;
      const sell = sells.get(l.productId);
      if (cost === undefined || sell === undefined || !(sell > 0)) continue;
      const limit = maxCost(cost, sell);
      if (!(limit > 0) || Math.abs(limit - Number(l.providerCost)) < 1e-6) continue;
      rows.push({ id: l.id, cost: limit });
    }
    let n = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const c = rows.slice(i, i + CHUNK);
      n += await this.prisma.$executeRaw`
        UPDATE product_providers pp SET "providerCost" = v.cost, "updatedAt" = now()
        FROM unnest(${c.map((r) => r.id)}::uuid[], ${c.map((r) => r.cost)}::numeric[]) AS v(id, cost)
        WHERE pp.id = v.id`;
    }
    return n;
  }

  private async unlinkedIds(): Promise<Set<string>> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: RELOADLY_UNLINKED_KEY } });
    const ids = (row?.value as { productIds?: unknown } | null)?.productIds;
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []);
  }

  private async save(providerId: string, summary: Record<string, unknown>) {
    const value = summary as Prisma.InputJsonValue;
    await this.prisma.systemSetting.upsert({
      where: { key: RELOADLY_GIFTCARDS_KEY },
      create: { key: RELOADLY_GIFTCARDS_KEY, group: 'providers', value, description: 'ربط بطاقات Reloadly كمورّد ثانٍ: آخر تشغيل' },
      update: { value },
    });
    await this.prisma.auditLog.create({
      data: { userId: null, action: 'providers.reloadly_giftcards', entityType: 'Provider', entityId: providerId, after: value },
    });
    return summary;
  }

  /** تنبيه واحد للمالك لكل تشغيل أضاف روابط. */
  private async notify(created: number, total: number) {
    await this.staff.notify({
      type: 'supplier.reloadly_giftcards',
      priority: 'NORMAL',
      title: `رُبط ${created} منتجًا بـ Reloadly كمورّد ثانٍ؛ عند كل طلب يُشترى من الأرخص`,
      body: `صار ${total} منتجًا من بطاقات الهدايا مربوطًا بـ Reloadly إلى جانب GamesDrop. لم يتغيّر أي سعر بيع. ` +
        'عند كل طلب تُقارن الأسعار لحظيًا ويُشترى من الأرخص، وإن لم يكفِ رصيد Reloadly يُشترى من GamesDrop. ' +
        'لإيقاف Reloadly لمنتج: أطفئ ربطه أو احذفه من صفحة المورّدين، ولن يُعاد ربطه.',
      link: '/suppliers',
      dedupeKey: `supplier.reloadly_giftcards:${new Date().toISOString().slice(0, 10)}`,
      data: { created, total },
    });
  }
}
