import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DeliveryMode, Prisma, PriceTier, QuoteStatus } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { ReferenceService } from '../../common/reference/reference.service';
import { PricingService } from '../catalog/pricing.service';
import { AvailabilityProduct, NO_SOURCES, hasDeliverySource, loadDeliverySources } from '../catalog/availability';
import { ZERO, sum } from '../../common/money/money';
import { currencyNotOffered, servedMarkets } from '../markets/served-markets';
import { CreateQuoteDto, CreateQuoteItemDto } from './dto/order.dto';
import { SUPPLY_CHECK, SupplyCheck } from './supply-check';
import { isVoucherSku } from '../providers/prepaid-voucher-policy';
import { requiresSecretLogin, topupWithoutAccount } from '../providers/sensitive-inputs';
import { trialSellable, trialUnavailable, visibleWhere } from '../catalog/trial-mode';
import { TrialModeService } from '../catalog/trial-mode.service';
import { WholesaleQuoteContext, WholesaleService } from '../catalog/wholesale.service';

/** The shape `present()` reads; see the note on PresentableOrder. */
interface PresentableQuote {
  expiresAt: Date;
  status: QuoteStatus;
  items?: Array<{
    inputs?: Array<{
      fieldKey: string;
      fieldLabel: string;
      value: string;
      isSensitive: boolean;
    }>;
  }>;
}

const QUOTE_TTL_MINUTES = 15;

interface GameInputField {
  key: string;
  labelAr: string;
  labelEn: string;
  required: boolean;
  regex?: string;
  /** A fixed choice (e.g. the network a wallet address is on): the value must be one of these. */
  options?: Array<{ value: string }>;
  sensitive?: boolean;
  type?: string;
}

/**
 * A quote is a binding, time-boxed offer.
 *
 * Between browsing and paying, four things can move: the catalog price, the
 * provider's cost, the FX rate, and (later) the tax rate. If any of them is
 * read again at payment time, the customer is charged something other than
 * what they agreed to, or we sell below cost. All four are frozen here and the
 * order is built purely from the frozen values.
 */
@Injectable()
export class QuotesService {
  constructor(
    private prisma: PrismaService,
    private pricing: PricingService,
    private crypto: CryptoService,
    private reference: ReferenceService,
    // فحص أسعار المورّدين قبل قبول الطلب (SupplyCheckModule)؛ غيابه في الاختبارات = السلوك القديم
    @Optional() @Inject(SUPPLY_CHECK) private supply?: SupplyCheck,
    // وضع التجربة: ما يظهر في المتجر يُشترى بالطريق العادي؛ غيابه = السلوك العادي
    @Optional() private trial?: TrialModeService,
    // سعر الجملة للمندوبين؛ غيابه = سعر الزبون دائمًا
    @Optional() private wholesale?: WholesaleService,
  ) {}

