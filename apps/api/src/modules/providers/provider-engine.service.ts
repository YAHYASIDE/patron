import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { OrderItemStatus, OrderStatus, Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { ProviderRegistry } from './provider-registry.service';
import { MetricsService } from '../../common/metrics/metrics.service';
import { TracingService } from '../../common/tracing/tracing.service';
import {
  FulfilOutcome, FulfilRequest, ProviderAdapter, ProviderCredentials, STAFF_CLOSED_CODE, UNCONFIRMED_REF_PREFIX,
} from './adapters/provider-adapter.interface';
import { LockRank, acquireLocks } from '../../common/locking/lock-order';
import { ComparedQuote, LiveQuoteService } from './live-quote.service';
import { TrialModeService } from '../catalog/trial-mode.service';
import { trialOpens } from '../catalog/trial-mode';
import { BALANCE_SHARE } from './intl-airtime';
import { funded } from './supplier-balance';
import { SensitiveInputsService } from './sensitive-inputs.service';
import { isPurged, scrubSecrets, secretsOf } from './sensitive-inputs';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';

/** طلب دُفع فعلًا وما زال ينتظر التسليم: وحده يجيز الشراء من المورّد. */
const OPEN_PAID_STATUSES: OrderStatus[] = ['PAID', 'PROCESSING', 'PARTIALLY_COMPLETED', 'FAILED'];
const PAID_ORDER: Prisma.OrderWhereInput = {
  paidAt: { not: null },
  status: { in: OPEN_PAID_STATUSES },
};

/** أقصى انتظار لقراءة رصيد المورّد قبل الشراء في وضع التجربة. */
const BALANCE_READ_MS = 5_000;
/** عمر آخر رصيد محفوظ (فحص الصحة) يُقبل بدل القراءة الحية إن تعذّرت. */
const STORED_BALANCE_MAX_AGE_MS = 30 * 60_000;

/** منتج البند مخفي بعلامة آلية فتحه وضع التجربة (لا يُعرف من البنود القديمة في الاختبارات: يُعامل ظاهرًا). */
const trialOpened = (item: object) => {
  const product = (item as { product?: { isActive: boolean; metadata: unknown } | null }).product;
  return !!product && !product.isActive && trialOpens(product.metadata);
};


/** مفتاح علامة إيقاف الربط في metadata المنتج: { <providerId>: { at, orderNumber, unitPrice, cap } }. */
export const CAP_STOP_KEY = 'supplierCapStop';

/** هامش يبقى بين ما دفعه الزبون في القطعة وما يُدفع للمورّد (سنت بعملة الأساس). */
const SALE_MARGIN = new Prisma.Decimal('0.01');
/** حقول الطلب التي يقرأها حدّ الشراء (purchaseCap)، ومنها حدّ طلبات الجملة. */
const CAP_ORDER_SELECT = { fxRate: true, fxMarkup: true, wholesaleMinMarginPercent: true } as const;

type EngineItem = Prisma.OrderItemGetPayload<{ include: { inputs: true; order: { select: typeof CAP_ORDER_SELECT } } }>;
type SupplierLink = { providerId: string; providerSku: string; providerCost: Prisma.Decimal.Value };
type Supplier = { adapter: ProviderAdapter; creds: ProviderCredentials; code: string };
/** مقارنة الأسعار اللحظية قبل الشراء: تُحفظ مع كل طلب شراء في provider_calls.requestBody.liveQuotes. */
type LiveComparison = { ranked: boolean; quotes: ComparedQuote[] };

export interface FulfilmentResult {
  status: OrderItemStatus;
  providerId?: string;
  providerRef?: string;
  error?: string;
}

/**
 * Executes fulfilment for a single order item, provider-agnostically.
 *
 * Failover: walks candidate providers in priority order until one delivers.
 * A non-retryable failure (bad player ID, product discontinued) stops the walk
 * immediately — trying the next provider would just fail identically and burn
 * money on a second attempt.
 *
 * مهلة أو 5xx بعد إرسال طلب الشراء ليست فشلًا: ربما نفّذه المورّد، فيبقى البند «قيد المعالجة»
 * ويحلّه الاستعلام الدوري عند المورّد نفسه بالمفتاح نفسه، ولا يُشترى من مورّد آخر.
 *
 * Every attempt is recorded in provider_calls before the result is applied, so
 * a crash mid-fulfilment leaves evidence rather than a silent gap.
 */
@Injectable()
export class ProviderEngine {
  private readonly logger = new Logger(ProviderEngine.name);

  constructor(
    private prisma: PrismaService,
    private registry: ProviderRegistry,
    private crypto: CryptoService,
    private metrics: MetricsService,
    private tracing: TracingService,
    @Optional() private liveQuotes?: LiveQuoteService,
    // وضع التجربة يُظهر ما حجبه رصيد المورّد، فيُفحص الرصيد قبل كل شراء ما دام مفعّلًا
    @Optional() private trial?: TrialModeService,
    @Optional() private staff?: StaffNotificationsService,
    // بيانات دخول الزبون تُمحى فور التسليم
    @Optional() private sensitive?: SensitiveInputsService,
  ) {}

  /**
   * «إعادة المحاولة» من لوحة الإدارة: ترفض بوضوح طلبًا لم يُدفع أو اكتمل بدل أن تشتري له من المورّد.
   */
  async retry(orderItemId: string, forceProviderId?: string): Promise<FulfilmentResult & { orderId: string }> {
    const paid = await this.prisma.orderItem.findFirst({
      where: { id: orderItemId, order: { is: PAID_ORDER } },
      select: { orderId: true, status: true },
    });
    if (!paid) {
      const exists = await this.prisma.orderItem.count({ where: { id: orderItemId } });
      if (!exists) throw new NotFoundException('البند غير موجود');
      throw new BadRequestException({ error: 'ORDER_NOT_RETRYABLE', message: 'لا شراء من المورّد لهذا الطلب: إمّا لم يُدفع، أو اكتمل تسليمه، أو أُلغي أو استُرجع.' });
    }
    // بند عند المورّد الآن: لا تعود «إعادة المحاولة» بصمت «قيد المعالجة»
    if (paid.status === 'PROCESSING') {
      throw new ConflictException({
        error: 'ITEM_IN_FLIGHT',
        message: 'هذا البند عند المورّد ولم تُعرف نتيجته بعد. انتظر النتيجة، أو إن أكّد لك المورّد أنه لم ينفّذه فاضغط «المورّد أكّد عدم التنفيذ» ثم أعد الشراء أو استرجع المبلغ.',
      });
    }
    if (paid.status !== 'PENDING' && paid.status !== 'FAILED') {
      throw new BadRequestException({ error: 'ITEM_NOT_RETRYABLE', message: 'هذا البند سُلّم أو أُلغي أو استُرجع، فلا شراء له من المورّد.' });
    }
    const open = await this.openSupplierOrder(orderItemId);
    if (open && forceProviderId && forceProviderId !== open.providerId) {
      throw new BadRequestException({
        error: 'SUPPLIER_ORDER_OPEN',
        message: 'لدى مورّد آخر طلب لهذا البند لم يُعرف مصيره بعد: لا شراء من مورّد ثانٍ قبل حسمه.',
      });
    }
    return { ...(await this.fulfilItem(orderItemId, forceProviderId)), orderId: paid.orderId };
  }

  async fulfilItem(orderItemId: string, forceProviderId?: string): Promise<FulfilmentResult> {
    const item = await this.claim(orderItemId);
    if (!item) return { status: 'PROCESSING' }; // another worker owns it

    // طلب سابق قَبِله مورّد ولم يُحسم: يُسأل المورّد نفسه بالمفتاح نفسه، ولا يُشترى من غيره
    const open = await this.openSupplierOrder(item.id);
    const onlyProviderId = open?.providerId ?? forceProviderId;
    let candidates = onlyProviderId
      ? await this.prisma.productProvider.findMany({
          where: { productId: item.productId, providerId: onlyProviderId },
          include: { provider: true },
        })
      : await this.registry.candidatesFor(item.productId);

    if (candidates.length === 0) {
      return this.fail(item.id, 'no_provider', 'No healthy provider is configured for this product');
    }

    // قاعدة المالك: يُشترى من الأرخص الآن. مع مورّدَين فأكثر تُسأل أسعارهم لحظيًا (قراءة فقط، بالتوازي
    // وبذاكرة دقيقة) ويُرتَّبون بها. مورّد واحد لا يُسأل مرتين (المحوّل يفحص السعر عند الشراء)، ولا
    // مقارنة لطلب مفتوح عند مورّد أو مورّد فرضه الموظف: هناك مورّد واحد فقط مسموح.
    let compared: LiveComparison | undefined;
    if (!onlyProviderId && candidates.length >= 2 && this.liveQuotes) {
      const ranking = await this.liveQuotes.rank(candidates, (c) => purchaseCap(item, c.providerCost), item.quantity);
      candidates = ranking.ordered;
      compared = { ranked: ranking.ranked, quotes: ranking.compared };
      this.logger.log(
        `live quotes for item ${item.id}: ${ranking.compared.map((q) => `${q.code}=${q.cost ?? q.reason}(${q.verdict})`).join(', ')}` +
          (ranking.ranked ? '' : ' — no fitting quote, priority order kept'),
      );
    }

    const inputs = this.decryptInputs(item.inputs);
    let lastError = 'Fulfilment failed';
    let previousProviderCode: string | undefined;

    for (const candidate of candidates) {
      const supplier = await this.registry.credentialsFor(candidate.providerId);
      const { adapter, creds, code } = supplier;
      const cap = purchaseCap(item, candidate.providerCost);

      // المورّد ذو السعر الثابت يأخذ التكلفة المتفق عليها: إن تجاوزت ما دفعه الزبون فلا شراء عنده.
      // استئناف طلب مفتوح لا يُفحص: هو سؤال عن شراء قُبل سابقًا، لا شراء جديد.
      if (!open && !adapter.quotesLivePrice && cap.saleCeiling !== undefined && cap.maxUnitCost < Number(candidate.providerCost)) {
        lastError = `below_sale_price: ${code} cost ${Number(candidate.providerCost)} is above what the customer paid (${cap.saleCeiling} per unit)`;
        previousProviderCode = code;
        continue;
      }

      // The owner's daily cap: once reached, this supplier buys nothing more today
      // and the item falls through to the next supplier or to manual delivery.
      const dayCap = dailyLimit(creds.config);
      if (dayCap !== null && !open) {
        const spent = await this.spentToday(candidate.providerId);
        if (spent + cap.maxUnitCost * item.quantity > dayCap) {
          lastError = `daily_limit: ${code} reached its daily limit (${dayCap})`;
          previousProviderCode = code;
          continue;
        }
      }

      // رصيد المورّد شرط دائمًا (طلب المالك، 19 ديسمبر 2026): مورّد لا يغطي رصيده المعروف تكلفة الرابط × الكمية
      // (أو رصيده مجهول عند مورّد يعلن رصيده) يُتخطّى إلى البديل المؤهل، كفشل قابل لإعادة المحاولة. من لقطة فحص
      // الصحة، بلا سؤال حي (القراءة الحية الأشدّ في وضع التجربة أدناه). استئناف طلب مفتوح لا يُفحص.
      if (!open && !funded(candidate.provider, Number(candidate.providerCost) * item.quantity)) {
        lastError = `balance_short: ${code} balance ${Number(candidate.provider.balance)} ${candidate.provider.balanceCurrency ?? '?'} does not cover ${Number(candidate.providerCost) * item.quantity} USD`;
        previousProviderCode = code;
        continue;
      }

      // وضع التجربة (طلب المالك، 18 ديسمبر 2026) يُظهر منتجات حجبها رصيد المورّد: لا يُرسل طلب شراء تتجاوز
      // أقصى تكلفته نصف رصيد المورّد الآن (كحصة بوابة رصيد الهاتف، فيتسع الرصيد لشراءين متزامنين). يعمل ما دام
      // الوضع مفعّلًا، ولمنتج فتحه الوضع (مخفي بعلامة آلية) حتى بعد إطفائه. يذهب البند إلى المورّد التالي أو للمعالجة اليدوية.
      if (!open && ((await this.trial?.enabled()) || trialOpened(item))) {
        const short = await this.balanceShortfall(candidate.provider, supplier, Number(candidate.providerCost) * item.quantity);
        if (short) {
          lastError = `balance_guard: ${code} ${short}`;
          previousProviderCode = code;
          continue;
        }
      }

      // Distinguishing a failover from a first attempt is what makes
      // "the primary is degraded" visible before customers notice.
      if (previousProviderCode) {
        this.metrics.providerFailovers.inc({ from_provider: previousProviderCode, to_provider: code });
      }

      const key = open?.key ?? (await this.supplierKey(item.id, candidate.providerId));
      const outcome = await this.submit(item, candidate, supplier, inputs, key, true, compared);

      if (outcome.status !== 'FAILED') return this.apply(item.id, candidate.providerId, outcome);

      lastError = `${outcome.errorCode}: ${outcome.errorMessage}`;
      previousProviderCode = code;
      await this.noteProviderFailure(candidate.providerId, outcome, code);

      // A definitive rejection will not change on the next provider either.
      if (!outcome.retryable) break;
      this.logger.warn(`Provider ${candidate.providerId} failed for item ${item.id}, trying next: ${lastError}`);
    }

    return this.fail(item.id, 'all_providers_failed', lastError);
  }

  /** Poll a provider for an item left PENDING. */
  async pollItem(orderItemId: string): Promise<FulfilmentResult> {
    const item = await this.prisma.orderItem.findUniqueOrThrow({
      where: { id: orderItemId },
      include: {
        providerCalls: { orderBy: { createdAt: 'desc' }, take: 1 },
        inputs: true,
        order: { select: CAP_ORDER_SELECT },
      },
    });
    // لا سؤال ولا إعادة إرسال لبند حُسم (سُلّم أو فشل أو أُلغي)
    if (!item.fulfilledByProviderId || item.status !== 'PROCESSING') return { status: item.status };
    const providerId = item.fulfilledByProviderId;

    // Provider responses are stored as Json; each provider names its own
    // reference field, so narrow rather than cast to `any`.
    const body = item.providerCalls[0]?.responseBody as
      | { order_id?: string; txn_id?: string }
      | null
      | undefined;
    const ref = body?.order_id ?? body?.txn_id;
    if (!ref) return { status: item.status };

    const supplier = await this.registry.credentialsFor(providerId);
    if (String(ref).startsWith(UNCONFIRMED_REF_PREFIX)) {
      return this.replay(item, providerId, supplier, String(ref).slice(UNCONFIRMED_REF_PREFIX.length));
    }

    // رد المتابعة يُمحى منه ما يطابق بيانات دخول الزبون قبل أي حفظ أو تنبيه، كرد الشراء
    const outcome = scrubSecrets(await supplier.adapter.checkStatus(String(ref), supplier.creds), this.secretsFor(item));

    if (outcome.status === 'DELIVERED') {
      await this.deliver(item.id, providerId, outcome);
      await this.sensitive?.purgeItem(item.id);
      return { status: 'DELIVERED', providerId };
    }
    if (outcome.status === 'FAILED') {
      // يُسجَّل الحسم حتى لا تُعدّ «إعادة المحاولة» الطلبَ السابق مفتوحًا عند المورّد
      await this.recordCall(item.id, providerId, null, { ref: String(ref) }, outcome, 0, item.attemptCount, 'status');
      return this.fail(item.id, outcome.errorCode, outcome.errorMessage);
    }
    await this.attention(item.id, providerId, outcome);
    return { status: 'PROCESSING' };
  }

  /**
   * طلب أُرسل ولم يُعرف مصيره (مهلة أو 5xx): يُسأل عنه المورّد نفسه بالمفتاح نفسه. المورّد الذي
   * يبحث بالمفتاح (lookupByKey) يُسأل به فقط، فلا يُعاد التسعير ولا إنشاء الطلب. غيره يُعاد إليه
   * الإرسال بالمفتاح نفسه، فيعيد طلبه الأصلي إن نفّذه، أو ينفّذه مرة واحدة إن لم يصله. لا مورّد آخر أبدًا.
   */
  private async replay(item: EngineItem, providerId: string, supplier: Supplier, idempotencyKey: string): Promise<FulfilmentResult> {
    const link = await this.prisma.productProvider.findFirst({ where: { productId: item.productId, providerId } });
    if (!link) return { status: 'PROCESSING' }; // حُذف الربط: يبقى البند للموظف ليحسمه مع المورّد

    const byKey = !!supplier.adapter.lookupByKey;
    let outcome = byKey
      ? await this.lookup(supplier, idempotencyKey)
      : await this.submit(item, link, supplier, this.decryptInputs(item.inputs), idempotencyKey, false);
    // البحث بالمفتاح يعيد نص المورّد أيضًا: يُمحى منه ما يطابق بيانات الدخول قبل السجل والحسم والتنبيه
    outcome = scrubSecrets(outcome, this.secretsFor(item));
    // فشل قابل لإعادة المحاولة (خطأ نقل، 5xx، نفاد مؤقت، سعر تغيّر…) لا يثبت أن الطلب الأول لم يُنفَّذ:
    // يبقى «غير مؤكد» حتى يحسمه المورّد أو الموظف، ولا يُعامل رفضًا
    if (outcome.status === 'FAILED' && (outcome.retryable || outcome.errorCode === 'transport_error' || /^http_\d+$/.test(outcome.errorCode))) {
      outcome = unconfirmed(idempotencyKey, outcome.errorMessage);
    }
    // لا جديد (المرجع غير المؤكد نفسه، أو لم يجد البحث بالمفتاح طلبًا معروفًا بعد): لا سطر سجلّ في كل دورة
    const noNews = outcome.status === 'PENDING'
      && (outcome.providerRef.startsWith(UNCONFIRMED_REF_PREFIX) || (byKey && outcome.providerRef.endsWith(idempotencyKey)));
    if (noNews) {
      await this.attention(item.id, providerId, outcome);
      return { status: 'PROCESSING' };
    }
    await this.recordSubmit(item, providerId, idempotencyKey, link, outcome);
    if (outcome.status === 'FAILED') return this.fail(item.id, outcome.errorCode, outcome.errorMessage);
    return this.apply(item.id, providerId, outcome);
  }

  // ─────────────── internals ───────────────

  /**
   * هل يكفي رصيد المورّد لشراء تكلفته `need` (بالدولار)؟ null = يكفي، وإلا السبب. يُقرأ الرصيد حيًا (5 ثوانٍ)،
   * وإن تعذّر فآخر رصيد حفظه فحص الصحة خلال 6 ساعات؛ رصيد مجهول أو بعملة أخرى = لا شراء آلي.
   */
  private async balanceShortfall(
    provider: { balance: Prisma.Decimal.Value; lastHealthCheckAt: Date | null; extraConfig?: Prisma.JsonValue } | undefined,
    { adapter, creds }: Supplier,
    need: number,
  ): Promise<string | null> {
    let live: { balance: number; currency: string } | null = null;
    let timer: NodeJS.Timeout | undefined;
    try {
      live = await Promise.race([
        adapter.getBalance(creds),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), BALANCE_READ_MS);
        }),
      ]);
    } catch {
      live = null;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (live && Number.isFinite(Number(live.balance)) && String(live.currency).toUpperCase() === 'USD') {
      const cap = Number(live.balance) * BALANCE_SHARE;
      return need <= cap ? null : `need ${need} is above ${BALANCE_SHARE * 100}% of the balance ${Number(live.balance)} USD`;
    }
    // آخر رصيد حفظه فحص الصحة: حديث (30 دقيقة) وبعملة الحساب المحفوظة نفسها (الدولار) فقط
    const fresh = !!provider?.lastHealthCheckAt && Date.now() - provider.lastHealthCheckAt.getTime() < STORED_BALANCE_MAX_AGE_MS;
    const extra = provider?.extraConfig && typeof provider.extraConfig === 'object' && !Array.isArray(provider.extraConfig)
      ? (provider.extraConfig as Record<string, unknown>) : {};
    const storedUsd = String(extra.currency ?? '').toUpperCase() === 'USD';
    if (!live && fresh && storedUsd) {
      const stored = Number(provider!.balance);
      return need <= stored * BALANCE_SHARE ? null : `need ${need} is above ${BALANCE_SHARE * 100}% of the stored balance ${stored}`;
    }
    if (live) return `balance in ${live.currency}, not USD`;
    return fresh && !storedUsd ? 'stored balance currency unknown' : 'balance unknown';
  }

  /** سؤال المورّد بالمفتاح دون شراء؛ استثناء منه لا يثبت شيئًا فيبقى الطلب «غير مؤكد». */
  private async lookup({ adapter, creds, code }: Supplier, idempotencyKey: string): Promise<FulfilOutcome> {
    try {
      const outcome = await adapter.lookupByKey?.(idempotencyKey, creds);
      if (!outcome) return unconfirmed(idempotencyKey, 'lookup_unsupported');
      this.metrics.providerCalls.inc({ provider: code, operation: 'status', result: outcome.status.toLowerCase() });
      return outcome;
    } catch (err) {
      return unconfirmed(idempotencyKey, `lookup_exception: ${(err as Error).message}`);
    }
  }

  /**
   * طلب شراء واحد عند مورّد واحد، مع التتبع والقياس. استثناء من المحوّل لا يُعرف معه
   * هل وصل الطلب، فيُعامل «غير مؤكد» (قيد الانتظار) لا فشلًا يُنتقل بعده إلى مورّد آخر.
   * يُسجَّل كل استدعاء في provider_calls إلا حين يطلب المستدعي تأجيل ذلك (record = false).
   */
  private async submit(
    item: EngineItem,
    link: SupplierLink,
    { adapter, creds, code }: Supplier,
    inputs: Record<string, string>,
    idempotencyKey: string,
    record = true,
    compared?: LiveComparison,
  ): Promise<FulfilOutcome> {
    const cap = purchaseCap(item, link.providerCost);
    const stopTimer = this.metrics.providerDuration.startTimer({ provider: code, operation: 'fulfil' });
    const startedAt = Date.now();
    let outcome: FulfilOutcome;

    try {
      // The span an engineer actually wants when an order is stuck: one
      // provider attempt, with enough attributes to answer "which provider,
      // which SKU, which attempt" without opening the database.
      outcome = await this.tracing.withSpan(
        'provider.fulfil',
        {
          'patron.provider': code,
          'patron.provider_sku': link.providerSku,
          'patron.order_item_id': item.id,
          'patron.attempt': item.attemptCount,
          'patron.quantity': item.quantity,
        },
        async (span) => {
          const request: FulfilRequest = {
            idempotencyKey,
            providerSku: link.providerSku,
            quantity: item.quantity,
            inputs,
            reference: item.id,
            maxUnitCost: cap.maxUnitCost,
            ...(cap.saleCeiling !== undefined && { saleCeiling: cap.saleCeiling }),
          };
          const result = await adapter.fulfil(request, creds);
          span.setAttribute('patron.outcome', result.status);
          if (result.status === 'FAILED') {
            span.setAttribute('patron.error_code', result.errorCode);
            span.setAttribute('patron.retryable', result.retryable);
          }
          return result;
        },
      );
    } catch (err) {
      outcome = unconfirmed(idempotencyKey, `adapter_exception: ${(err as Error).message}`);
    }
    // ما يعيده المورّد (رسالة خطأ، رد) لا يحمل بيانات دخول الزبون إلى provider_calls أو السجل أو التنبيهات
    outcome = scrubSecrets(outcome, this.secretsFor(item));

    stopTimer();
    this.metrics.providerCalls.inc({ provider: code, operation: 'fulfil', result: outcome.status.toLowerCase() });
    if (record) await this.recordSubmit(item, link.providerId, idempotencyKey, link, outcome, Date.now() - startedAt, compared);
    return outcome;
  }

  private recordSubmit(
    item: EngineItem,
    providerId: string,
    idempotencyKey: string,
    link: SupplierLink,
    outcome: FulfilOutcome,
    durationMs = 0,
    compared?: LiveComparison,
  ) {
    return this.recordCall(item.id, providerId, idempotencyKey, {
      sku: link.providerSku,
      quantity: item.quantity,
      // the agreed cost at the time of this purchase (capped by what the customer paid):
      // today's spend is counted from it
      maxUnitCost: purchaseCap(item, link.providerCost).maxUnitCost,
      idempotencyKey,
      inputKeys: item.inputs.map((i) => i.fieldKey), // values may be personal data — keys only
      // مقارنة الأسعار التي سبقت هذا الشراء (للوحة): كل مورّد وسعره الآن أو سببه، ومن اختير
      ...(compared && { liveQuotes: { ...compared, chosen: providerId } }),
    }, outcome, durationMs, item.attemptCount);
  }

  /** نتيجة قبلها المورّد: تسليم، أو «قيد المعالجة» حتى يحسمها الاستعلام الدوري. */
  private async apply(itemId: string, providerId: string, outcome: Exclude<FulfilOutcome, { status: 'FAILED' }>): Promise<FulfilmentResult> {
    const raw = outcome.raw && typeof outcome.raw === 'object' ? (outcome.raw as Record<string, unknown>) : null;
    if (raw?.priceAboveCap === true) await this.stopAboveCap(itemId, providerId, raw);
    await this.attention(itemId, providerId, outcome);
    if (outcome.status === 'DELIVERED') {
      await this.deliver(itemId, providerId, outcome);
      await this.sensitive?.purgeItem(itemId);
      this.metrics.fulfilmentAttempts.inc({ result: 'delivered' });
      return { status: 'DELIVERED', providerId, providerRef: outcome.providerRef };
    }
    // شرطي: إن سلّم موظف البند يدويًا (أو أغلقه) أثناء انتظار المورّد، لا يُعاد إلى «قيد المعالجة»
    await this.prisma.orderItem.updateMany({
      where: { id: itemId, status: 'PROCESSING' },
      data: { fulfilledByProviderId: providerId },
    });
    // مهلة أو 5xx: المورّد متعثّر، فلا يُرشَّح لطلبات جديدة حتى يتعافى
    if (outcome.providerRef.startsWith(UNCONFIRMED_REF_PREFIX)) {
      await this.prisma.provider.update({ where: { id: providerId }, data: { isHealthy: false } });
    }
    return { status: 'PROCESSING', providerId, providerRef: outcome.providerRef };
  }

  /**
   * المورّد الذي قَبِل آخر طلب شراء لهذا البند ولم يُسجَّل بعده حسم (فشل صريح أو نتيجة استعلام).
   * ما دام موجودًا فلا شراء من مورّد آخر.
   */
  private async openSupplierOrder(orderItemId: string): Promise<{ providerId: string; key: string | null } | null> {
    const last = await this.prisma.providerCall.findFirst({
      where: { orderItemId },
      orderBy: { createdAt: 'desc' },
      select: { providerId: true, endpoint: true, success: true, idempotencyKey: true, requestBody: true, responseBody: true },
    });
    if (last?.endpoint !== 'fulfil' || !last.success) return null;
    // المفتاح الذي أُرسل به ذلك الطلب، ليعيد المورّد الطلب نفسه (حتى للمفاتيح القديمة)
    const sent = (last.requestBody as { idempotencyKey?: unknown } | null)?.idempotencyKey;
    const key = last.idempotencyKey ?? (typeof sent === 'string' ? sent : null);
    // طلب «غير مؤكد»: يُعاد بالمرجع المحفوظ كما كتبه المحوّل (قد يحمل وقت الإرسال الأول `~t<ms>`)،
    // فلا يُعامل كإرسال أول وتبقى مهلة إعادة الإرسال محسوبة من الطلب الأصلي
    const ref = (last.responseBody as { order_id?: unknown } | null)?.order_id;
    if (key && typeof ref === 'string' && ref.startsWith(UNCONFIRMED_REF_PREFIX)) {
      const stored = ref.slice(UNCONFIRMED_REF_PREFIX.length);
      if (stored.startsWith(`${key}~t`)) return { providerId: last.providerId, key: stored };
    }
    return { providerId: last.providerId, key };
  }

  /**
   * مفتاح عدم التكرار عند المورّد: من البند والمورّد فقط، فيبقى نفسه عبر إعادة المحاولات
   * (اليدوية والآلية) فيعيد المورّد طلبه الأصلي بدل شراء ثانٍ. يتجدّد فقط بعد رفض صريح
   * سجّله هذا المورّد لهذا البند، وإلا لأعاد المورّد الرفض المحفوظ إلى الأبد.
   */
  private async supplierKey(orderItemId: string, providerId: string): Promise<string> {
    const refusals = await this.prisma.providerCall.count({
      where: {
        orderItemId,
        providerId,
        // رفض صريح من المورّد، أو إغلاق الموظف بعد أن أكّد المورّد عدم التنفيذ
        OR: [{ endpoint: 'fulfil', success: false }, { endpoint: 'status', errorCode: STAFF_CLOSED_CODE }],
      },
    });
    const seed = refusals ? `${orderItemId}:${providerId}:r${refusals}` : `${orderItemId}:${providerId}`;
    return this.crypto.sha256(seed).slice(0, 40);
  }

  /**
   * Spent at this supplier today (UTC), from the purchases themselves: the price
   * the supplier charged when the adapter reports it (`unitPrice`), else the
   * agreed cost recorded with the call. Changing a product's cost later does
   * not rewrite what was already spent.
   */
  async spentToday(providerId: string): Promise<number> {
    const [row] = await this.prisma.$queryRaw<Array<{ spent: Prisma.Decimal | null }>>`
      SELECT COALESCE(SUM(
        COALESCE(("responseBody"->>'unitPrice')::numeric, ("requestBody"->>'maxUnitCost')::numeric, 0)
        * COALESCE(("requestBody"->>'quantity')::numeric, 1)
      ), 0) AS spent
      FROM provider_calls
      WHERE "providerId" = ${providerId}::uuid
        AND endpoint = 'fulfil'
        AND success = true
        AND "createdAt" >= date_trunc('day', now() AT TIME ZONE 'UTC')`;
    return Number(row?.spent ?? 0);
  }

  /**
   * Atomically take ownership. The conditional update is the concurrency
   * guard: two workers handed the same job can't both start fulfilment,
   * because only one update matches PENDING/FAILED.
   *
   * تحت قفل الطلب وبعد إعادة قراءة حالته: استرجاع كامل متزامن إمّا يسبق (فلا شراء) وإمّا
   * ينتظر فيجد البند عند المورّد (ITEM_IN_FLIGHT)، فلا يُشترى من المورّد لطلب استُرجع ماله.
   */
  private async claim(orderItemId: string) {
    const head = await this.prisma.orderItem.findUnique({ where: { id: orderItemId }, select: { orderId: true } });
    if (!head) return null;
    const count = await this.prisma.$transaction(async (tx) => {
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: head.orderId }]);
      const order = await tx.order.findUniqueOrThrow({ where: { id: head.orderId }, select: { status: true } });
      if (!OPEN_PAID_STATUSES.includes(order.status)) return 0;
      const claimed = await tx.orderItem.updateMany({
        // لا شراء من المورّد لطلب لم يُدفع أو أُلغي أو استُرجع، حتى عبر «إعادة المحاولة» اليدوية
        where: { id: orderItemId, status: { in: ['PENDING', 'FAILED'] }, order: { is: PAID_ORDER } },
        data: { status: 'PROCESSING', attemptCount: { increment: 1 } },
      });
      return claimed.count;
    });
    if (count === 0) return null;

    return this.prisma.orderItem.findUniqueOrThrow({
      where: { id: orderItemId },
      // ظهور المنتج: ما فتحه وضع التجربة يُفحص رصيد مورّده قبل الشراء
      include: { inputs: true, order: { select: CAP_ORDER_SELECT }, product: { select: { isActive: true, metadata: true } } },
    });
  }

  /**
   * القيم الحساسة لهذا البند (مفكوكة، في الذاكرة فقط) لمحوها من كل نص يعيده المورّد في كل مسار: الشراء والمتابعة
   * والبحث بالمفتاح وإعادة الإرسال. قيمة تعذّر فكّها لا تُحسب (لا تُرسل أصلًا).
   */
  private secretsFor(item: { inputs: Array<{ value: string; isSensitive: boolean }> }): string[] {
    return secretsOf(item.inputs, (v) => {
      try {
        return this.crypto.decrypt(v);
      } catch {
        return '';
      }
    });
  }

  /** مدخلات الزبون للمورّد: الحساسة تُفكّ هنا فقط؛ الممحوة (بعد التسليم أو 7 أيام) لا تُرسل. */
  private decryptInputs(inputs: Array<{ fieldKey: string; value: string; isSensitive: boolean }>) {
    return Object.fromEntries(
      inputs.filter((i) => !(i.isSensitive && isPurged(i.value)))
        .map((i) => [i.fieldKey, i.isSensitive ? this.crypto.decrypt(i.value) : i.value]),
    );
  }

  private async deliver(itemId: string, providerId: string, outcome: Extract<FulfilOutcome, { status: 'DELIVERED' }>) {
    await this.prisma.$transaction(async (tx) => {
      // قفل الطلب وإعادة قراءة حالته: طلب استُرجع أو أُلغي أثناء انتظار المورّد لا يُسلَّم له
      // الكود، وإلا نال الزبون الكود والمال معًا. تبقى نتيجة المورّد في سجل الاستدعاءات.
      const { orderId } = await tx.orderItem.findUniqueOrThrow({ where: { id: itemId }, select: { orderId: true } });
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: orderId }]);
      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
      if (!OPEN_PAID_STATUSES.includes(order.status)) {
        await tx.orderItem.updateMany({
          where: { id: itemId, status: 'PROCESSING' },
          data: { status: 'FAILED', lastError: `order_${order.status.toLowerCase()}: supplier delivered ${outcome.providerRef} after the order closed` },
        });
        this.logger.error(`Order ${orderId} is ${order.status}; results of ${outcome.providerRef} for item ${itemId} not attached`);
        return;
      }
      // شرطي: إن سلّم موظف البند يدويًا أثناء انتظار المورّد، لا يحصل الزبون على مجموعة أكواد ثانية
      const { count } = await tx.orderItem.updateMany({
        where: { id: itemId, status: 'PROCESSING' },
        data: {
          status: 'DELIVERED',
          fulfilledByProviderId: providerId,
          deliveredAt: new Date(),
          lastError: null,
        },
      });
      if (count === 0) {
        // البند سُلّم أو أُلغي بطريق آخر: تبقى نتيجة المورّد في سجل الاستدعاءات للمراجعة
        this.logger.error(`Item ${itemId} was no longer PROCESSING when ${outcome.providerRef} delivered; results not attached`);
        return;
      }
      await tx.orderResult.createMany({
        data: outcome.results.map((r) => ({
          orderItemId: itemId,
          resultType: r.resultType,
          valueEnc: this.crypto.encrypt(r.value), // codes are secrets
          providerRef: outcome.providerRef,
        })),
      });
    });
  }

  private async fail(itemId: string, code: string, message: string): Promise<FulfilmentResult> {
    this.metrics.fulfilmentAttempts.inc({ result: 'failed' });
    // شرطي: لا يقلب فشلُ المورّد بندًا سلّمه موظف يدويًا إلى «فشل»
    await this.prisma.orderItem.updateMany({
      where: { id: itemId, status: { in: ['PENDING', 'PROCESSING'] } },
      data: { status: 'FAILED', lastError: `${code}: ${message}`.slice(0, 500) },
    });
    return { status: 'FAILED', error: message };
  }

  private async recordCall(
    orderItemId: string,
    providerId: string,
    idempotencyKey: string | null,
    requestBody: Record<string, unknown>,
    outcome: FulfilOutcome,
    durationMs: number,
    attemptNo: number,
    endpoint: 'fulfil' | 'status' = 'fulfil',
  ) {
    try {
      return await this.createCall(orderItemId, providerId, idempotencyKey, requestBody, outcome, durationMs, attemptNo, endpoint);
    } catch (err) {
      // المفتاح ثابت عبر المحاولات وعمود provider_calls.idempotencyKey فريد: المحاولة
      // التالية بالمفتاح نفسه تُسجَّل بلا قيمة في العمود (المفتاح باقٍ في requestBody)
      if ((err as { code?: string }).code !== 'P2002' || idempotencyKey === null) throw err;
      return this.createCall(orderItemId, providerId, null, requestBody, outcome, durationMs, attemptNo, endpoint);
    }
  }

  private createCall(
    orderItemId: string,
    providerId: string,
    idempotencyKey: string | null,
    requestBody: Record<string, unknown>,
    outcome: FulfilOutcome,
    durationMs: number,
    attemptNo: number,
    endpoint: 'fulfil' | 'status',
  ) {
    return this.prisma.providerCall.create({
      data: {
        providerId,
        orderItemId,
        endpoint,
        httpMethod: endpoint === 'status' ? 'GET' : 'POST',
        idempotencyKey,
        requestBody: requestBody as Prisma.InputJsonValue,
        responseBody: (outcome.raw ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        success: outcome.status !== 'FAILED',
        errorCode: outcome.status === 'FAILED' ? outcome.errorCode : null,
        errorMessage: outcome.status === 'FAILED' ? outcome.errorMessage.slice(0, 500) : null,
        attemptNo,
        durationMs,
      },
    });
  }

  /** Transport-level failures mark the provider unhealthy for the health job. */
  private async noteProviderFailure(providerId: string, outcome: FulfilOutcome, code = '') {
    if (outcome.status !== 'FAILED') return;
    if (outcome.errorCode === 'transport_error' || outcome.errorCode.startsWith('http_5')) {
      await this.prisma.provider.update({ where: { id: providerId }, data: { isHealthy: false } });
    }
    // مفتاح مرفوض أو محفظة موقوفة، حين يقول المحوّل صراحة إن الرفض للحساب كله (raw.accountRefusal): كل شراء
    // تالٍ سيُرفض، فلا يُرشَّح المورّد حتى يُصلح المالك الربط. رفض 403 لمنتج واحد عند مورّد آخر لا يوقفه.
    if ((outcome.raw as { accountRefusal?: unknown } | null)?.accountRefusal === true) {
      await this.prisma.provider.update({ where: { id: providerId }, data: { isHealthy: false } });
      const blocked = outcome.errorCode === 'wallet_blocked';
      await this.staff?.notify({
        type: 'supplier.account',
        priority: 'URGENT',
        title: `المورّد ${code || 'غير معروف'} يرفض طلبات الشراء`,
        body: blocked
          ? 'المورّد رفض الشراء لأن المحفظة أو الحساب عنده موقوف. أوقفنا الشراء منه حتى تراجع حسابك عنده ثم تفتح صفحته في «المورّدون».'
          : 'المورّد رفض مفتاح الربط. أوقفنا الشراء منه حتى تضع مفتاحًا جديدًا من «المورّدون» ← «تغيير المفتاح».',
        link: `/suppliers/${providerId}`,
        dedupeKey: `supplier.account:${providerId}`,
        entityType: 'Provider',
        entityId: providerId,
        data: { errorCode: outcome.errorCode },
      });
    }
  }

  /**
   * خصم المورّد أكثر من الحد بعد قبول الطلب (raw.priceAboveCap): يُطفأ ربط هذا المنتج بهذا المورّد (ويصبح
   * التسليم يدويًا إن لم يبقَ ربط آخر)، ويُكتب السبب في metadata المنتج ليراه المالك، وتنبيه عاجل واحد لكل
   * منتج في اليوم. لا يرمي: الطلب نفسه سُلّم أو ينتظر، وهذا حماية للطلبات التالية فقط.
   */
  private async stopAboveCap(itemId: string, providerId: string, raw: Record<string, unknown>) {
    try {
      const item = await this.prisma.orderItem.findUniqueOrThrow({
        where: { id: itemId },
        select: { productId: true, productNameAr: true, order: { select: { orderNumber: true, id: true } } },
      });
      const link = await this.prisma.productProvider.findFirst({ where: { productId: item.productId, providerId } });
      const unitPrice = typeof raw.unitPrice === 'number' ? raw.unitPrice : null;
      const cap = typeof raw.cap === 'number' ? raw.cap : link ? purchaseCapOfLink(link.providerCost) : null;
      const at = new Date().toISOString();
      await this.prisma.$transaction(async (tx) => {
        await tx.productProvider.updateMany({ where: { productId: item.productId, providerId }, data: { isActive: false } });
        const otherActive = await tx.productProvider.count({ where: { productId: item.productId, isActive: true } });
        // قاعدة المالك «لا شيء يدويًا»: بلا ربط آخر يُخفى المنتج (لا تسليم يدوي)، ويعود حين يعيد المالك التفعيل
        const hid = otherActive === 0
          ? (await tx.product.updateMany({ where: { id: item.productId, isActive: true }, data: { isActive: false } })).count > 0
          : false;
        const mark = JSON.stringify({ at, orderNumber: item.order.orderNumber, unitPrice, cap, ...(hid && { hidProduct: true }) });
        await tx.$executeRaw`
          UPDATE products SET metadata = COALESCE(metadata, '{}'::jsonb)
            || jsonb_build_object(${CAP_STOP_KEY}::text,
              COALESCE(metadata->(${CAP_STOP_KEY}::text), '{}'::jsonb) || jsonb_build_object(${providerId}::text, ${mark}::jsonb)),
            "updatedAt" = now()
          WHERE id = ${item.productId}::uuid`;
        await tx.auditLog.create({
          data: {
            userId: null, action: 'providers.link_stopped_above_cap', entityType: 'ProductProvider', entityId: link?.id ?? item.productId,
            after: { providerId, productId: item.productId, orderNumber: item.order.orderNumber, unitPrice, cap } as Prisma.InputJsonValue,
          },
        });
      });
      this.logger.warn(`link ${item.productId}/${providerId} stopped: charged ${unitPrice} above cap ${cap} on ${item.order.orderNumber}`);
      await this.staff?.notify({
        type: 'supplier.cap_breach',
        priority: 'URGENT',
        title: `خصم المورّد أكثر من الحد في الطلب ${item.order.orderNumber}`,
        body: `ارتفع سعر المورّد بين التسعير والشراء: خُصم ${unitPrice ?? 'غير معروف'} دولار للقطعة من «${item.productNameAr}» والحد ${cap ?? 'غير معروف'} دولار. سُلّم الطلب، وأوقفنا ربط هذا المنتج بالمورّد (وأُخفي المنتج إن لم يكن له مورّد آخر) حتى تراجع السعر وتعيد تفعيل التسليم التلقائي.`,
        link: `/suppliers/${providerId}`,
        dedupeKey: `supplier.cap_breach:${item.productId}:${at.slice(0, 10)}`,
        entityType: 'Product',
        entityId: item.productId,
        data: { orderId: item.order.id, providerId, unitPrice, cap },
      });
    } catch (err) {
      this.logger.error(`could not stop link after a price above cap on item ${itemId}: ${(err as Error).message}`);
    }
  }

  /** حالة عالقة يطلب فيها المورّد موظفًا (raw.needsStaff): تنبيه واحد لكل بند، لا في كل دورة استعلام. */
  private async attention(itemId: string, providerId: string, outcome: FulfilOutcome) {
    const text = (outcome.raw as { needsStaff?: unknown } | null)?.needsStaff;
    if (outcome.status !== 'PENDING' || typeof text !== 'string' || !text || !this.staff) return;
    const dedupeKey = `supplier.stuck:${itemId}`;
    try {
      const seen = await this.prisma.staffNotification.findUnique({ where: { dedupeKey }, select: { id: true } });
      if (seen) return;
      const item = await this.prisma.orderItem.findUnique({ where: { id: itemId }, select: { orderId: true, order: { select: { orderNumber: true } } } });
      await this.staff.notify({
        type: 'supplier.stuck',
        priority: 'HIGH',
        title: `طلب عالق عند المورّد${item?.order?.orderNumber ? ` (${item.order.orderNumber})` : ''}`,
        body: text.slice(0, 500),
        link: item ? `/orders/${item.orderId}` : `/suppliers/${providerId}`,
        dedupeKey,
        entityType: 'OrderItem',
        entityId: itemId,
      });
    } catch (err) {
      this.logger.warn(`stuck notice for item ${itemId} not raised: ${(err as Error).message}`);
    }
  }
}

