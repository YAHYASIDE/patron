import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { PricingContext, PricingService } from './pricing.service';
import { TrialModeService } from './trial-mode.service';
import { visibleWhere } from './trial-mode';
import { ACTIVE_LINKS_WHERE, WHOLESALE_KEY, WholesaleSettings, readWholesale, wholesaleCostBase, wholesaleUnitPrice } from './wholesale';

/** مدة حفظ الإعداد في الذاكرة: كل عرض سعر يسأل عنه. */
const CACHE_MS = 10_000;

/** شروط الجملة لمندوب مؤهّل الآن. */
export interface WholesaleTerms {
  agentId: string;
  marginPercent: Prisma.Decimal;
  minMarginPercent: Prisma.Decimal;
}

/** سياق تسعير الجملة لعرض سعر واحد: الشروط وعملة الطلب وسعر صرفها مع هامش الصرف. */
export interface WholesaleQuoteContext {
  terms: WholesaleTerms;
  ctx: PricingContext;
}

/**
 * سعر الجملة للمندوبين: الإعداد العام (agents.wholesale) مع سجل تدقيق، ومن يستحقه الآن، وتسعير قطعة.
 * لا يمسّ قوائم الكتالوج العامة المخزّنة مؤقتًا: سعر الجملة يُحسب لكل مندوب في عرض السعر و/agent/prices فقط.
 */
@Injectable()
export class WholesaleService {
  private cache: { value: WholesaleSettings; until: number } | null = null;

  constructor(
    private prisma: PrismaService,
    private pricing: PricingService,
    private audit: AuditService,
    @Optional() private trial?: TrialModeService,
  ) {}

  async settings(): Promise<WholesaleSettings> {
    if (this.cache && this.cache.until > Date.now()) return this.cache.value;
    const row = await this.prisma.systemSetting.findUnique({ where: { key: WHOLESALE_KEY } });
    const value = readWholesale(row?.value);
    this.cache = { value, until: Date.now() + CACHE_MS };
    return value;
  }

  async setSettings(input: WholesaleSettings, actorId: string): Promise<WholesaleSettings> {
    const next = readWholesale(input);
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.systemSetting.findUnique({ where: { key: WHOLESALE_KEY } });
      const before = readWholesale(row?.value);
      const value = { ...next } as unknown as Prisma.InputJsonValue;
      await tx.systemSetting.upsert({
        where: { key: WHOLESALE_KEY },
        create: { key: WHOLESALE_KEY, group: 'agents', value, description: 'سعر الجملة للمندوبين: التفعيل والهامش والحد الأدنى' },
        update: { value },
      });
      await this.audit.record(tx, { actorId, action: 'agents.wholesale_settings', entityType: 'SystemSetting', entityId: WHOLESALE_KEY, before, after: next });
    });
    this.cache = { value: next, until: Date.now() + CACHE_MS };
    return next;
  }

  /** شروط الجملة لهذا الحساب، أو null: الإعداد العام مطفأ، أو ليس مندوبًا نشطًا مفعّلًا له سعر الجملة. */
  async termsFor(userId: string): Promise<WholesaleTerms | null> {
    const settings = await this.settings();
    if (!settings.enabled) return null;
    const agent = await this.prisma.agent.findUnique({
      where: { userId },
      select: { id: true, isActive: true, wholesaleEnabled: true, wholesaleMarginPercent: true },
    });
    if (!agent || !agent.isActive || !agent.wholesaleEnabled) return null;
    const min = new Prisma.Decimal(settings.minMarginPercent);
    const own = agent.wholesaleMarginPercent ?? new Prisma.Decimal(settings.marginPercent);
    return { agentId: agent.id, marginPercent: Prisma.Decimal.max(own, min), minMarginPercent: min };
  }

  /** سياق عرض سعر بالجملة بعملة الطلب، أو null إن لم يستحقه الحساب. */
  async quoteContext(userId: string, currency: string): Promise<WholesaleQuoteContext | null> {
    const terms = await this.termsFor(userId);
    if (!terms) return null;
    return { terms, ctx: await this.pricing.pricingContext(currency) };
  }

  /** أعلى تكلفة ممكنة للقطعة (لسعر الجملة): أعلى providerCost بين الروابط النشطة، وبلا روابط: costPrice. */
  async costBase(productId: string, costPrice: Prisma.Decimal | null): Promise<Prisma.Decimal> {
    const links = await this.prisma.productProvider.findMany({ where: { productId, ...ACTIVE_LINKS_WHERE }, select: { providerCost: true } });
    return wholesaleCostBase(links.map((l) => l.providerCost), links.length ? null : costPrice);
  }

  /** سعر قطعة بالجملة من سعر الزبون وأعلى تكلفة ممكنة (costBase). */
  unitPrice(w: WholesaleQuoteContext, line: { retailAmount: Prisma.Decimal; unitCostBase: Prisma.Decimal }) {
    return wholesaleUnitPrice({
      ...line,
      marginPercent: w.terms.marginPercent,
      minMarginPercent: w.terms.minMarginPercent,
      rate: w.ctx.rate.mul(w.ctx.markup),
      currency: w.ctx.currency,
    });
  }

  /**
   * أسعار الجملة لمنتجات يعرضها المتجر لمندوب: سعر الجملة وسعر البيع المقترح (سعر الزبون) والربح بينهما.
   * لا يُرجع التكلفة أبدًا.
   */
  async pricesFor(userId: string, productIds: string[], currency: string) {
    const w = await this.quoteContext(userId, currency);
    if (!w) {
      throw new ForbiddenException({ message: 'سعر الجملة غير مفعّل لحسابك', error: 'WHOLESALE_OFF' });
    }
    const trial = (await this.trial?.enabled()) ?? false;
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds }, deletedAt: null, ...visibleWhere(trial) },
      select: {
        id: true, sellPrice: true, discountPercent: true, costPrice: true,
        prices: { where: { currencyCode: currency, isActive: true }, select: { currencyCode: true, sellPrice: true, isActive: true } },
        // كل الروابط التي قد يشتري منها المحرّك: التكلفة هي أغلاها (كما في عرض السعر)
        providers: { where: ACTIVE_LINKS_WHERE, select: { providerCost: true } },
      },
    });
    return Promise.all(
      products.map(async (p) => {
        const retail = await this.pricing.priceLoadedProduct(p, currency, w.ctx);
        const unitCostBase = wholesaleCostBase(p.providers.map((l) => l.providerCost), p.providers.length ? null : p.costPrice);
        const { amount } = this.unitPrice(w, { retailAmount: retail.amount, unitCostBase });
        return {
          productId: p.id,
          currency,
          wholesale: amount.toString(),
          retail: retail.amount.toString(),
          profit: retail.amount.minus(amount).toString(),
        };
      }),
    );
  }
}