  async create(userId: string, dto: CreateQuoteDto, ip?: string) {
    const user = await this.prisma.user.findFirstOrThrow({ where: { id: userId, deletedAt: null } });
    // The owner confirms who buys: an order needs a WhatsApp number they have verified.
    if (!user.phoneVerifiedAt) {
      throw new ForbiddenException({ message: 'Verify your WhatsApp number before ordering', error: 'PHONE_NOT_VERIFIED' });
    }
    // لا تُقبل إلا عملات الدول المفعّلة في «الدول والأسواق»، حتى لو أرسلها متصفح قديم.
    const served = await servedMarkets(this.prisma);
    const wanted = dto.currency?.toUpperCase();
    if (served && wanted && !served.currencies.has(wanted)) throw currencyNotOffered(wanted, served);
    const fallback = served && !served.currencies.has(user.defaultCurrency) ? served.defaultCurrency : user.defaultCurrency;
    const currency = wanted ?? fallback;
    const currencyRow = await this.pricing.assertSupported(currency);

    // مندوب نشط مفعّل له سعر الجملة والإعداد العام مشغّل → يُسعَّر بالجملة. العرض «جملة» (محفظة فقط، بلا كوبون
    // ولا عمولة) فقط إن نزل بند واحد على الأقل فعلًا تحت سعر الزبون؛ وإلا فهو عرض زبون عادي بكل وسائل الدفع.
    const wholesale = (await this.wholesale?.quoteContext(userId, currency)) ?? null;
    const pricedLines = await Promise.all(dto.items.map((item) => this.priceItem(item, currency, wholesale, user.country === 'MR' && !!user.phone?.startsWith('+222'))));
    if (dto.couponCode && pricedLines.some((p) => p.strictVoucher)) throw new BadRequestException('لا تُطبّق الخصومات على قسائم الدفع.');
    const isWholesale = !!wholesale && pricedLines.some((p) => p.wholesaleApplied);
    const priced = isWholesale ? pricedLines : pricedLines.map((p) => ({ ...p, listUnitPrice: null }));
    const priceTier = isWholesale ? PriceTier.WHOLESALE : PriceTier.RETAIL;
    if (isWholesale && dto.couponCode) {
      throw new BadRequestException({ message: 'لا تُستعمل القسائم مع سعر الجملة', error: 'COUPON_NOT_FOR_WHOLESALE' });
    }
    // يُجمَّدان مع العرض والطلب: حدّ الشراء في المحرّك لطلب الجملة = سعر القطعة ÷ (الصرف × هامش الصرف) ÷ (1 + الحد الأدنى)
    const capTerms = isWholesale && wholesale
      ? { fxMarkup: wholesale.ctx.markup, wholesaleMinMarginPercent: wholesale.terms.minMarginPercent }
      : { fxMarkup: null, wholesaleMinMarginPercent: null };

    const subtotal = sum(priced.map((p) => p.lineTotal));
    const totalCostBase = sum(priced.map((p) => p.unitCostBase.mul(p.quantity)));

    const { rate, id: fxRateId } = await this.pricing.getRate(currency);

    const coupon = dto.couponCode ? await this.resolveCoupon(dto.couponCode, userId, subtotal, currency) : null;
    let discount = coupon ? await this.discountFor(coupon, subtotal, currency, currencyRow.decimals) : ZERO();
    if (coupon && discount.gt(0)) {
      // The owner's rule: a coupon never sells below cost. It can take at most
      // this order's margin (what we sell for minus what the goods cost us).
      const margin = Prisma.Decimal.max(subtotal.minus(totalCostBase.mul(rate)), ZERO());
      discount = Prisma.Decimal.min(discount, margin).toDecimalPlaces(currencyRow.decimals, Prisma.Decimal.ROUND_DOWN);
      if (discount.lte(0)) {
        throw new BadRequestException({
          message: 'This coupon cannot be used on these products',
          error: 'COUPON_NO_MARGIN',
        });
      }
    }

    // Tax is 0 in MVP but flows through the same arithmetic, so switching it on
    // later needs no change to totals or to the CHECK constraint.
    const taxAmount = ZERO();
    const fees = ZERO();
    const total = subtotal.minus(discount).plus(fees).plus(taxAmount);

    // قبل قبول الطلب: منتج يُسلَّم آليًا من مورّد يجب أن يبيعه مورّد الآن ضمن حدّ الشراء نفسه (سعر القطعة
    // بعد خصم المنتج). يُرفض فقط بجواب نهائي من كل المورّدين؛ مورّد لا يجيب لا يمنعه. سطر لا يكفي له رصيد أي مورّد
    // يعود «مؤجَّلًا» ويُجمَّد كذلك في العرض ثم في الطلب (محفظة أو تحويل فقط، ومهلة تسليم ثم استرجاع تلقائي)
    let deferred: boolean[] = [];
    if (this.supply) {
      const verdict = await this.supply.assertFeasible(
        priced.map((p) => ({ productId: p.productId, productNameAr: p.productNameAr, delivery: p.delivery, quantity: p.quantity, unitPrice: p.unitPrice, strictVoucher: p.strictVoucher, ...(p.trialBalance && { trialBalance: true }) })),
        { fxRate: rate, ...capTerms },
      );
      deferred = verdict?.deferred ?? [];
    }

    return this.prisma.$transaction(async (tx) => {
      const quote = await tx.checkoutQuote.create({
        data: {
          quoteNumber: await this.reference.quote(tx),
          userId,
          subtotal,
          discount,
          fees,
          taxAmount,
          total,
          currency,
          baseCurrency: this.pricing.baseCurrency,
          fxRate: rate,
          fxRateId,
          totalBase: total.div(rate).toDecimalPlaces(4),
          totalCostBase,
          couponId: coupon?.id,
          priceTier,
          ...capTerms,
          ipAddress: ip,
          expiresAt: new Date(Date.now() + QUOTE_TTL_MINUTES * 60_000),
          items: {
            create: priced.map((p, i) => ({
              productId: p.productId,
              productNameAr: p.productNameAr,
              productNameEn: p.productNameEn,
              quantity: p.quantity,
              unitPrice: p.unitPrice,
              unitPriceBase: p.unitPriceBase,
              unitCostBase: p.unitCostBase,
              lineTotal: p.lineTotal,
              listUnitPrice: p.listUnitPrice,
              plannedProviderId: p.plannedProviderId,
              deferred: deferred[i] === true,
              inputs: { create: p.inputs },
            })),
          },
        },
        include: { items: { include: { inputs: true } } },
      });

      return this.present(quote);
    });
  }

