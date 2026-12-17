import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DeliveryMode, Prisma, ProductType } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { artUrl } from '../../bootstrap/catalog-pack';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { CatalogCensusService, CATEGORIES } from './catalog-census.service';
import { KEY_SKU_PREFIX, KEYS_CATEGORY, KEYS_KEY, KEYS_PER_DAY, keysPlan, keysPriceCheck } from './steam-keys';

/** صفحات الكتالوج الكامل (1000 عرض للصفحة): GamesDrop يعرض قرابة 100 ألف عرض. */
const ALL_PAGES = 150;
/** منتجات تُكتب في استعلام واحد. */
const CHUNK = 500;
/** لا يعمل مرتين في أقل من هذا (إعادة تشغيل الخدمة + المهمة اليومية). */
const MIN_GAP_MS = 20 * 3600_000;

/**
 * مفاتيح ألعاب ستيم: كل يوم يُقرأ كتالوج المورّد مرة، فيُفحص سعر كل مفتاح مضاف من القائمة نفسها
 * (يُوقف ما نفد أو غلا فوق أقصى تكلفة، ويعيد ما رجع)، ثم تُضاف دفعة جديدة حتى تكتمل.
 * لا يشتري شيئًا: الشراء بعد دفع زبون فقط، وبفحص السعر الحي قبله.
 */
@Injectable()
export class SteamKeysService implements OnApplicationBootstrap {
  private readonly log = new Logger(SteamKeysService.name);
  private running = false;

  constructor(
    private prisma: PrismaService,
    private census: CatalogCensusService,
    private staff: StaffNotificationsService,
  ) {}

