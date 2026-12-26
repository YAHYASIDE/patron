import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { ProviderRegistry } from './provider-registry.service';
import { ReloadlyAdapter } from './adapters/reloadly.adapter';
import type { ProviderCredentials } from './adapters/provider-adapter.interface';
import { withRetry } from './catalog-census.service';
import {
  AIRTIME_COUNTRIES, brandKey, chunkLines, GiftAggregator, mauritaniaOperators, operatorRow, pageRows, RELOADLY_CENSUS_KEY,
  ShopIndex, shopRow, topOf, type OperatorRow, type Paged, type RlGiftProduct, type RlOperator,
} from './reloadly-census';

/** بعد الإقلاع بـ 12 دقيقة: بعد إحصاء GamesDrop والأقسام الكبيرة، فلا تتزاحم القراءات على خادم صغير. */
const BOOT_DELAY_MS = 12 * 60_000;
/** صفحات معتدلة الحجم، وحدّ أمان لعددها. */
const GIFT_PAGE = 200;
const MAX_GIFT_PAGES = 100;
const OPERATOR_PAGE = 200;
const MAX_OPERATOR_PAGES = 30;
/** منتجات المتجر تُقرأ من قاعدة البيانات بهذا الحجم. */
const DB_PAGE = 2000;
/** مفاتيح الألعاب ليست بطاقات تُقارن (آلاف المنتجات بلا فائدة هنا). */
const SKIP_CATEGORIES = ['pc-keys'];

/**
 * إحصاء كتالوج Reloadly ومقارنته بـ GamesDrop (قراءة فقط: لا شراء ولا تعديل على المنتجات).
 * يعمل مرة بعد الإقلاع إن لم تُحفظ نتيجة هذه النسخة، وعند الطلب من اللوحة. يحفظ الملخص في
 * system_settings ويكتب أسطرًا مختصرة في السجل، دون أي سر.
 */
@Injectable()
export class ReloadlyCensusService implements OnApplicationBootstrap {
  private readonly log = new Logger(ReloadlyCensusService.name);
  /** تشغيل جارٍ: الطلب الثاني ينتظره بدل قراءة ثانية متزامنة. */
  private running: Promise<Record<string, unknown> | null> | null = null;