  async findOne(id: string, userId: string) {
    const quote = await this.prisma.checkoutQuote.findUnique({
      where: { id },
      include: { items: { include: { inputs: true } } },
    });
    if (!quote) throw new NotFoundException('Quote not found');
    if (quote.userId !== userId) throw new ForbiddenException('This quote belongs to another account');

    // Lazily expire on read so a client polling a stale quote sees the truth
    // even before the sweeper runs.
    if (quote.status === QuoteStatus.ACTIVE && quote.expiresAt < new Date()) {
      await this.prisma.checkoutQuote.update({ where: { id }, data: { status: QuoteStatus.EXPIRED } });
      quote.status = QuoteStatus.EXPIRED;
    }
    return this.present(quote);
  }

  /**
   * Bulk expiry, driven by the scheduled sweeper.
   *
   * Bounded. An unbounded `updateMany` after an incident could lock tens of
   * thousands of rows in one statement and block checkout for everyone; the
   * sweeper runs every minute, so a batch limit costs nothing and caps the
   * lock footprint.
   */
  async expireStale(batchSize = 5_000) {
    const stale = await this.prisma.checkoutQuote.findMany({
      where: { status: QuoteStatus.ACTIVE, expiresAt: { lt: new Date() } },
      select: { id: true },
      take: batchSize,
    });
    if (stale.length === 0) return 0;

    const { count } = await this.prisma.checkoutQuote.updateMany({
      where: { id: { in: stale.map((q) => q.id) }, status: QuoteStatus.ACTIVE },
      data: { status: QuoteStatus.EXPIRED },
    });
    return count;
  }

  // ─────────────── internals ───────────────

  /**
   * Price one cart line. Any problem with it names the product and a reason
   * code, so the store can fix the cart (drop an unavailable item, lower a
   * quantity, send the customer back to a missing field) and still complete
   * the rest of the order instead of failing as a whole.
   */
  private async priceItem(item: CreateQuoteItemDto, currency: string, wholesale: WholesaleQuoteContext | null = null, voucherMarket = false) {
    try {
      return await this.priceItemOrThrow(item, currency, wholesale, voucherMarket);
    } catch (err) {
      if (!(err instanceof BadRequestException)) throw err;
      const body = err.getResponse();
      const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : { message: body };
      throw new BadRequestException({
        error: 'ITEM_PROBLEM',
        ...fields,
        productId: item.productId,
        productNameAr: (fields.productNameAr as string | undefined) ?? null,
      });
    }
  }