  /** أول دفعة بعد النشر دون انتظار المهمة اليومية، بعد إحصاء الكتالوج والإضافات الأخرى. */
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => {
      void this.run('boot').catch((e) => this.log.error(`steam keys failed: ${(e as Error).message}`));
    }, 8 * 60_000).unref();
  }

  async run(source: 'boot' | 'schedule', max = KEYS_PER_DAY) {
    if (this.running) return { skipped: 'running' as const };
    this.running = true;
    try {
      const last = await this.prisma.systemSetting.findUnique({ where: { key: KEYS_KEY } });
      const at = (last?.value as { at?: string } | null)?.at;
      if (at && Date.now() - Date.parse(at) < MIN_GAP_MS) return { skipped: 'recent' as const };
      return await this.runOnce(source, max);
    } finally {
      this.running = false;
    }
  }

  private async runOnce(source: string, max: number) {
    const read = await this.census.readCatalog([...CATEGORIES, null], ALL_PAGES);
    if (!read) return { skipped: 'no_provider' as const };
    const { provider, unique } = read;

    // 1) أسعار المفاتيح المضافة
    const links = await this.prisma.productProvider.findMany({
      where: { providerId: provider.id, product: { sku: { startsWith: KEY_SKU_PREFIX }, deletedAt: null } },
      select: { productId: true, providerSku: true, providerCost: true, product: { select: { isActive: true, metadata: true } } },
    });
    const check = keysPriceCheck(unique, links.map((l) => ({
      productId: l.productId, providerSku: l.providerSku, maxCost: Number(l.providerCost), isActive: l.product.isActive,
      pausedByUs: !!(l.product.metadata as { keyPaused?: unknown } | null)?.keyPaused,
    })));
    for (let i = 0; i < check.pause.length; i += CHUNK) {
      const ids = check.pause.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE products SET "isActive" = false, metadata = COALESCE(metadata, '{}'::jsonb) || '{"keyPaused": true}'::jsonb, "updatedAt" = now()
        WHERE id = ANY(${ids}::uuid[])`;
    }
    for (let i = 0; i < check.resume.length; i += CHUNK) {
      const ids = check.resume.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE products SET "isActive" = true, metadata = metadata - 'keyPaused', "updatedAt" = now()
        WHERE id = ANY(${ids}::uuid[])`;
    }

    // 2) دفعة جديدة
    const category = await this.prisma.category.upsert({
      where: { slug: KEYS_CATEGORY.slug },
      create: KEYS_CATEGORY,
      update: {},
      select: { id: true },
    });
    const existing = await this.prisma.product.findMany({ where: { sku: { startsWith: KEY_SKU_PREFIX } }, select: { sku: true } });
    const taken = new Set(existing.map((p) => p.sku.slice(KEY_SKU_PREFIX.length))); // ولو حُذف: لا يعود
    const plan = keysPlan(unique, taken, max);
    const image = artUrl('pc-key');
    const at = new Date().toISOString();
    let created = 0;
    for (let i = 0; i < plan.offers.length; i += CHUNK) {
      const chunk = plan.offers.slice(i, i + CHUNK);
      await this.prisma.$transaction(async (tx) => {
        await tx.product.createMany({
          data: chunk.map((o) => ({
            sku: KEY_SKU_PREFIX + o.offerId, nameAr: o.nameAr, nameEn: o.nameEn, description: o.description,
            type: ProductType.LICENSE, categoryId: category.id, imageUrl: image, currency: 'USD',
            maxPerOrder: 5, etaMinutes: 5, delivery: DeliveryMode.AUTO_PROVIDER, costPrice: o.cost, sellPrice: o.sell,
            isActive: true, selfDelivery: false, sortOrder: 1000,
            metadata: { gamesdropKey: { region: o.region, at } },
          })),
          skipDuplicates: true,
        });
        const ids = await tx.product.findMany({
          where: { sku: { in: chunk.map((o) => KEY_SKU_PREFIX + o.offerId) } }, select: { id: true, sku: true },
        });
        const byOffer = new Map(chunk.map((o) => [o.offerId, o]));
        await tx.productProvider.createMany({
          data: ids.map((p) => {
            const o = byOffer.get(p.sku.slice(KEY_SKU_PREFIX.length))!;
            return { productId: p.id, providerId: provider.id, providerSku: o.offerId, providerCost: o.maxCost, isActive: true };
          }),
          skipDuplicates: true,
        });
      }, { timeout: 120_000 });
      created += chunk.length;
    }

    const summary = {
      at, source, created, total: plan.total, remaining: plan.remaining,
      paused: check.pause.length, resumed: check.resume.length, checked: links.length,
    };
    await this.prisma.systemSetting.upsert({
      where: { key: KEYS_KEY },
      create: { key: KEYS_KEY, group: 'providers', value: summary as Prisma.InputJsonValue, description: 'مفاتيح ألعاب ستيم من المورّد' },
      update: { value: summary as Prisma.InputJsonValue },
    });
    await this.prisma.auditLog.create({
      data: { userId: null, action: 'providers.steam_keys', entityType: 'Provider', entityId: provider.id, after: summary as Prisma.InputJsonValue },
    });
    if (created || check.pause.length) {
      await this.staff.notify({
        type: 'supplier.steam_keys',
        priority: 'NORMAL',
        title: created ? `أُضيف ${created} مفتاح لعبة ستيم` : `أُوقف ${check.pause.length} مفتاح ستيم`,
        body:
          (created ? `ظاهرة في «مفاتيح ألعاب ستيم» وتُشترى تلقائيًا بعد الدفع، بسعر المورّد + 10%. ` : '') +
          (plan.remaining ? `بقي ${plan.remaining} تُضاف في الأيام التالية. ` : '') +
          (check.pause.length ? `أُوقف ${check.pause.length} مفتاحًا نفد أو غلا سعره عند المورّد، ويعود وحده إن رجع.` : ''),
        link: '/products',
        dedupeKey: `supplier.steam_keys:${at.slice(0, 10)}`,
        data: summary as Prisma.InputJsonValue,
      });
    }
    this.log.log(`steam keys ${JSON.stringify(summary)}`);
    return summary;
  }
}
