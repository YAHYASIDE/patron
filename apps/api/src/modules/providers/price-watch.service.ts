import { Injectable, Logger } from '@nestjs/common';
import { DeliveryMode, Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { ProviderRegistry } from './provider-registry.service';
import { ProviderSetupService } from './provider-setup.service';
import { GamesDropAdapter } from './adapters/gamesdrop.adapter';
import { afterDiscount, mapLimit } from './gamesdrop-activation';
import { BULK_CATEGORIES } from './bulk-catalog.service';
import { PRICE_WATCH_KEY, readSettings, watchDecision, type PriceWatchSettings } from './price-watch';

export const PRICE_WATCH_LAST_KEY = 'supplier.price_watch.last_run';

type Change = {
  sku: string;
  name: string;
  productId: string;
  action: 'rose' | 'frozen' | 'limit_raised';
  from: number | null;
  to: number;
  sellUsd: number;
  marginPercent: number;
};

/**
 * يفحص كل يوم سعر المورّد لكل منتج يُباع بالشراء التلقائي:
 * - زاد السعر → تنبيه للمالك، ولا يتغيّر سعر البيع أبدًا؛
 * - صار الربح أقل من الحد الذي وضعه المالك → يُخفى المنتج (يتوقف بيعه) ويُعلَّم «مجمّد تلقائيًا»؛
 * - الربح كافٍ لكن السعر فوق أقصى تكلفة → يُرفع حدّ الشراء وحده حتى لا يرفض الشراء التلقائي.
 * قراءة فقط عند المورّد: لا يشتري شيئًا. يعيد المالك المنتج بزر «أظهر وفعّل».
 */
@Injectable()
export class PriceWatchService {
  private readonly log = new Logger(PriceWatchService.name);
  private running = false;

  constructor(
    private prisma: PrismaService,
    private registry: ProviderRegistry,
    private setup: ProviderSetupService,
    private staff: StaffNotificationsService,
  ) {}

  async settings(): Promise<PriceWatchSettings> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: PRICE_WATCH_KEY } });
    return readSettings(row?.value);
  }

  async state() {
    const [settings, last] = await Promise.all([
      this.settings(),
      this.prisma.systemSetting.findUnique({ where: { key: PRICE_WATCH_LAST_KEY } }),
    ]);
    return { ...settings, running: this.running, lastRun: last?.value ?? null };
  }

  async save(next: PriceWatchSettings, actorId: string) {
    const before = await this.settings();
    await this.prisma.$transaction(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key: PRICE_WATCH_KEY },
        create: { key: PRICE_WATCH_KEY, group: 'providers', value: next, description: 'الفحص اليومي لأسعار المورّد' },
        update: { value: next },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId, action: 'providers.price_watch.update', entityType: 'SystemSetting', entityId: PRICE_WATCH_KEY,
          before, after: next,
        },
      });
    });
    return this.state();
  }

  /** زر «افحص الآن»: يبدأ الفحص في الخلفية ويعود فورًا؛ الصفحة تعرض النتيجة حين تنتهي. */
  start(actorId: string) {
    if (this.running) return { started: false, running: true };
    void this.run('manual', actorId).catch((e) => this.log.error(`price watch failed: ${(e as Error).message}`));
    return { started: true, running: true };
  }

  async run(trigger: 'schedule' | 'manual', actorId: string | null = null) {
    if (this.running) return { skipped: 'running' as const };
    this.running = true;
    try {
      const settings = await this.settings();
      if (trigger === 'schedule' && !settings.enabled) return { skipped: 'disabled' as const };
      return await this.check(settings, trigger, actorId);
    } finally {
      this.running = false;
    }
  }

  private async check(settings: PriceWatchSettings, trigger: string, actorId: string | null) {
    const startedAt = new Date();
    const changes: Change[] = [];
    const counts = { checked: 0, ok: 0, rose: 0, frozen: 0, limitRaised: 0, unavailable: 0, errors: 0 };

    const providers = await this.prisma.provider.findMany({ where: { isActive: true }, select: { id: true, code: true } });
    for (const provider of providers) {
      const { adapter, creds } = await this.registry.credentialsFor(provider.id);
      if (!(adapter instanceof GamesDropAdapter)) continue;
      const links = await this.prisma.productProvider.findMany({
        where: {
          providerId: provider.id, isActive: true,
          // الأقسام الكبيرة (آلاف العروض) تُفحص من الكتالوج نفسه في BulkCatalogService، لا واحدًا واحدًا
          product: {
            deletedAt: null, isActive: true, delivery: DeliveryMode.AUTO_PROVIDER, NOT: { category: { slug: { in: BULK_CATEGORIES } } },
          },
        },
        select: {
          id: true, providerSku: true, providerCost: true,
          product: {
            select: {
              id: true, sku: true, nameAr: true, sellPrice: true, costPrice: true, currency: true, discountPercent: true, metadata: true,
              prices: { where: { isActive: true }, select: { currencyCode: true, sellPrice: true } },
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
      const rates = await this.setup.usdRates([...new Set(links.flatMap((l) => l.product.prices.map((p) => p.currencyCode)))]);

      // اثنان في الوقت نفسه فقط، كالتفعيل: المورّد يرفض الطلبات الكثيرة المتزامنة
      await mapLimit(links, 2, async (link) => {
        const p = link.product;
        counts.checked++;
        const sells = [afterDiscount(Number(p.sellPrice), p.discountPercent)];
        for (const f of p.prices) {
          const rate = rates.get(f.currencyCode);
          if (rate) sells.push(afterDiscount(Number(f.sellPrice), p.discountPercent) / rate);
        }
        const lowestSellUsd = Math.round(Math.min(...sells) * 100) / 100;
        const lastCost = p.costPrice !== null ? Number(p.costPrice) : null;
        const { offer } = await this.setup.quoteWithRetry(adapter, creds, link.providerSku);
        const d = watchDecision(
          { lastCost, maxCost: Number(link.providerCost), lowestSellUsd, productCurrency: p.currency, minMarginPercent: settings.minMarginPercent },
          offer,
        );
        if (d.action === 'skip') {
          if (d.reason === 'error') counts.errors++;
          else counts.unavailable++;
          return;
        }
        const base = { sku: p.sku, name: p.nameAr, productId: p.id, from: lastCost, to: d.price, sellUsd: lowestSellUsd, marginPercent: d.marginPercent };
        try {
          if (d.action === 'freeze') {
            await this.freeze(link.id, p, d.price, lowestSellUsd, d.marginPercent, settings.minMarginPercent);
            counts.frozen++;
            changes.push({ ...base, action: 'frozen' });
          } else {
            if (d.price !== lastCost) await this.prisma.product.update({ where: { id: p.id }, data: { costPrice: d.price } });
            if (d.action === 'raise_limit' && d.newMaxCost) {
              await this.prisma.productProvider.update({ where: { id: link.id }, data: { providerCost: d.newMaxCost } });
              counts.limitRaised++;
              changes.push({ ...base, action: 'limit_raised' });
            } else counts.ok++;
          }
          if (d.rose && d.action !== 'freeze') {
            counts.rose++;
            changes.push({ ...base, action: 'rose' });
            await this.staff.notify({
              type: 'supplier.price_rose',
              priority: 'NORMAL',
              title: `ارتفع سعر المورّد: ${p.nameAr}`,
              body: `صار ${d.price.toFixed(2)}$ بدل ${lastCost!.toFixed(2)}$. سعر بيعك لم يتغيّر (${lowestSellUsd.toFixed(2)}$)، وربحك الآن ${d.marginPercent}%.`,
              link: `/products/${p.id}`,
              dedupeKey: `supplier.price_rose:${p.id}`,
              entityType: 'Product',
              entityId: p.id,
              data: { sku: p.sku, from: lastCost, to: d.price, sellUsd: lowestSellUsd, marginPercent: d.marginPercent },
            });
          }
        } catch (e) {
          counts.errors++;
          this.log.warn(`price watch ${p.sku}: ${(e as Error).message}`);
        }
      });
    }

    const summary = {
      at: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      trigger,
      minMarginPercent: settings.minMarginPercent,
      ...counts,
      changes: changes.slice(0, 200),
    };
    await this.prisma.systemSetting.upsert({
      where: { key: PRICE_WATCH_LAST_KEY },
      create: { key: PRICE_WATCH_LAST_KEY, group: 'providers', value: summary as Prisma.InputJsonValue },
      update: { value: summary as Prisma.InputJsonValue },
    });
    if (counts.frozen || counts.rose || counts.limitRaised) {
      await this.prisma.auditLog.create({
        data: {
          userId: actorId, action: 'providers.price_watch', entityType: 'SystemSetting', entityId: PRICE_WATCH_KEY,
          after: { trigger, ...counts, changes: changes.slice(0, 200) } as Prisma.InputJsonValue,
        },
      });
    }
    this.log.log(`price watch: checked ${counts.checked}, rose ${counts.rose}, frozen ${counts.frozen}, limit raised ${counts.limitRaised}`);
    return summary;
  }

  /** يوقف بيع المنتج: يخفيه عن الزبائن ويعلّمه، وينبّه المالك تنبيهًا عاجلًا. لا يمس سعر البيع. */
  private async freeze(
    linkId: string,
    p: { id: string; sku: string; nameAr: string; metadata: Prisma.JsonValue },
    price: number,
    sellUsd: number,
    marginPercent: number,
    minMarginPercent: number,
  ) {
    const meta = p.metadata && typeof p.metadata === 'object' && !Array.isArray(p.metadata) ? p.metadata : {};
    const autoFrozen = { at: new Date().toISOString(), supplierPrice: price, sellUsd, marginPercent, minMarginPercent };
    await this.prisma.product.update({
      where: { id: p.id },
      data: { isActive: false, costPrice: price, metadata: { ...meta, autoFrozen } as Prisma.InputJsonValue },
    });
    await this.prisma.auditLog.create({
      data: {
        action: 'product.auto_frozen', entityType: 'Product', entityId: p.id,
        after: { sku: p.sku, linkId, ...autoFrozen } as Prisma.InputJsonValue,
      },
    });
    await this.staff.notify({
      type: 'supplier.product_frozen',
      priority: 'URGENT',
      title: `جُمِّد منتج لأن ربحه صار ضعيفًا: ${p.nameAr}`,
      body:
        `سعر المورّد الآن ${price.toFixed(2)}$ وسعر بيعك ${sellUsd.toFixed(2)}$ (ربح ${marginPercent}%، والحد ${minMarginPercent}%). ` +
        'أُخفي المنتج عن الزبائن ولم يتغيّر سعره. لإعادته: «المورّدون» ← «أظهر وفعّل» (يرفع سعر البيع ليبقى ربحك 10%).',
      link: '/suppliers',
      dedupeKey: `supplier.product_frozen:${p.id}`,
      entityType: 'Product',
      entityId: p.id,
      data: { sku: p.sku, ...autoFrozen },
    });
  }
}