  constructor(private prisma: PrismaService, private registry: ProviderRegistry) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => {
      void this.runOnce().catch((e) => this.log.warn(`reloadly census failed: ${(e as Error).message}`));
    }, BOOT_DELAY_MS).unref();
  }

  /** مرة واحدة لكل نسخة: لا شيء إن كانت النتيجة محفوظة. */
  async runOnce() {
    if (await this.prisma.systemSetting.findUnique({ where: { key: RELOADLY_CENSUS_KEY } })) return null;
    return this.run();
  }

  /** يعيد الإحصاء الآن (أو ينتظر الجاري) ويعيد الملخص المحفوظ. */
  run() {
    this.running ??= this.runNow().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runNow(): Promise<Record<string, unknown> | null> {
    const provider = await this.prisma.provider.findFirst({ where: { code: 'reloadly', isActive: true }, select: { id: true } });
    if (!provider) {
      this.log.log('reloadly census skipped: no active reloadly provider');
      return null;
    }
    const { adapter, creds } = await this.registry.credentialsFor(provider.id);
    if (!(adapter instanceof ReloadlyAdapter)) return null;
    const started = Date.now();
    const sandbox = adapter.isSandbox(creds);
    const errors: string[] = [];
    this.log.log(`reloadly census start ${JSON.stringify({ sandbox })}`);

    const airtime = await this.airtime(adapter, creds, errors);
    const operatorsByCountry = await this.operatorCounts(adapter, creds, errors);
    const shop = await this.shopIndex();
    const gifts = await this.giftCards(adapter, creds, shop, errors);

    const result = {
      at: new Date().toISOString(),
      durationMs: Date.now() - started,
      sandbox,
      note: sandbox
        ? 'وضع التجربة (sandbox): أسعار Reloadly وكتالوجه هنا قد لا تطابق الحساب الحقيقي؛ أعد الإحصاء بعد التحويل إلى الحساب الحقيقي قبل أي قرار.'
        : 'الحساب الحقيقي: الأسعار من كتالوج Reloadly الحي.',
      costBasis: 'Reloadly: المبلغ بعملة الحساب × (1 − الخصم%) + الرسوم الثابتة + نسبة الرسوم. GamesDrop: costPrice (آخر سعر معروف) للمنتج ذي المورّد الواحد، وإلا حدّ شراء رابط GamesDrop (providerCost)، ومنه كل منتج له أكثر من مورّد.',
      mauritania: mauritaniaOperators(airtime.MR ?? []),
      airtime,
      operatorsByCountry,
      ...gifts,
      errors: errors.slice(0, 50),
    };
    await this.prisma.systemSetting.upsert({
      where: { key: RELOADLY_CENSUS_KEY },
      create: { key: RELOADLY_CENSUS_KEY, group: 'providers', value: result as unknown as Prisma.InputJsonValue, description: 'إحصاء كتالوج Reloadly ومقارنته بـ GamesDrop' },
      update: { value: result as unknown as Prisma.InputJsonValue },
    });
    this.logSummary(result);
    return result;
  }

  /** مشغّلو الدول المطلوبة، دولة دولة؛ فشل دولة لا يوقف الباقي. */
  private async airtime(adapter: ReloadlyAdapter, creds: ProviderCredentials, errors: string[]) {
    const out: Record<string, OperatorRow[]> = {};
    for (const iso of AIRTIME_COUNTRIES) {
      try {
        const res = await withRetry(() => adapter.read<RlOperator[] | Paged<RlOperator>>(
          creds, 'topups', `/operators/countries/${iso}?includeBundles=true&includeData=true&includePin=true`,
        ));
        out[iso] = pageRows(res).map(operatorRow);
      } catch (e) {
        // 404 = لا مشغّلين لهذه الدولة عند Reloadly
        const status = (e as { status?: number }).status;
        out[iso] = [];
        if (status !== 404) errors.push(`airtime ${iso}: ${(e as Error).message}`.slice(0, 200));
      }
      for (const line of chunkLines(`reloadly airtime ${iso}`, out[iso])) this.log.log(line);
    }
    return out;
  }

  /** عدد المشغّلين في كل دولة (كل كتالوج الشحن، أعداد فقط). */
  private async operatorCounts(adapter: ReloadlyAdapter, creds: ProviderCredentials, errors: string[]) {
    const byCountry: Record<string, number> = {};
    let total = 0;
    try {
      for (let page = 1; page <= MAX_OPERATOR_PAGES; page++) {
        const res = await withRetry(() => adapter.read<Paged<RlOperator> | RlOperator[]>(
          creds, 'topups', `/operators?size=${OPERATOR_PAGE}&page=${page}&includeBundles=true&includeData=true&includePin=true`,
        ));
        const rows = pageRows(res);
        for (const op of rows) {
          total++;
          const iso = op.country?.isoName ?? '—';
          byCountry[iso] = (byCountry[iso] ?? 0) + 1;
        }
        const pages = Array.isArray(res) ? 1 : Number(res?.totalPages ?? 0);
        if (!rows.length || Array.isArray(res) || page >= pages) break;
      }
    } catch (e) {
      errors.push(`operators: ${(e as Error).message}`.slice(0, 200));
    }
    return { total, countries: Object.keys(byCountry).length, byCountry: topOf(byCountry, 300) };
  }

  /**
   * فهرس منتجات المتجر المربوطة بـ GamesDrop (بالدولار) وكل علامات المتجر، صفحةً صفحةً من قاعدة
   * البيانات بحقول قليلة؛ لا يُقرأ كتالوج GamesDrop نفسه (ذاكرة الخادم 512MB).
   */
  async shopIndex(): Promise<ShopIndex> {
    const index = new ShopIndex();
    let cursor: string | undefined;
    for (;;) {
      const rows = await this.prisma.product.findMany({
        where: { deletedAt: null, category: { slug: { notIn: SKIP_CATEGORIES } } },
        select: {
          id: true, sku: true, nameEn: true, currency: true, costPrice: true, metadata: true,
          game: { select: { nameEn: true } },
          providers: { where: { provider: { code: 'gamesdrop' } }, select: { providerCost: true }, take: 1 },
          _count: { select: { providers: true } },
        },
        orderBy: { id: 'asc' },
        take: DB_PAGE,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      for (const p of rows) {
        const meta = p.metadata as { cardBrand?: { key?: unknown } } | null;
        index.addBrand(typeof meta?.cardBrand?.key === 'string' ? meta.cardBrand.key : null);
        index.addBrand(brandKey(p.game?.nameEn));
        index.addBrand(brandKey(p.nameEn));
        const link = p.providers[0];
        if (!link) continue;
        // منتج له أكثر من مورّد: costPrice أرخصهم (قد لا يكون GamesDrop)، فيُقرأ حدّ رابط GamesDrop نفسه
        const multi = (p._count?.providers ?? 1) > 1;
        const row = shopRow({
          sku: p.sku, nameEn: p.nameEn, currency: p.currency.trim(), costPrice: multi ? null : p.costPrice, providerCost: link.providerCost,
          metadata: p.metadata, gameNameEn: p.game?.nameEn ?? null,
        });
        if (row) index.add(row);
      }
      if (rows.length < DB_PAGE) break;
      cursor = rows[rows.length - 1].id;
    }
    return index;
  }

  /** كتالوج البطاقات صفحةً صفحةً، يُجمع أثناء القراءة دون حفظ العروض. */
  private async giftCards(adapter: ReloadlyAdapter, creds: ProviderCredentials, shop: ShopIndex, errors: string[]) {
    const agg = new GiftAggregator(shop);
    const seen = new Set<number>();
    let reported: number | null = null;
    let pagesRead = 0;
    try {
      for (let page = 1; page <= MAX_GIFT_PAGES; page++) {
        const res = await withRetry(() => adapter.read<Paged<RlGiftProduct> | RlGiftProduct[]>(
          creds, 'giftcards', `/products?size=${GIFT_PAGE}&page=${page}`,
        ));
        pagesRead++;
        const rows = pageRows(res);
        if (page === 1 && !Array.isArray(res)) reported = res?.totalElements ?? null;
        for (const p of rows) {
          if (typeof p?.productId === 'number') {
            if (seen.has(p.productId)) continue;
            seen.add(p.productId);
          }
          agg.add(p);
        }
        const pages = Array.isArray(res) ? 1 : Number(res?.totalPages ?? 0);
        if (!rows.length || Array.isArray(res) || page >= pages) break;
      }
    } catch (e) {
      errors.push(`giftcards page ${pagesRead + 1}: ${(e as Error).message}`.slice(0, 200));
    }
    const s = agg.summary();
    return { ...s, giftcards: { reported, pagesRead, ...s.giftcards } };
  }

  /** أسطر السجل: ملخصات مختصرة، والقوائم مقسومة على أسطر أقصر من 8KB. */
  private logSummary(r: Record<string, unknown> & {
    giftcards: Record<string, unknown>; visa: unknown[]; compare: Record<string, unknown> & {
      topCheaperAtReloadly: unknown[]; topCheaperAtGamesDrop: unknown[]; missingBrands: unknown[];
    };
  }) {
    const { topBrands, byCountry, ...gift } = r.giftcards as { topBrands: Record<string, unknown>; byCountry: Record<string, number> };
    this.log.log(`reloadly mauritania ${JSON.stringify({ sandbox: r.sandbox, operators: r.mauritania })}`);
    this.log.log(`reloadly operators ${JSON.stringify(r.operatorsByCountry).slice(0, 7500)}`);
    this.log.log(`reloadly giftcards summary ${JSON.stringify({ sandbox: r.sandbox, ...gift }).slice(0, 7500)}`);
    this.log.log(`reloadly giftcards countries ${JSON.stringify(byCountry).slice(0, 7500)}`);
    for (const line of chunkLines('reloadly giftcards brands', Object.entries(topBrands).slice(0, 150))) this.log.log(line);
    for (const line of chunkLines('reloadly visa', r.visa)) this.log.log(line);
    const { topCheaperAtReloadly, topCheaperAtGamesDrop, missingBrands, ...stats } = r.compare;
    this.log.log(`reloadly compare ${JSON.stringify({ sandbox: r.sandbox, ...stats })}`);
    for (const line of chunkLines('reloadly compare cheaper-at-reloadly', topCheaperAtReloadly)) this.log.log(line);
    for (const line of chunkLines('reloadly compare cheaper-at-gamesdrop', topCheaperAtGamesDrop)) this.log.log(line);
    for (const line of chunkLines('reloadly compare missing-brands', missingBrands)) this.log.log(line);
    this.log.log(`reloadly census done ${JSON.stringify({ sandbox: r.sandbox, durationMs: r.durationMs, errors: r.errors })}`.slice(0, 7500));
  }
}
