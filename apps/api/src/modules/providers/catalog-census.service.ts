import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { ProviderRegistry } from './provider-registry.service';
import { GamesDropAdapter } from './adapters/gamesdrop.adapter';
import { ProviderHttpError } from './adapters/base-http.adapter';
import { BRAND_CHECK_KEY, brandCheck, CENSUS_KEY, census, OPERATOR_BRANDS, OPERATOR_CHECK_KEY, WANTED_BRANDS, type CensusOffer } from './catalog-census';

/** فئات GamesDrop الموثّقة؛ كل ما لا يدخل فيها يظهر في «أخرى». */
export const CATEGORIES = ['Top Up', 'Gift Cards'] as const;
const PAGE = 1000;
/** حدّ أمان: لا يُقرأ أكثر من هذا من الصفحات لكل فئة. */
const MAX_PAGES = 30;
/** محاولات قراءة الصفحة الواحدة وانتظار ما بينها: مهلة صفحة واحدة لا تُسقط القراءة كلها. */
const PAGE_ATTEMPTS = 3;
const RETRY_WAIT_MS = [5_000, 15_000];

/** يعيد المحاولة عند الأخطاء المؤقتة فقط (مهلة، 429، 5xx). */
export async function withRetry<T>(fn: () => Promise<T>, attempts = PAGE_ATTEMPTS, waits = RETRY_WAIT_MS): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const retryable = e instanceof ProviderHttpError ? e.retryable : false;
      if (!retryable || i >= attempts) throw e;
      await new Promise((r) => setTimeout(r, waits[Math.min(i - 1, waits.length - 1)] ?? 0));
    }
  }
}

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

  /** هل بقي فحص علامات لم يُجرَ بعد؟ */
  async hasPendingChecks() {
    const done = await this.prisma.systemSetting.count({ where: { key: { in: [BRAND_CHECK_KEY, OPERATOR_CHECK_KEY] } } });
    return done < 2;
  }

  /**
   * العلامات (v1) وشركات الاتصال (v2) التي طلبها المالك: كل فحص مرة واحدة، يُحفظ ويُكتب في السجل.
   * يُستدعى بالكتالوج الذي قرأه BulkCatalogService (قراءة كاملة واحدة: ذاكرة الخادم محدودة).
   */
  async brandChecks(providerId: string, unique: CensusOffer[]) {
    const pending: Array<[string, ReadonlyArray<[string, RegExp]>]> = [];
    for (const [key, wanted] of [[BRAND_CHECK_KEY, WANTED_BRANDS], [OPERATOR_CHECK_KEY, OPERATOR_BRANDS]] as const) {
      if (!(await this.prisma.systemSetting.findUnique({ where: { key } }))) pending.push([key, wanted]);
    }
    if (!pending.length) return null;
    const linked = new Set((await this.prisma.productProvider.findMany({
      where: { providerId }, select: { providerSku: true },
    })).map((l) => l.providerSku));
    const results: Record<string, unknown> = {};
    for (const [key, wanted] of pending) {
      const result = { at: new Date().toISOString(), brands: brandCheck(unique, linked, wanted) };
      await this.prisma.systemSetting.create({
        data: { key, group: 'providers', value: result as Prisma.InputJsonValue, description: 'العلامات المطلوبة عند المورّد' },
      });
      for (const [name, b] of Object.entries(result.brands)) this.log.log(`brand check ${name} ${JSON.stringify(b)}`);
      results[key] = result;
    }
    return results;
  }

  /** آخر قراءة للكتالوج (أو جارية): القراءة التالية تنتظرها. */
  private catalogLock: Promise<unknown> = Promise.resolve();

  /**
   * كتالوج GamesDrop كاملًا لبلد الحساب (قراءة فقط)، كل عرض مرة واحدة مع فئته.
   * قراءة واحدة في كل وقت: الإحصاء والإضافة والأقسام الكبيرة تبدأ بعد الإقلاع بدقائق متقاربة،
   * وكل قراءة كاملة تحمل عشرات آلاف العروض في ذاكرة خادم محدودة (512MB).
   * @param maxPages حدّ الصفحات لكل فئة (1000 عرض للصفحة)؛ مفاتيح ستيم تحتاج القائمة كلها.
   */
  readCatalog(categories: ReadonlyArray<string | null> = [...CATEGORIES, null], maxPages = MAX_PAGES) {
    const read = this.catalogLock.then(() => this.readCatalogNow(categories, maxPages));
    // فشل قراءة لا يمنع التالية
    this.catalogLock = read.catch(() => undefined);
    return read;
  }

  private async readCatalogNow(categories: ReadonlyArray<string | null>, maxPages: number) {
    const provider = await this.prisma.provider.findFirst({ where: { code: 'gamesdrop', isActive: true }, select: { id: true } });
    if (!provider) return null;
    const { adapter, creds } = await this.registry.credentialsFor(provider.id);
    if (!(adapter instanceof GamesDropAdapter)) return null;

    // كل عرض مرة واحدة أثناء القراءة: ما ظهر في فئة موثّقة يُحسب بها، لا في «أخرى» (الكل يُقرأ أخيرًا)
    const unique: CensusOffer[] = [];
    const seen = new Set<string>();
    const reported: Record<string, number> = {};
    for (const category of categories) {
      const label = category ?? 'all';
      for (let page = 1; page <= maxPages; page++) {
        const res = await withRetry(() => adapter.searchCatalog(creds, { page, limit: PAGE, strict: true, ...(category && { category }) }));
        if (page === 1) reported[label] = res.total;
        // «الكل» يُقرأ لمعرفة ما ليس في الفئتين فقط
        for (const o of res.offers) {
          if (seen.has(o.sku)) continue;
          seen.add(o.sku);
          unique.push({ ...o, category: category ?? 'other' });
        }
        // count قد يزيد على ما يُعاد (المورّد يحذف ما لا يجتاز فحص السعر)، فيُقرأ حتى نهاية العدد
        if (res.offers.length === 0 || page * PAGE >= res.total) break;
      }
    }
    return { provider, creds, reported, unique };
  }
}
