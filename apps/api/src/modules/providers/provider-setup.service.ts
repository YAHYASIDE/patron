import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DeliveryMode, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { ProviderRegistry } from './provider-registry.service';
import { ProviderEngine } from './provider-engine.service';
import { isVoucherSku } from './prepaid-voucher-policy';
import { GamesDropAdapter } from './adapters/gamesdrop.adapter';
import { BRAND_SEARCH_PAGES, brandKeyOf, brandSearchTerm, draftFingerprint, draftPlan } from './gamesdrop-draft-plan';
import { activationStatus, afterDiscount, mapLimit, raisedPrices, type OfferNow } from './gamesdrop-activation';
import { hasCatalog, type CatalogOffer } from './adapters/provider-adapter.interface';
import { ProviderHttpError } from './adapters/base-http.adapter';
import { BULK_CATEGORIES } from './bulk-catalog.service';
import { ConnectProviderDto, LinkProductDto, NEEDS_SECRET, ProviderLimitsDto, SECRET_REQUIRED_MESSAGE } from './dto/provider-setup.dto';
import { GIFT_PREFIX, RELOADLY_TOPUPS_URL } from './adapters/reloadly.adapter';
import { BULKEPIN_BASE_URL } from './adapters/bulkepin.adapter';
import { FAZERCARDS_API_URL } from './adapters/fazercards.adapter';
import { rememberUnlinked } from './reloadly-giftcards.service';
import { currencyStepsOf, usdRatesOf } from './price-context';
import { priceLockOf } from './price-follow';
import { CAP_STOP_KEY } from './provider-engine.service';
import { AUTO_STOP_KEYS } from '../catalog/products.service';
import { OWNER_HIDDEN } from '../catalog/trial-mode';

const DEFAULTS: Record<string, { name: string; baseUrl: string }> = {
  gamesdrop: { name: 'GamesDrop', baseUrl: 'https://partner.gamesdrop.io' },
  reloadly: { name: 'Reloadly', baseUrl: RELOADLY_TOPUPS_URL },
  bulkepin: { name: 'Bulk Epin', baseUrl: BULKEPIN_BASE_URL },
  fazercards: { name: 'FazerCards', baseUrl: FAZERCARDS_API_URL },
};

/** Why a supplier did not answer, as a short code the dashboard explains. */
/**
 * بيانات المنتج دون علامات الإيقاف الآلي (autoFrozen من القاعدة القديمة، lockedStop من تجميد سعر البيع،
 * priceJumpStop من قفزة السعر الكبيرة)؛
 * undefined إن لم تكن فيها. التجميد نفسه (priceLocked) يبقى.
 */
export function withoutAutoFrozen(metadata: Prisma.JsonValue | null | undefined): Prisma.InputJsonValue | undefined {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  if (!('autoFrozen' in metadata) && !('lockedStop' in metadata) && !('priceJumpStop' in metadata)) return undefined;
  const rest = { ...(metadata as Record<string, Prisma.JsonValue>) };
  delete rest.autoFrozen;
  delete rest.lockedStop;
  delete rest.priceJumpStop;
  return rest as Prisma.InputJsonValue;
}

/** علامة إيقاف الربط بسبب خصم فوق الحد لهذا المورّد، أو null. */
export function capStopOf(metadata: Prisma.JsonValue | null | undefined, providerId: string) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const all = (metadata as Record<string, unknown>)[CAP_STOP_KEY];
  const mark = all && typeof all === 'object' && !Array.isArray(all) ? (all as Record<string, unknown>)[providerId] : null;
  if (!mark || typeof mark !== 'object' || Array.isArray(mark)) return null;
  const m = mark as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return { at: typeof m.at === 'string' ? m.at : null, orderNumber: typeof m.orderNumber === 'string' ? m.orderNumber : null, unitPrice: n(m.unitPrice), cap: n(m.cap), hidProduct: m.hidProduct === true };
}

/**
 * هل أخفى المنتجَ إيقافُ هذا الربط وحده؟ علامة المورّد فيها hidProduct، ولا علامة إخفاء أخرى: لا مورّد آخر
 * أخفاه بالسبب نفسه، ولا إيقاف آلي آخر، ولا إخفاء من المالك.
 */
export function hiddenOnlyByCapStop(metadata: Prisma.JsonValue | null | undefined, providerId: string): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const m = metadata as Record<string, unknown>;
  const stops = m[CAP_STOP_KEY];
  if (!stops || typeof stops !== 'object' || Array.isArray(stops)) return false;
  const entries = Object.entries(stops as Record<string, unknown>);
  const hid = (v: unknown) => !!v && typeof v === 'object' && (v as { hidProduct?: unknown }).hidProduct === true;
  if (!entries.some(([id, v]) => id === providerId && hid(v))) return false;
  if (entries.some(([id, v]) => id !== providerId && hid(v))) return false;
  const others = [...AUTO_STOP_KEYS.filter((k) => k !== CAP_STOP_KEY), OWNER_HIDDEN];
  return !others.some((k) => m[k] !== undefined && m[k] !== null && m[k] !== false);
}