  private async priceItemOrThrow(item: CreateQuoteItemDto, currency: string, wholesale: WholesaleQuoteContext | null = null, voucherMarket = false) {
    const trial = (await this.trial?.enabled()) ?? false;
    const product = await this.prisma.product.findFirst({
      where: { id: item.productId, deletedAt: null, ...visibleWhere(trial) },
      include: {
        game: true,
        providers: {
          where: { isActive: true, provider: { isActive: true, isHealthy: true } },
          orderBy: { priority: 'asc' },
          take: 1,
        },
      },
    });
    // ما أظهره وضع التجربة وهو نافد عند المورّد أو بلغ سعر شرائه سعر بيعنا: يُعرض «غير متوفّر» ولا يُباع
    // قاعدة المالك: منتج لعبته تطلب كلمة مرور أو رمز دخول لا يُباع أبدًا، ولو أُظهر بطريقة ما (رسالة عامة)
    if (!product || (product.isActive === false && trialUnavailable(product.metadata)) || requiresSecretLogin(product.game?.inputSchema)
      || topupWithoutAccount(product)) {
      throw new BadRequestException({ message: `Product ${item.productId} is unavailable`, error: 'PRODUCT_UNAVAILABLE' });
    }
    const named = { productNameAr: product.nameAr };
    if (isVoucherSku(product.sku) && (!voucherMarket || currency !== 'MRU' || wholesale || !this.supply ||
      product.delivery !== DeliveryMode.AUTO_PROVIDER || product.providers.length !== 1 ||
      !isVoucherSku(product.providers[0].providerSku) || item.quantity !== 1 || product.isActive !== true)) {
      throw new BadRequestException({ error: 'PRODUCT_UNAVAILABLE', message: 'هذه القسيمة متاحة فقط للزبون المؤهل في موريتانيا.', ...named });
    }
    if (isVoucherSku(product.sku)) {
      const activeLinks = await this.prisma.productProvider.count({ where: { productId: product.id, isActive: true } });
      if (activeLinks !== 1 || product.providers[0]?.providerSku !== product.sku) {
        throw new BadRequestException({ error: 'PRODUCT_UNAVAILABLE', message: 'ربط القسيمة غير مؤكد.', ...named });
      }
    }
    if (item.quantity > product.maxPerOrder) {
      throw new BadRequestException({
        message: `${product.nameEn}: maximum ${product.maxPerOrder} per order`,
        error: 'MAX_PER_ORDER', max: product.maxPerOrder, ...named,
      });
    }

    try {
      await this.assertAvailable(product, item.quantity);
    } catch (err) {
      if (err instanceof BadRequestException) throw new BadRequestException({ ...(err.getResponse() as object), ...named });
      throw err;
    }

    const price = await this.pricing.priceProduct(product.id, currency);
    // ما أظهره وضع التجربة وحده (غير مفعّل): لا يُباع بلا تكلفة معروفة، ولا بتكلفة تبلغ سعر البيع بعملة الأساس
    if (product.isActive === false && !trialSellable(product, price.baseAmount)) {
      throw new BadRequestException({ message: `Product ${item.productId} is unavailable`, error: 'PRODUCT_UNAVAILABLE', ...named });
    }
    let inputs: ReturnType<QuotesService['validateInputs']>;
    try {
      inputs = this.validateInputs(product.game?.inputSchema as unknown as GameInputField[] | null, item.inputs);
    } catch (err) {
      if (err instanceof BadRequestException) throw new BadRequestException({ ...(err.getResponse() as object), ...named });
      throw err;
    }

    // Prefer the live provider cost over the catalog's reference cost —
    // provider pricing drifts and margin should reflect what we will pay.
    const planned = product.providers[0];
    const unitCostBase = planned ? planned.providerCost : product.costPrice;

    // سعر الجملة: من سعر الزبون والتكلفة نفسها التي تُجمَّد هنا، فحدّ الشراء في المحرّك (purchaseCap)
    // يُحسب من سعر القطعة هذا ولا يتجاوز providerCost للرابط المخطّط
    let unitPrice = price.amount;
    let unitPriceBase = price.baseAmount;
    let listUnitPrice: Prisma.Decimal | null = null;
    let wholesaleApplied = false;
    if (wholesale && this.wholesale) {
      // التكلفة: أغلى رابط نشط قد يشتري منه المحرّك، لا الرابط المخطّط وحده
      const costBase = await this.wholesale.costBase(product.id, product.costPrice);
      const w = this.wholesale.unitPrice(wholesale, { retailAmount: price.amount, unitCostBase: costBase });
      listUnitPrice = price.amount;
      if (w.applied) {
        wholesaleApplied = true;
        unitPrice = w.amount;
        // بسعر الصرف نفسه الذي يُحسب به totalBase (total ÷ fxRate)، فتتطابق التقارير
        unitPriceBase = w.amount.div(wholesale.ctx.rate).toDecimalPlaces(4);
      }
    }

    return {
      productId: product.id,
      strictVoucher: isVoucherSku(product.sku),
      trialBalance: trial || product.isActive === false,
      productNameAr: product.nameAr,
      productNameEn: product.nameEn,
      quantity: item.quantity,
      unitPrice,
      unitPriceBase,
      unitCostBase,
      listUnitPrice,
      wholesaleApplied,
      lineTotal: unitPrice.mul(item.quantity),
      plannedProviderId: planned?.providerId ?? null,
      delivery: product.delivery,
      inputs,
    };
  }