/** الحد المتفق عليه للربط بالدولار (providerCost)، رقمًا للتنبيه. */
function purchaseCapOfLink(providerCost: Prisma.Decimal.Value): number {
  return new Prisma.Decimal(providerCost).toNumber();
}

/** providers.extraConfig.dailyLimit, when the owner set one. */
function dailyLimit(config: Record<string, unknown> | undefined): number | null {
  const v = config?.dailyLimit;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * أقصى ما يُدفع للمورّد في القطعة: التكلفة المتفق عليها (providerCost بعملة الأساس)، ولا
 * يتجاوز ما دفعه الزبون فعلًا في القطعة — سعرها في الطلب (unitPrice بعملة الطلب) مقسومًا على
 * سعر صرف الطلب (fxRate: وحدات عملة الطلب لكل وحدة أساس) ناقص سنت. فرفع المالك للتكلفة
 * والسعر معًا لاحقًا لا يجعل إعادة محاولة طلب قديم شراءً بخسارة.
 */
export function purchaseCap(
  item: {
    unitPrice: Prisma.Decimal.Value;
    order: {
      fxRate: Prisma.Decimal.Value;
      /** طلب بسعر الجملة: هامش الصرف والحد الأدنى للهامش المجمّدان مع العرض (null لطلب الزبون). */
      fxMarkup?: Prisma.Decimal.Value | null;
      wholesaleMinMarginPercent?: Prisma.Decimal.Value | null;
    };
  },
  providerCost: Prisma.Decimal.Value,
): { maxUnitCost: number; saleCeiling?: number } {
  const cost = new Prisma.Decimal(providerCost);
  const rate = new Prisma.Decimal(item.order.fxRate);
  if (!rate.gt(0)) return { maxUnitCost: cost.toNumber() };
  let ceiling = new Prisma.Decimal(item.unitPrice).div(rate).minus(SALE_MARGIN).toDecimalPlaces(4, Prisma.Decimal.ROUND_DOWN);
  // سعر الجملة: لا يُدفع للمورّد أكثر مما قبضناه (بعد هامش الصرف) ÷ (1 + الحد الأدنى)، فلا يُشترى من رابط أغلى
  // بهامش أقل من الحد الأدنى، ولا بخسارة في عملة يضاف إليها هامش صرف
  const min = item.order.wholesaleMinMarginPercent;
  if (min !== null && min !== undefined) {
    const markup = new Prisma.Decimal(item.order.fxMarkup ?? 1);
    const factor = new Prisma.Decimal(1).plus(new Prisma.Decimal(min).div(100));
    const wholesale = new Prisma.Decimal(item.unitPrice)
      .div(rate.mul(markup.gt(0) ? markup : 1))
      .div(factor)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_DOWN);
    ceiling = Prisma.Decimal.min(ceiling, wholesale);
  }
  return { maxUnitCost: Prisma.Decimal.min(cost, ceiling).toNumber(), saleCeiling: ceiling.toNumber() };
}

/** نتيجة طلب أُرسل ولم يُعرف مصيره: يحلّها ProviderEngine.pollItem بإعادة الإرسال بالمفتاح نفسه. */
function unconfirmed(idempotencyKey: string, note: string): FulfilOutcome {
  const ref = `${UNCONFIRMED_REF_PREFIX}${idempotencyKey}`;
  return { status: 'PENDING', providerRef: ref, raw: { order_id: ref, note } };
}