export type ConnectionProblem = {
  reason: 'invalid_token' | 'forbidden' | 'timeout' | 'unreachable' | 'supplier_error' | 'unexpected';
  /** The supplier's own error code (e.g. INVALID_TOKEN), or the HTTP status. Never the token. */
  code: string | null;
};

export function connectionProblem(err: unknown): ConnectionProblem {
  if (!(err instanceof ProviderHttpError)) return { reason: 'unexpected', code: null };
  const body = err.body as { error?: { code?: unknown } | unknown; errorCode?: unknown } | null;
  // GamesDrop: error أو error.code؛ Reloadly: errorCode
  const raw = body?.error ?? body?.errorCode;
  const supplierCode = typeof raw === 'string' ? raw : (raw as { code?: unknown } | undefined)?.code;
  // only a plain upper-case code is echoed: nothing the supplier writes can carry text into the page
  const code = typeof supplierCode === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(supplierCode) ? supplierCode : err.status ? String(err.status) : null;
  if (err.status === null) return { reason: /timed out/i.test(err.message) ? 'timeout' : 'unreachable', code };
  if (err.status === 401 || code === 'INVALID_TOKEN') return { reason: 'invalid_token', code };
  if (err.status === 403) return { reason: 'forbidden', code };
  if (err.status >= 500) return { reason: 'supplier_error', code };
  return { reason: 'unexpected', code };
}

/**
 * What the owner does from the dashboard to sell through a supplier:
 * connect the account (token stored encrypted), search the supplier's
 * catalog, link a product to an offer with the most it may cost, run the
 * supplier's documented test order, and only then switch a product to
 * automatic delivery. Nothing here buys real stock.
 */
@Injectable()
export class ProviderSetupService {
  constructor(
    private prisma: PrismaService,
    private registry: ProviderRegistry,
    private crypto: CryptoService,
    private engine: ProviderEngine,
    @Optional() private staff?: StaffNotificationsService,
  ) {}

  async connect(dto: ConnectProviderDto, actorId: string) {
    const def = DEFAULTS[dto.code];
    this.registry.getAdapter(dto.code); // an adapter must exist
    // المعرّف وحده لا يكفي لمورّد OAuth2: رفض واضح قبل أي حفظ
    const needsSecret = NEEDS_SECRET.has(dto.code);
    const secret = dto.apiSecret?.trim() ?? '';
    if (needsSecret && secret.length < 8) {
      throw new BadRequestException({ error: 'API_SECRET_REQUIRED', message: SECRET_REQUIRED_MESSAGE });
    }
    const existing = await this.prisma.provider.findUnique({ where: { code: dto.code } });
    const extra = {
      ...((existing?.extraConfig as Record<string, unknown> | null) ?? {}),
      ...(dto.countryCode && { countryCode: dto.countryCode }),
      ...(dto.dailyLimit !== undefined && { dailyLimit: dto.dailyLimit }),
      // وضع التجربة يُحفظ صراحةً في كل ربط، فإلغاء العلامة يعيد الخادم الحقيقي
      ...(needsSecret && { sandbox: dto.sandbox === true }),
    };
    const data = {
      apiKeyEnc: this.crypto.encrypt(dto.apiKey.trim()),
      ...(needsSecret && { apiSecretEnc: this.crypto.encrypt(secret) }),
      extraConfig: extra as Prisma.InputJsonValue,
      ...(dto.lowBalanceAlert !== undefined && { lowBalanceAlert: dto.lowBalanceAlert }),
      isHealthy: true,
    };
    const provider = existing
      // صف قديم بعنوان آخر (صف FazerCards الذي أنشأه الـseed بعنوان مُخمَّن) يُصحَّح إلى العنوان الموثّق
      ? await this.prisma.provider.update({ where: { id: existing.id }, data: { ...data, ...(existing.baseUrl !== def.baseUrl && { baseUrl: def.baseUrl }) } })
      : await this.prisma.provider.create({
          // a new supplier starts last in the failover order
          data: { code: dto.code, name: def.name, baseUrl: def.baseUrl, priority: 100, ...data },
        });
    await this.audit(actorId, existing ? 'providers.reconnect' : 'providers.connect', provider.id);
    return this.status(provider.id);
  }