  /**
   * Availability is a read-only check here. Reserving stock at quote time would
   * let anyone lock the entire code inventory for 15 minutes for free; the
   * authoritative allocation happens under a row lock at fulfilment.
   */
  private async assertAvailable(product: AvailabilityProduct, qty: number) {
    const { id: productId, delivery, stockQty } = product;
    if (delivery === DeliveryMode.CODE_POOL) {
      const available = await this.prisma.productCode.count({ where: { productId, isUsed: false } });
      if (available < qty) {
        throw new BadRequestException({ message: 'Not enough stock for this product', error: 'OUT_OF_STOCK', available });
      }
      return;
    }
    if (delivery === DeliveryMode.AUTO_PROVIDER) {
      const providers = await this.prisma.productProvider.count({
        where: { productId, isActive: true, provider: { isActive: true, isHealthy: true } },
      });
      if (providers === 0) {
        throw new BadRequestException({ message: 'This product is temporarily unavailable', error: 'PRODUCT_UNAVAILABLE' });
      }
      return;
    }
    // MANUAL: the owner must have a way to deliver it (catalog/availability.ts),
    // else the store shows it greyed out and checkout refuses it the same way.
    const sources = (await loadDeliverySources(this.prisma, [product])).get(productId) ?? NO_SOURCES;
    if (!hasDeliverySource(product, sources)) {
      throw new BadRequestException({ message: 'This product is temporarily unavailable', error: 'PRODUCT_UNAVAILABLE' });
    }
    if (stockQty !== null && stockQty < qty) {
      throw new BadRequestException({ message: 'Not enough stock for this product', error: 'OUT_OF_STOCK', available: stockQty });
    }
  }

  private validateInputs(schema: GameInputField[] | null, provided?: Array<{ key: string; value: string }>) {
    if (!schema?.length) return [];
    const byKey = new Map((provided ?? []).map((i) => [i.key, i.value]));
    const loginSchema = schema.some((f) => f.type === 'password' || f.type === 'consent');

    return schema.map((field) => {
      const value = byKey.get(field.key);
      if (field.required && !value?.trim()) {
        throw new BadRequestException({
          message: `Missing required field: ${field.labelEn}`, error: 'INPUT_MISSING', field: field.key, fieldLabelAr: field.labelAr,
        });
      }
      if (value && field.regex && !new RegExp(field.regex).test(value)) {
        throw new BadRequestException({
          message: `Invalid format for ${field.labelEn}`, error: 'INPUT_INVALID', field: field.key, fieldLabelAr: field.labelAr,
        });
      }
      if (value && field.options?.length && !field.options.some((o) => o.value === value)) {
        throw new BadRequestException({
          message: `Choose one of the options for ${field.labelEn}`, error: 'INPUT_INVALID', field: field.key, fieldLabelAr: field.labelAr,
        });
      }
      // كلمة سر، أو بريد حساب في شحن يطلب بيانات الدخول: يُشفّر دائمًا ولو نسي المخطط علامة sensitive. بريد اشتراك
      // يسلّمه المالك يدويًا (حزمة المنتجات) يبقى ظاهرًا له
      const sensitive = !!field.sensitive || field.type === 'password' || (field.type === 'email' && loginSchema);
      return {
        fieldKey: field.key,
        fieldLabel: field.labelEn,
        // Sensitive values are encrypted at rest even before the order exists.
        value: sensitive ? this.crypto.encrypt(value ?? '') : (value ?? ''),
        isSensitive: sensitive,
      };
    });
  }

