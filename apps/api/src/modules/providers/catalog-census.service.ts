import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { ProviderRegistry } from './provider-registry.service';
import { GamesDropAdapter } from './adapters/gamesdrop.adapter';
import { BRAND_CHECK_KEY, brandCheck, CENSUS_KEY, census, type CensusOffer } from './catalog-census';

/** فئات GamesDrop الموثّقة؛ كل ما لا يدخل فيها يظهر في «أخرى». */
export const CATEGORIES = ['Top Up', 'Gift Cards'] as const;
const PAGE = 1000;
/** حدّ أمان: لا يُقرأ أكثر من هذا من الصفحات لكل فئة. */
const MAX_PAGES = 30;

/**
 * إحصاء كتالوج المورّد (قراءة فقط، لا شراء ولا كتابة على المنتجات). يعمل مرة واحدة بعد التشغيل
 * إن لم يكن محفوظًا، ويحفظ النتيجة في system_settings ويكتبها في السجل دون أي سر، ليُقرَّر
 * بعدها ماذا يُضاف إلى المتجر.
 */
@Injectable()
export class CatalogCensusService implements OnApplicationBootstrap {
  private readonly log = new Logger(CatalogCensusService.name);

  constructor(private prisma: PrismaService, private registry: ProviderRegistry) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    // بعد دقيقة من التشغيل حتى لا يزاحم بدء الخدمة
    setTimeout(() => {
      void this.runOnce()
        .then(() => this.brandCheckOnce())
        .catch((e) => this.log.warn(`catalog census failed: ${(e as Error).message}`));
    }, 60_000).unref();
  }

  async runOnce() {
    if (await this.prisma.systemSetting.findUnique({ where: { key: CENSUS_KEY } })) return null;
    return this.run();
  }

  async run() {
    const read = await this.readCatalog();
    if (!read) return null;
    const { provider, creds, reported, unique } = read;
    const linked = new Set((await this.prisma.productProvider.findMany({
      where: { providerId: provider.id }, select: { providerSku: true },
    })).map((l) => l.providerSku));
    const result = { at: new Date().toISOString(), country: creds.config?.countryCode ?? 'MR', reported, ...census(unique, linked) };
    await this.prisma.systemSetting.upsert({
      where: { key: CENSUS_KEY },
      create: { key: CENSUS_KEY, group: 'providers', value: result as Prisma.InputJsonValue, description: 'إحصاء كتالوج المورّد' },
      update: { value: result as Prisma.InputJsonValue },
    });
    this.log.log(`catalog census ${JSON.stringify(result)}`);
    return result;
  }

  /** العلامات التي طلبها المالك: مرة واحدة، تُحفظ وتُكتب في السجل. قراءة فقط. */
  async brandCheckOnce() {
    if (await this.prisma.systemSetting.findUnique({ where: { key: BRAND_CHECK_KEY } })) return null;
    const read = await this.readCatalog();
    if (!read) return null;
    const linked = new Set((await this.prisma.productProvider.findMany({
      where: { providerId: read.provider.id }, select: { providerSku: true },
    })).map((l) => l.providerSku));
    const result = { at: new Date().toISOString(), brands: brandCheck(read.unique, linked) };
    await this.prisma.systemSetting.create({
      data: { key: BRAND_CHECK_KEY, group: 'providers', value: result as Prisma.InputJsonValue, description: 'العلامات المطلوبة عند المورّد' },
    });
    for (const [name, b] of Object.entries(result.brands)) this.log.log(`brand check ${name} ${JSON.stringify(b)}`);
    return result;
  }

  /**
   * كتالوج GamesDrop كاملًا لبلد الحساب (قراءة فقط)، كل عرض مرة واحدة مع فئته.
   * @param maxPages حدّ الصفحات لكل فئة (1000 عرض للصفحة)؛ مفاتيح ستيم تحتاج القائمة كلها.
   */
  async readCatalog(categories: ReadonlyArray<string | null> = [...CATEGORIES, null], maxPages = MAX_PAGES) {
    const provider = await this.prisma.provider.findFirst({ where: { code: 'gamesdrop', isActive: true }, select: { id: true } });
    if (!provider) return null;
    const { adapter, creds } = await this.registry.credentialsFor(provider.id);
    if (!(adapter instanceof GamesDropAdapter)) return null;

    const rows: CensusOffer[] = [];
    const reported: Record<string, number> = {};
    for (const category of categories) {
      const label = category ?? 'all';
      for (let page = 1; page <= maxPages; page++) {
        const res = await adapter.searchCatalog(creds, { page, limit: PAGE, strict: true, ...(category && { category }) });
        if (page === 1) reported[label] = res.total;
        // «الكل» يُقرأ لمعرفة ما ليس في الفئتين فقط
        rows.push(...res.offers.map((o) => ({ ...o, category: category ?? 'other' })));
        // count قد يزيد على ما يُعاد (المورّد يحذف ما لا يجتاز فحص السعر)، فيُقرأ حتى نهاية العدد
        if (res.offers.length === 0 || page * PAGE >= res.total) break;
      }
    }
    // عرض ظهر في فئة موثّقة يُحسب بها، لا في «أخرى»
    const firstCategory = new Map<string, string>();
    for (const r of rows) if (!firstCategory.has(r.sku)) firstCategory.set(r.sku, r.category);
    const unique = rows.filter((r) => firstCategory.get(r.sku) === r.category);
    return { provider, creds, reported, unique };
  }
}