  /** The connection as the dashboard shows it: never the token. */
  async status(providerId: string) {
    const p = await this.prisma.provider.findUnique({
      where: { id: providerId },
      include: { _count: { select: { products: true } } },
    });
    if (!p) throw new NotFoundException({ error: 'PROVIDER_NOT_FOUND', message: 'Unknown provider' });
    const extra = (p.extraConfig as Record<string, unknown> | null) ?? {};
    let balance: { balance: number; currency: string } | null = null;
    let healthy = false;
    let problem: ConnectionProblem | null = null;
    try {
      const { adapter, creds } = await this.registry.credentialsFor(p.id);
      balance = await adapter.getBalance(creds);
      healthy = true;
      await this.prisma.provider.update({
        where: { id: p.id },
        data: {
          balance: balance.balance,
          isHealthy: true,
          lastHealthCheckAt: new Date(),
          // the supplier's currency, so margins are only computed like-for-like
          extraConfig: { ...extra, currency: balance.currency } as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      problem = connectionProblem(err);
      await this.prisma.provider.update({ where: { id: p.id }, data: { isHealthy: false, lastHealthCheckAt: new Date() } });
    }
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      isActive: p.isActive,
      connected: healthy,
      problem,
      balance,
      lowBalanceAlert: p.lowBalanceAlert === null ? null : Number(p.lowBalanceAlert),
      dailyLimit: typeof extra.dailyLimit === 'number' ? extra.dailyLimit : null,
      spentToday: await this.engine.spentToday(p.id),
      countryCode: typeof extra.countryCode === 'string' ? extra.countryCode : 'MR',
      sandbox: extra.sandbox === true,
      linkedProducts: p._count.products,
    };
  }

  async setLimits(providerId: string, dto: ProviderLimitsDto, actorId: string) {
    const p = await this.prisma.provider.findUnique({ where: { id: providerId } });
    if (!p) throw new NotFoundException({ error: 'PROVIDER_NOT_FOUND', message: 'Unknown provider' });
    const extra = { ...((p.extraConfig as Record<string, unknown> | null) ?? {}) };
    if (dto.dailyLimit !== undefined) extra.dailyLimit = dto.dailyLimit;
    await this.prisma.provider.update({
      where: { id: p.id },
      data: {
        extraConfig: extra as Prisma.InputJsonValue,
        ...(dto.lowBalanceAlert !== undefined && { lowBalanceAlert: dto.lowBalanceAlert }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
    });
    await this.audit(actorId, 'providers.limits', p.id);
    return this.status(p.id);
  }

  async catalog(providerId: string, q: { search?: string; category?: string; page?: number }) {
    const { adapter, creds } = await this.registry.credentialsFor(providerId);
    if (!hasCatalog(adapter)) {
      throw new BadRequestException({ error: 'CATALOG_UNSUPPORTED', message: 'This supplier has no catalog search' });
    }
    const res = await adapter.searchCatalog(creds, q);
    const linked = await this.prisma.productProvider.findMany({
      where: { providerId, providerSku: { in: res.offers.map((o) => o.sku) } },
      select: { providerSku: true, productId: true },
    });
    const bySku = new Map(linked.map((l) => [l.providerSku, l.productId]));
    return {
      total: res.total,
      ...(res.hasMore !== undefined && { hasMore: res.hasMore }),
      offers: res.offers.map((o) => ({ ...o, linkedProductId: bySku.get(o.sku) ?? null })),
    };
  }

  /** منتجاتنا المرتبطة بهذا المورّد، مجمّعة بالعلامة كما يجمّعها المتجر. */
  private async brandsOf(providerId: string) {
    const rows = await this.prisma.productProvider.findMany({
      // الأقسام الكبيرة (آلاف المفاتيح والبطاقات) ليست علامات للمسودات، وتحميلها كلها يثقل الذاكرة
      where: { providerId, product: { deletedAt: null, NOT: { category: { slug: { in: BULK_CATEGORIES } } } } },
      select: {
        providerSku: true,
        product: {
          select: {
            id: true, sku: true, nameAr: true, nameEn: true, type: true, imageUrl: true,
            categoryId: true, gameId: true, currency: true, maxPerOrder: true, etaMinutes: true,
            game: { select: { slug: true, nameAr: true, nameEn: true } },
          },
        },
      },
    });
    const brands = new Map<string, { offers: Set<string>; products: (typeof rows)[number]['product'][] }>();
    for (const { providerSku, product } of rows) {
      const key = brandKeyOf({ sku: product.sku, gameSlug: product.game?.slug ?? null });
      const b = brands.get(key) ?? { offers: new Set<string>(), products: [] };
      b.offers.add(providerSku);
      b.products.push(product);
      brands.set(key, b);
    }
    return brands;
  }

  /** العلامات التي يبيعها المتجر عبر هذا المورّد، ليختار المالك منها. */
  async draftBrands(providerId: string) {
    const brands = await this.brandsOf(providerId);
    return [...brands.entries()]
      .map(([key, b]) => {
        const first = b.products[0];
        return {
          key,
          label: first.game?.nameAr ?? first.nameAr,
          linked: b.products.length,
          search: brandSearchTerm(b.products.map((p) => ({
            sku: p.sku, nameAr: p.nameAr, nameEn: p.nameEn, gameSlug: p.game?.slug ?? null, gameNameEn: p.game?.nameEn ?? null,
          }))),
        };
      })
      .filter((b) => b.search)
      .sort((a, b) => a.label.localeCompare(b.label, 'ar'));
  }

  async previewDrafts(providerId: string, brand: string) {
    const { adapter, creds } = await this.registry.credentialsFor(providerId);
    if (!(adapter instanceof GamesDropAdapter)) {
      throw new BadRequestException('الاستيراد متاح لحساب GamesDrop فقط.');
    }
    const b = (await this.brandsOf(providerId)).get(brand);
    if (!b) throw new NotFoundException('هذه العلامة غير مرتبطة بهذا المورّد.');
    const search = brandSearchTerm(b.products.map((p) => ({
      sku: p.sku, nameAr: p.nameAr, nameEn: p.nameEn, gameSlug: p.game?.slug ?? null, gameNameEn: p.game?.nameEn ?? null,
    })));
    if (!search) throw new BadRequestException('لا اسم يُبحث به عن هذه العلامة لدى المورّد.');

    // بلد الحساب فقط (موريتانيا عادةً): الشراء نفسه يتم بهذا البلد
    const rows: CatalogOffer[] = [];
    for (let page = 1; page <= BRAND_SEARCH_PAGES; page++) {
      const res = await adapter.searchCatalog(creds, { search, page, strict: true });
      rows.push(...res.offers);
      if (rows.length >= res.total || res.offers.length === 0) break;
    }
    const [links, gdSkus] = await Promise.all([
      this.prisma.productProvider.findMany({ where: { providerId }, select: { providerSku: true } }),
      this.prisma.product.findMany({ where: { sku: { startsWith: 'GD-' } }, select: { sku: true } }),
    ]);
    const taken = new Set(links.map((l) => l.providerSku));
    for (const { sku } of gdSkus) taken.add(sku.slice(3)); // مسودة سابقة، ولو حُذفت
    const plan = draftPlan(rows, b.offers, taken);

    const local = await this.localPrices(plan.offers.map((o) => o.sell));
    const offers = plan.offers.map((o, i) => ({ ...o, local: local[i] }));
    return {
      brand, search, anchors: plan.anchors, excluded: plan.excluded, duplicates: plan.duplicates, offers,
      fingerprint: draftFingerprint({ providerId, brand, offers }),
    };
  }

  /** تقدير بالأوقية والدينار الجزائري بسعر الصرف الحالي، مقرّبًا للأعلى بخطوة كل عملة. */
  private async localPrices(sells: number[]) {
    const now = new Date();
    const codes = ['MRU', 'DZD'] as const;
    const fx = await Promise.all(codes.map(async (quoteCurrency) => {
      const [currency, rate] = await Promise.all([
        this.prisma.currency.findUnique({ where: { code: quoteCurrency } }),
        this.prisma.fxRate.findFirst({
          where: { baseCurrency: 'USD', quoteCurrency, isActive: true, effectiveAt: { lte: now },
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
          orderBy: { effectiveAt: 'desc' },
        }),
      ]);
      return currency?.isActive && rate?.rate.gt(0)
        ? { rate: rate.rate, decimals: currency.decimals, step: currency.roundingStep } : null;
    }));
    return sells.map((sell) => Object.fromEntries(codes.map((code, i) => {
      const f = fx[i];
      if (!f) return [code, null];
      const step = f.step?.gt(0) ? f.step : new Prisma.Decimal(10).pow(-f.decimals);
      const price = new Prisma.Decimal(sell).times(f.rate).div(step).ceil().times(step);
      return [code, price.toDecimalPlaces(f.decimals, Prisma.Decimal.ROUND_CEIL).toFixed(f.decimals)];
    })) as Record<'MRU' | 'DZD', string | null>);
  }

  async saveDrafts(providerId: string, brand: string, fingerprint: string, actorId: string) {
    // تُعاد المعاينة قبل الحفظ حتى لا يُحفظ عرض تغيّر سعره أو توفره
    const plan = await this.previewDrafts(providerId, brand);
    if (plan.fingerprint !== fingerprint) {
      throw new ConflictException('تغيّرت العروض أو الأسعار. أعد المعاينة ثم احفظ.');
    }
    if (!plan.offers.length) return { created: 0 };
    // المسودة تأخذ لعبة العلامة وتصنيفها وصورتها، فتحمل خانة «معرّف اللاعب» نفسها
    const model = (await this.brandsOf(providerId)).get(brand)!.products[0];
    const label = model.game?.nameAr ?? model.nameAr;
    await this.prisma.$transaction(async (tx) => {
      for (const offer of plan.offers) {
        await tx.product.create({
          data: {
            sku: 'GD-' + offer.offerId,
            nameAr: `${label} — ${offer.title}`.slice(0, 200),
            nameEn: offer.title,
            type: model.type,
            categoryId: model.categoryId,
            gameId: model.gameId,
            imageUrl: model.imageUrl,
            currency: 'USD',
            maxPerOrder: model.maxPerOrder,
            etaMinutes: model.etaMinutes,
            delivery: DeliveryMode.MANUAL,
            costPrice: offer.cost,
            sellPrice: offer.sell,
            isActive: false,
            selfDelivery: false,
            metadata: { gamesdropDraft: { reviewRequired: true, brand, region: offer.region } },
            providers: {
              create: { providerId, providerSku: offer.offerId, providerCost: offer.maxCost, isActive: false },
            },
          },
        });
      }
      await tx.auditLog.create({
        data: {
          userId: actorId, action: 'providers.gamesdrop_drafts', entityType: 'Provider', entityId: providerId,
          after: { brand, created: plan.offers.length },
        },
      });
    }, { timeout: 30_000 });
    return { created: plan.offers.length };
  }

  /** مهلة الانتظار قبل كل إعادة سؤال للمورّد عن عرض لم يُجب عنه (تُقصَّر في الاختبارات). */
  retryDelaysMs = [1500, 4000];

  /**
   * «تفعيل كل المتوفّر»: يفحص كل منتج مربوط بالمورّد بسعره وتوفّره الآن (قراءة فقط)،
   * ويقول لكل واحد هل يُفعَّل أم لماذا لا. لا يكتب شيئًا ولا يشتري.
   * الأقسام الكبيرة (آلاف العروض) لا تُسأل عنها واحدًا واحدًا داخل طلب HTTP: أسعارها تُفحص يوميًا
   * من الكتالوج في BulkCatalogService، إلا روابط اختارها المالك بأسمائها (onlyLinkIds).
   */
  async activationPlan(providerId: string, onlyLinkIds?: string[]) {
    const { adapter, creds } = await this.registry.credentialsFor(providerId);
    if (!(adapter instanceof GamesDropAdapter)) {
      throw new BadRequestException('التفعيل الجماعي متاح لحساب GamesDrop فقط.');
    }
    const rows = await this.prisma.productProvider.findMany({
      where: {
        providerId,
        ...(onlyLinkIds
          ? { product: { deletedAt: null }, id: { in: onlyLinkIds } }
          : { product: { deletedAt: null, NOT: { category: { slug: { in: BULK_CATEGORIES } } } } }),
      },
      select: {
        id: true, providerSku: true, providerCost: true, isActive: true,
        product: {
          select: {
            id: true, sku: true, nameAr: true, isActive: true, delivery: true, sellPrice: true, currency: true, discountPercent: true,
            metadata: true, prices: { where: { isActive: true }, select: { id: true, currencyCode: true, sellPrice: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    const codes = [...new Set(rows.flatMap((r) => r.product.prices.map((p) => p.currencyCode)))];
    const [rates, steps] = await Promise.all([this.usdRates(codes), this.currencySteps(codes)]);

    // اثنان في الوقت نفسه فقط: المورّد يرفض الطلبات الكثيرة المتزامنة
    const items = await mapLimit(rows, 2, async (r) => {
      const p = r.product;
      const autoDelivery = p.delivery === DeliveryMode.AUTO_PROVIDER;
      // أقل ما يدفعه الزبون بالدولار: السعر الأساسي وكل سعر ثابت بعملة أخرى، بعد الخصم
      const sells = [afterDiscount(Number(p.sellPrice), p.discountPercent)];
      for (const fixed of p.prices) {
        const rate = rates.get(fixed.currencyCode);
        if (!rate) continue;
        sells.push(afterDiscount(Number(fixed.sellPrice), p.discountPercent) / rate);
      }
      const input = {
        linkActive: r.isActive, productActive: p.isActive, autoDelivery,
        maxCost: Number(r.providerCost), lowestSellUsd: Math.min(...sells), productCurrency: p.currency,
      };
      const checked = isVoucherSku(r.providerSku) || (r.isActive && autoDelivery && p.isActive) ? null : await this.quoteWithRetry(adapter, creds, r.providerSku);
      const offer = checked?.offer ?? null;
      const computed = activationStatus(input, offer);
      // سعر البيع المجمّد لا يرفعه التفعيل أيضًا: يُترك للمالك (يفكّ التجميد أو يعدّل السعر بنفسه)
      const status = isVoucherSku(r.providerSku) ? 'blocked' as const : computed === 'raise' && priceLockOf(p.metadata) ? 'locked' as const : computed;
      // «زد سعر البيع»: الأسعار التي سيضعها التفعيل، ليراها المالك قبل التأكيد
      const raise = status === 'raise' && offer?.ok
        ? raisedPrices(offer.price, {
          sellPrice: Number(p.sellPrice), discountPercent: p.discountPercent,
          fixed: p.prices.map((f) => ({ id: f.id, currencyCode: f.currencyCode, sellPrice: Number(f.sellPrice) })),
        }, rates, steps)
        : null;
      return {
        linkId: r.id,
        productId: p.id,
        sku: p.sku,
        name: p.nameAr,
        visible: p.isActive,
        offerId: r.providerSku,
        maxCost: input.maxCost,
        price: offer?.ok ? offer.price : null,
        lowestSellUsd: Math.round(input.lowestSellUsd * 100) / 100,
        status,
        priceLocked: !!priceLockOf(p.metadata),
        raise,
        /** سبب عدم الإجابة (مثل 429 أو timeout)، دون أي سر. */
        detail: checked?.detail ?? null,
      };
    });
    const counts = items.reduce<Record<string, number>>((m, i) => ({ ...m, [i.status]: (m[i.status] ?? 0) + 1 }), {});
    return { counts, items };
  }

  /** يسأل عن عرض واحد، ويعيد السؤال مرتين بعد مهلة إن لم يُجب المورّد (ازدحام أو انقطاع). */
  async quoteWithRetry(adapter: GamesDropAdapter, creds: Parameters<GamesDropAdapter['quoteOffer']>[0], sku: string) {
    let last: unknown;
    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt++) {
      try {
        return { offer: (await adapter.quoteOffer(creds, sku)) as OfferNow, detail: null };
      } catch (err) {
        last = err;
        const wait = this.retryDelaysMs[attempt];
        if (wait !== undefined) await new Promise((r) => setTimeout(r, wait));
      }
    }
    const problem = connectionProblem(last);
    return { offer: { ok: false, reason: 'error' } as OfferNow, detail: problem.code ?? problem.reason };
  }

  /**
   * يُظهر ويشغّل الشراء التلقائي لما رآه المالك «جاهزًا». يعيد فحص هذه المنتجات وحدها
   * الآن، ويفعّل منها ما بقي جاهزًا فقط (سعر المورّد ضمن أقصى التكلفة وتحت سعر البيع)،
   * ويعيد ما تُرك مع سببه. لا يشتري شيئًا الآن؛ الشراء بعد تأكيد دفع زبون فقط.
   */
  async activateAvailable(providerId: string, linkIds: string[], actorId: string) {
    const provider = await this.prisma.provider.findUnique({ where: { id: providerId }, select: { isActive: true } });
    if (!provider) throw new NotFoundException({ error: 'PROVIDER_NOT_FOUND', message: 'Unknown provider' });
    if (!provider.isActive) throw new BadRequestException({ error: 'PROVIDER_INACTIVE', message: 'شغّل المورّد أولًا.' });
    const plan = await this.activationPlan(providerId, linkIds);
    const ready = plan.items.filter((i) => i.status === 'ready' || (i.status === 'raise' && i.raise));
    const skipped = plan.items.filter((i) => !ready.includes(i) && i.status !== 'already');
    const raised = ready.filter((i) => i.raise).map((i) => ({
      sku: i.sku, cost: i.price, sellUsd: i.raise!.sellPrice, maxCost: i.raise!.maxCost,
      fixed: i.raise!.fixed.map((f) => ({ currency: f.currencyCode, from: f.from, to: f.to })),
    }));
    if (ready.length) {
      await this.prisma.$transaction(async (tx) => {
        for (const item of ready) {
          const r = item.raise;
          await tx.productProvider.update({
            where: { id: item.linkId },
            data: { isActive: true, ...(r && { providerCost: r.maxCost }) },
          });
          const frozen = await tx.product.findUnique({ where: { id: item.productId }, select: { metadata: true } });
          await tx.product.update({
            where: { id: item.productId },
            data: {
              delivery: DeliveryMode.AUTO_PROVIDER, isActive: true,
              ...(r && { sellPrice: r.sellPrice, costPrice: item.price! }),
              // تفعيل المالك يرفع علامات الإيقاف الآلي (القاعدة القديمة وإيقاف التجميد)
              ...(withoutAutoFrozen(frozen?.metadata) !== undefined && { metadata: withoutAutoFrozen(frozen?.metadata) }),
            },
          });
          for (const f of r?.fixed ?? []) await tx.productPrice.update({ where: { id: f.id }, data: { sellPrice: f.to } });
        }
        await tx.auditLog.create({
          data: {
            userId: actorId, action: 'providers.activate_available', entityType: 'Provider', entityId: providerId,
            after: { activated: ready.length, skus: ready.map((i) => i.sku), skipped: skipped.length, raised },
          },
        });
      }, { timeout: 30_000 });
      // المنتج عاد للبيع: تنبيه «جُمِّد» لم يعد يحتاج المالك
      for (const item of ready) {
        await this.staff?.resolve(`supplier.product_frozen:${item.productId}`);
        await this.staff?.resolve(`supplier.locked_stop:${item.productId}`);
        await this.staff?.resolve(`supplier.price_jump:${item.productId}`);
      }
    }
    return {
      activated: ready.length,
      raised: raised.length,
      skipped: skipped.map((i) => ({ sku: i.sku, name: i.name, status: i.status })),
    };
  }

  /** خطوة تقريب كل عملة (الأوقية 1 مثلًا). */
  private currencySteps(codes: string[]) {
    return currencyStepsOf(this.prisma, codes);
  }

  /** سعر الدولار الحالي بكل عملة (كم وحدة منها في الدولار). */
  usdRates(codes: string[]) {
    return usdRatesOf(this.prisma, codes);
  }

  /**
   * Our products linked to this supplier, with the margin at today's prices.
   * @param onlyId رابط واحد بعينه (بعد الربط) بدل تحميل آلاف الروابط للبحث عنه.
   */
  async links(providerId: string, onlyId?: string) {
    // عملة المورّد تُقرأ مرة واحدة، لا مع كل رابط
    const [provider, rows] = await Promise.all([
      this.prisma.provider.findUnique({ where: { id: providerId }, select: { extraConfig: true } }),
      this.prisma.productProvider.findMany({
        where: { providerId, ...(onlyId && { id: onlyId }) },
        include: { product: { select: { id: true, nameAr: true, sku: true, sellPrice: true, currency: true, delivery: true, metadata: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const supplierCurrency = (provider?.extraConfig as { currency?: string } | null)?.currency ?? null;
    return rows.map((r) => {
      const sell = Number(r.product.sellPrice);
      const cost = Number(r.providerCost);
      return {
        id: r.id,
        productId: r.productId,
        productName: r.product.nameAr,
        productSku: r.product.sku,
        sellPrice: sell,
        sellCurrency: r.product.currency,
        providerSku: r.providerSku,
        providerCost: cost,
        providerCurrency: supplierCurrency,
        // a margin across two currencies would be a made-up number
        margin: supplierCurrency === r.product.currency ? Math.round((sell - cost) * 10_000) / 10_000 : null,
        autoDelivery: r.isActive && r.product.delivery === DeliveryMode.AUTO_PROVIDER,
        /** شارة «سعر مجمّد»: الفحص اليومي لا يغيّر سعر بيعه. */
        priceLocked: !!priceLockOf(r.product.metadata),
        /** أوقفه المحرّك لأن المورّد خصم أكثر من الحد (يزول بإعادة تفعيل التسليم التلقائي). */
        capStop: capStopOf(r.product.metadata, providerId),
      };
    });
  }

  /**
   * Link a product to a supplier offer. The link starts OFF: the product keeps
   * its current (manual) delivery until the owner switches automatic delivery on.
   */
  async link(providerId: string, dto: LinkProductDto, actorId: string) {
    const product = await this.prisma.product.findUnique({ where: { id: dto.productId }, select: { id: true, sku: true } });
    if (!product) throw new NotFoundException({ error: 'PRODUCT_NOT_FOUND', message: 'Unknown product' });
    if (isVoucherSku(product.sku) || isVoucherSku(dto.providerSku)) throw new BadRequestException('استعمل صفحة تفعيل قسائم الدفع المخصصة.');
    try {
      const row = await this.prisma.productProvider.upsert({
        where: { productId_providerId: { productId: dto.productId, providerId } },
        update: { providerSku: dto.providerSku, providerCost: dto.providerCost, ...(dto.priority !== undefined && { priority: dto.priority }) },
        create: {
          productId: dto.productId,
          providerId,
          providerSku: dto.providerSku,
          providerCost: dto.providerCost,
          priority: dto.priority ?? 0,
          isActive: false,
        },
      });
      await this.audit(actorId, 'providers.link_product', row.id);
      return (await this.links(providerId, row.id))[0];
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException({ error: 'OFFER_ALREADY_LINKED', message: 'This supplier offer is linked to another product' });
      }
      throw e;
    }
  }

  async unlink(linkId: string, actorId: string) {
    const row = await this.prisma.productProvider.findUnique({ where: { id: linkId } });
    if (!row) throw new NotFoundException({ error: 'LINK_NOT_FOUND', message: 'Unknown link' });
    await this.setAuto(linkId, false, actorId);
    // ربط بطاقة Reloadly حذفه المالك: لا يعيده الربط اليومي أبدًا
    if (row.providerSku.startsWith(GIFT_PREFIX)) {
      const provider = await this.prisma.provider.findUnique({ where: { id: row.providerId }, select: { code: true } });
      if (provider?.code === 'reloadly') await rememberUnlinked(this.prisma, row.productId);
    }
    // ربط حذفه المالك لا يعيده «كل منتجات الشحن من المورّدين» (ولا يُنشئ بديلًا عنه): يُحفظ في المنتج
    const unlinked = JSON.stringify({ at: new Date().toISOString(), sku: row.providerSku });
    await this.prisma.$executeRaw`
      UPDATE products SET metadata = COALESCE(metadata, '{}'::jsonb)
        || jsonb_build_object('supplierUnlinked', COALESCE(metadata->'supplierUnlinked', '{}'::jsonb) || jsonb_build_object(${row.providerId}::text, ${unlinked}::jsonb)),
        "updatedAt" = now()
      WHERE id = ${row.productId}::uuid`;
    await this.prisma.productProvider.delete({ where: { id: linkId } });
    await this.audit(actorId, 'providers.unlink_product', linkId);
    return { ok: true };
  }

  /**
   * Automatic delivery on: the link is active and the product is delivered by
   * the supplier. Off: back to manual delivery, so paid orders wait for the owner.
   */
  async setAuto(linkId: string, enabled: boolean, actorId: string) {
    const row = await this.prisma.productProvider.findUnique({ where: { id: linkId }, include: { provider: true } });
    if (!row) throw new NotFoundException({ error: 'LINK_NOT_FOUND', message: 'Unknown link' });
    if (enabled && isVoucherSku(row.providerSku)) throw new BadRequestException('استعمل صفحة تفعيل قسائم الدفع المخصصة.');
    if (enabled && !row.provider.isActive) {
      throw new BadRequestException({ error: 'PROVIDER_INACTIVE', message: 'Switch the supplier on first' });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.productProvider.update({ where: { id: linkId }, data: { isActive: enabled } });
      // قرار المالك بيده يحسم الرابط: علامة «أوقفه الاستيراد لاختفاء عرضه» تزول، فلا يعيده الاستيراد ولا يوقفه بها
      await tx.$executeRaw`
        UPDATE products SET metadata = metadata #- ARRAY['supplierLinkGone'::text, ${row.providerId}::text], "updatedAt" = now()
        WHERE id = ${row.productId}::uuid AND metadata ? 'supplierLinkGone'`;
      // المالك راجع السعر وأعاد التفعيل: تزول علامة «خُصم أكثر من الحد» لهذا المورّد، ويعود المنتج ظاهرًا
      // إن كانت هذه العلامة وحدها سبب إخفائه
      let reshow = false;
      if (enabled) {
        const before = await tx.product.findUnique({ where: { id: row.productId }, select: { isActive: true, metadata: true } });
        reshow = before?.isActive === false && hiddenOnlyByCapStop(before.metadata, row.providerId);
        await tx.$executeRaw`
          UPDATE products SET metadata = metadata #- ARRAY[${CAP_STOP_KEY}::text, ${row.providerId}::text], "updatedAt" = now()
          WHERE id = ${row.productId}::uuid AND metadata ? ${CAP_STOP_KEY}::text`;
      }
      const otherActive = await tx.productProvider.count({ where: { productId: row.productId, isActive: true } });
      await tx.product.update({
        where: { id: row.productId },
        data: { delivery: otherActive > 0 ? DeliveryMode.AUTO_PROVIDER : DeliveryMode.MANUAL, ...(reshow && { isActive: true }) },
      });
    });
    await this.audit(actorId, enabled ? 'providers.auto_on' : 'providers.auto_off', linkId);
    return { id: linkId, autoDelivery: enabled };
  }

  /** The supplier's documented test purchase: proves the token and the flow without real stock. */
  async testOrder(providerId: string, actorId: string) {
    const { adapter, creds } = await this.registry.credentialsFor(providerId);
    if (!hasCatalog(adapter)) {
      throw new BadRequestException({ error: 'TEST_UNSUPPORTED', message: 'This supplier has no test order' });
    }
    const outcome = await adapter.testOrder(creds, randomUUID().replace(/-/g, '').slice(0, 20));
    await this.audit(actorId, 'providers.test_order', providerId);
    // the test key is synthetic, but codes are never echoed: say what happened only
    return outcome.status === 'FAILED'
      ? { ok: false, status: outcome.status, error: outcome.errorCode, message: outcome.errorMessage }
      : { ok: true, status: outcome.status, providerRef: outcome.providerRef };
  }

  private audit(actorId: string, action: string, entityId: string) {
    return this.prisma.auditLog.create({ data: { userId: actorId, action, entityType: 'Provider', entityId } });
  }
}