  private async resolveCoupon(code: string, userId: string, subtotal: Prisma.Decimal, currency: string) {
    const coupon = await this.prisma.coupon.findUnique({ where: { code: code.toUpperCase().trim() } });
    const now = new Date();

    if (!coupon || !coupon.isActive) throw new BadRequestException('Invalid coupon');
    if (coupon.startsAt && coupon.startsAt > now) throw new BadRequestException('This coupon is not active yet');
    if (coupon.expiresAt && coupon.expiresAt < now) throw new BadRequestException('This coupon has expired');
    if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) {
      throw new BadRequestException('This coupon has been fully redeemed');
    }

    if (coupon.maxUsesPerUser !== null) {
      const used = await this.prisma.order.count({
        where: { userId, couponId: coupon.id, status: { notIn: ['CANCELLED', 'FAILED'] } },
      });
      if (used >= coupon.maxUsesPerUser) throw new BadRequestException('You have already used this coupon');
    }

    if (coupon.minOrderTotal) {
      const threshold = await this.pricing.convert(coupon.minOrderTotal, currency);
      if (subtotal.lt(threshold.amount)) {
        throw new BadRequestException(`Minimum order total for this coupon is ${threshold.amount} ${currency}`);
      }
    }
    return coupon;
  }

  /**
   * PERCENT coupons apply to the quote currency directly. FIXED coupons are
   * denominated in the coupon's own currency (default: base) and converted, so
   * a "$5 off" coupon is worth $5 everywhere rather than 5 CFA in XOF.
   */
  private async discountFor(
    coupon: {
      discountType: string;
      discountValue: Prisma.Decimal;
      maxDiscount: Prisma.Decimal | null;
      currency: string | null;
    },
    subtotal: Prisma.Decimal,
    quoteCurrency: string,
    decimals: number,
  ) {
    let discount: Prisma.Decimal;

    if (coupon.discountType === 'PERCENT') {
      discount = subtotal.mul(coupon.discountValue).div(100);
      if (coupon.maxDiscount) {
        const cap = await this.convertFrom(coupon.maxDiscount, coupon.currency, quoteCurrency);
        if (discount.gt(cap)) discount = cap;
      }
    } else {
      discount = await this.convertFrom(coupon.discountValue, coupon.currency, quoteCurrency);
    }

    // A discount can reduce the total to zero but never below it.
    return Prisma.Decimal.min(discount, subtotal).toDecimalPlaces(decimals);
  }

  /** Convert an amount denominated in `from` (null = base) into `to`. */
  private async convertFrom(amount: Prisma.Decimal, from: string | null, to: string) {
    const base = this.pricing.baseCurrency;
    const source = from ?? base;
    if (source === to) return amount;

    // Route through base: coupon currency → base → quote currency.
    const inBase = source === base ? amount : amount.div((await this.pricing.getRate(source)).rate);
    return (await this.pricing.convert(inBase, to)).amount;
  }

  private present<T extends PresentableQuote>(quote: T) {
    const secondsRemaining = Math.max(0, Math.floor((quote.expiresAt.getTime() - Date.now()) / 1000));
    // التكلفة وتوجيه المورّد وحدود الشراء وحقول الموظفين: لا تصل إلى الزبون ولا إلى المندوب (سعر الجملة مبنيّ عليها)
    const shown = withoutKeys(quote, ['totalCostBase', 'ipAddress', 'fxRateId', 'couponId', 'fxMarkup', 'wholesaleMinMarginPercent']);
    return {
      ...shown,
      items: quote.items?.map((row) => {
        const i = withoutKeys(row, ['unitCostBase', 'plannedProviderId']);
        return {
          ...i,
          inputs: i.inputs?.map(({ value, isSensitive, ...rest }) => ({
            ...rest,
            // Never echo a decrypted sensitive value back to the client.
            value: isSensitive ? '••••' : value,
            isSensitive,
          })),
        };
      }),
      secondsRemaining,
      isExpired: secondsRemaining === 0 || quote.status !== QuoteStatus.ACTIVE,
    };
  }
}

/** نسخة من الصف بلا الحقول المذكورة (حقول للموظفين فقط). */
function withoutKeys<T extends object>(row: T, keys: readonly string[]): T {
  const out = { ...row } as Record<string, unknown>;
  for (const k of keys) delete out[k];
  return out as T;
}
