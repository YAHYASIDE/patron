import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { OrderItemStatus, OrderStatus, PaymentGateway, Prisma } from '@prisma/client';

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
import { TRIAL_BALANCE_SHARE as BALANCE_SHARE } from './supplier-balance';
import { PIN_REF_PREFIX } from './adapters/reloadly.adapter';
import { isVoucherSku } from './prepaid-voucher-policy';
import { funded, purchaseFunded } from './supplier-balance';
import { parseBalanceFailure } from './balance-failure';
import { SensitiveInputsService } from './sensitive-inputs.service';
import { isPurged, safeToken, scrubSecrets, secretsOf, withoutSupplierText } from './sensitive-inputs';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import {
  CLOSED_STAFF_DELIVERED_CODE, OpenSupplierOrder, RELEASED_CODE, RELEASE_UNPINNED_CODE, findOpenSupplierOrder, findReleasedOrder, isUnconfirmed, refOf, resolveUnresolvedNotice,
  supplierOrderOpen, unresolvedNoticeKey, watchUntilFromNow,
} from './supplier-order';
import { purchaseCap } from './purchase-cap';
import { DeferredSettingsService } from '../catalog/deferred-settings.service';
import { deferredDeadline } from '../catalog/deferred';
import { DeferredAwaitingService } from './deferred-awaiting.service';

// حدّ الشراء في ملفه (يقرؤه أيضًا حساب «بانتظار الرصيد» دون دورة استيراد مع المحرّك)
export { purchaseCap };

/** وسائل دفع يجوز معها انتظار الرصيد ثم الاسترجاع الآلي إلى المحفظة (التسليم المؤجَّل). */
export const DEFERRABLE_GATEWAYS: PaymentGateway[] = ['WALLET', 'MANUAL'];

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

/** حقول الطلب التي يقرأها حدّ الشراء (purchaseCap)، ومنها حدّ طلبات الجملة. */
const CAP_ORDER_SELECT = { fxRate: true, fxMarkup: true, wholesaleMinMarginPercent: true } as const;

/** ننتظر 20 ثانية بعد قبول المورّد (أو نية الشراء) قبل أول سؤال، و50 بندًا في كل دورة. */
const POLL_AFTER_MS = 20_000;
const POLL_BATCH = 50;
/** المسح القديم (طلبات كتبها الكود السابق): يتوقف بعد 3 أيام كما كان. */
const LEGACY_POLL_FOR_MS = 3 * 24 * 3_600_000;
/**
 * نية شراء بلا ردّ أقدم من هذا: توقف العامل أو انقطع الاتصال بعد كتابتها، فيُسأل المورّد نفسه بالمفتاح
 * نفسه. أطول بكثير من أي مهلة محوّل (providers.timeoutMs، 20 ثانية افتراضيًا)، فلا يُسأل عن طلب ما زال يُرسل.
 */
const SUBMIT_STALE_MS = 5 * 60_000;
/** حجزٌ بلا نية شراء بعد هذه المدة: توقف العامل قبل الإرسال، فلم يُرسل شيء ويُحرَّر البند للموظف. */
const CLAIM_STALE_MS = 10 * 60_000;
/** بعد هذا العدد من محاولات الحسم بلا نتيجة: تنبيه عاجل للمالك، ثم سؤال المورّد كل 30 دقيقة فقط. */
export const RECONCILE_ALERT_CHECKS = 30;
const SLOW_RECHECK_MS = 30 * 60_000;
/** «غير موجود» لا يحرّر الطلب إلا بعد هذا العدد من الإجابات المتتالية، وبعد مهلة المحوّل notFoundFinalAfterMs. */
export const NOT_FOUND_RELEASE_COUNT = 3;
/**
 * طلب أُغلق دون أن يثبت أن المورّد لم ينفّذه («غير موجود»، إغلاق الموظف، تسليم يدوي مع الإغلاق) يُسأل
 * عنه مرة كل ساعة حتى provider_calls.watchUntil (72 ساعة)؛ إن ظهر مُنفَّذًا حُجزت أكواده ونُبّه المالك.
 * بعد «غير موجود» يكون الشراء التالي للبند عند المورّد نفسه فقط (بالمفتاح نفسه) طوال المراقبة.
 */
const WATCH_RECHECK_MS = 60 * 60_000;
/** طلب مفتوح أقدم من هذا لا يُعاد إرساله أبدًا (قد ينسى المورّد المفتاح): سؤال بالمفتاح فقط، أو الموظف. */
const RESEND_MAX_AGE_MS = 3 * 24 * 3_600_000;
/** سطر شراء حرّره «غير موجود» ثم ظهر طلبه (provider_calls.errorCode). */
const APPEARED_CODE = 'order_appeared_after_release';

/** سبب وصول أكواد المورّد بعد حسم البند، بالعربية للمالك. */
const HELD_REASON_AR: Record<string, string> = {
  after_manual: 'بعد أن سلّمه موظف يدويًا',
  after_stock: 'بعد أن سُلّم من المخزون',
  second_delivery: 'وكان البند قد سُلّم من طلب شراء آخر',
  after_failed: 'بعد أن عُلّم البند فاشلًا',
  after_refunded: 'بعد استرجاع مبلغ الطلب',
  after_cancelled: 'بعد إلغاء الطلب',
  after_completed: 'بعد اكتمال الطلب بطريق آخر',
  after_release: 'بعد أن عُدّ «غير موجود» عند المورّد وحُرِّر البند',
  after_staff_close: 'بعد أن أغلق موظف طلب المورّد',
};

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
    // التنبيهات العاجلة للمالك: اشتباه دفع مزدوج، وطلب عند المورّد لا يُحسم
    @Optional() private staff?: StaffNotificationsService,
    // بيانات دخول الزبون تُمحى فور التسليم
    @Optional() private sensitive?: SensitiveInputsService,
    // التسليم المؤجَّل: بند بلا مورّد مموّل ينتظر الرصيد بدل أن يفشل؛ غيابهما = السلوك السابق
    @Optional() private deferredSettings?: DeferredSettingsService,
    @Optional() private awaiting?: DeferredAwaitingService,
  ) {}

  /**
   * «إعادة المحاولة» من لوحة الإدارة: ترفض بوضوح طلبًا لم يُدفع أو اكتمل بدل أن تشتري له من المورّد.
   */
  async retry(orderItemId: string, forceProviderId?: string): Promise<FulfilmentResult & { orderId: string }> {
    const paid = await this.prisma.orderItem.findFirst({
      where: { id: orderItemId, order: { is: PAID_ORDER } },
      select: { orderId: true, status: true, deferredRefundId: true },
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
    if (paid.status !== 'PENDING' && paid.status !== 'FAILED' || paid.deferredRefundId) {
      throw new BadRequestException({ error: 'ITEM_NOT_RETRYABLE', message: 'هذا البند سُلّم أو أُلغي أو استُرجع، فلا شراء له من المورّد.' });
    }
    // طلب مفتوح عند المورّد (أيًا كان حال البند): لا شراء جديد ولا إعادة إرسال من هنا. يحسمه المسوّي عند
    // المورّد نفسه (سؤال بالمرجع أو بالمفتاح)، أو الموظف بعد تأكيد المورّد
    if (await findOpenSupplierOrder(this.prisma, orderItemId)) {
      throw supplierOrderOpen('لهذا البند طلب شراء مفتوح عند المورّد لم يُحسم بعد: يسأل عنه المتجر المورّد نفسه تلقائيًا. '
        + 'إن أكّد لك المورّد أنه لم ينفّذه فاضغط «المورّد أكّد عدم التنفيذ» ثم أعد الشراء.');
    }
    const released = await findReleasedOrder(this.prisma, orderItemId);
    if (released && forceProviderId && forceProviderId !== released.providerId) {
      throw supplierOrderOpen('حُرِّر طلب هذا البند عند مورّده لأنه «غير موجود»، ولم يمضِ بعدُ ما يكفي للتأكد أنه لن يظهر: الشراء الجديد عند المورّد نفسه فقط (بالمفتاح نفسه).');
    }
    return { ...(await this.fulfilItem(orderItemId, forceProviderId)), orderId: paid.orderId };
  }

  async fulfilItem(orderItemId: string, forceProviderId?: string): Promise<FulfilmentResult> {
    // التسليم المؤجَّل: لا مورّد رصيده يكفي الآن → لا سؤال ولا شراء عند أي مورّد، والبند ينتظر الرصيد
    const parked = forceProviderId ? null : await this.parkIfUnfunded(orderItemId);
    if (parked) return parked;

    const item = await this.claim(orderItemId);
    if (!item) return { status: 'PROCESSING' }; // another worker owns it

    // طلب سابق عند مورّد لم يُحسم: لا إرسال من هنا أبدًا. يُسأل المورّد نفسه كما يسأله المسوّي (بالمرجع
    // أو بالمفتاح، وإعادة الإرسال بشروطها فقط)، ولا يُعدّ رفض إعادة الإرسال رفضًا للطلب الأول
    let open = await findOpenSupplierOrder(this.prisma, item.id);
    if (open?.legacy) {
      open = await this.adopt(item.orderId, item.id, open);
      if (!open) return { status: 'PROCESSING' }; // طلب مفتوح آخر سبقه: لا شراء
    }
    if (open) return this.followOpen(item, open);

    // طلب حُرِّر بـ«غير موجود» قريبًا: الشراء التالي عند المورّد نفسه فقط (المفتاح نفسه لم يتجدّد)، وما دام
    // المورّد وربطه مفعّلَين؛ وإلا يبقى للموظف (تسليم يدوي، أو تحرير الحصر بعد تأكيد المورّد)
    const released = await findReleasedOrder(this.prisma, item.id);
    const onlyProviderId = released?.providerId ?? forceProviderId;
    let candidates = onlyProviderId
      ? await this.prisma.productProvider.findMany({
          where: {
            productId: item.productId,
            providerId: onlyProviderId,
            ...(released && { isActive: true, provider: { isActive: true } }),
          },
          include: { provider: true },
        })
      : await this.registry.candidatesFor(item.productId);

    if (isVoucherSku(item.product?.sku) || candidates.some(c => isVoucherSku(c.providerSku))) {
      if (!isVoucherSku(item.product?.sku) || candidates.length !== 1 || !candidates[0].isActive ||
        candidates[0].providerSku !== item.product.sku || candidates[0].provider.code !== 'gamesdrop') {
        return this.fail(item.id, 'voucher_ineligible', 'The voucher supplier mapping is not confirmed');
      }
    }

    if (candidates.length === 0) {
      if (released) {
        return this.fail(item.id, 'pinned_supplier_unavailable',
          'The supplier that answered "order not found" is disabled or unlinked; no purchase elsewhere until staff clear the pin');
      }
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
    const balanceBlocks: Array<{ providerId: string; message: string }> = [];

    for (const candidate of candidates) {
      const supplier = await this.registry.credentialsFor(candidate.providerId);
      const { adapter, creds, code } = supplier;
      const cap = purchaseCap(item, candidate.providerCost);

      // المورّد ذو السعر الثابت يأخذ التكلفة المتفق عليها: إن تجاوزت ما دفعه الزبون فلا شراء عنده.
      if (!adapter.quotesLivePrice && cap.saleCeiling !== undefined && cap.maxUnitCost < Number(candidate.providerCost)) {
        lastError = `below_sale_price: ${code} cost ${Number(candidate.providerCost)} is above what the customer paid (${cap.saleCeiling} per unit)`;
        previousProviderCode = code;
        continue;
      }

      // The owner's daily cap: once reached, this supplier buys nothing more today
      // and the item falls through to the next supplier or to manual delivery.
      const dayCap = dailyLimit(creds.config);
      if (dayCap !== null) {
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
      if (!open && !funded(candidate.provider, Number(candidate.providerCost) * item.quantity, Date.now(), isVoucherSku(candidate.providerSku))) {
        lastError = `balance_short: ${code} balance ${Number(candidate.provider.balance)} ${candidate.provider.balanceCurrency ?? '?'} does not cover ${Number(candidate.providerCost) * item.quantity} USD`;
        balanceBlocks.push({ providerId: candidate.providerId, message: lastError });
        previousProviderCode = code;
        continue;
      }

      // وضع التجربة (طلب المالك، 18 ديسمبر 2026) يُظهر منتجات حجبها رصيد المورّد: لا يُرسل طلب شراء تتجاوز
      // أقصى تكلفته نصف رصيد المورّد الآن (كحصة بوابة رصيد الهاتف، فيتسع الرصيد لشراءين متزامنين). يعمل ما دام
      // الوضع مفعّلًا، ولمنتج فتحه الوضع (مخفي بعلامة آلية) حتى بعد إطفائه. يذهب البند إلى المورّد التالي أو للمعالجة اليدوية.
      if ((await this.trial?.enabled()) || trialOpened(item)) {
        const short = await this.balanceShortfall(candidate.provider, supplier, Number(candidate.providerCost) * item.quantity);
        if (short) {
          lastError = `balance_guard: ${code} ${short}`;
          balanceBlocks.push({ providerId: candidate.providerId, message: lastError });
          previousProviderCode = code;
          continue;
        }
      }

      // Distinguishing a failover from a first attempt is what makes
      // "the primary is degraded" visible before customers notice.
      if (previousProviderCode) {
        this.metrics.providerFailovers.inc({ from_provider: previousProviderCode, to_provider: code });
      }

      const key = await this.supplierKey(item.id, candidate.providerId);
      // نية الشراء تُكتب وتُثبَّت قبل الإرسال: توقف العامل أو انقطاع الاتصال بعدها يترك طلبًا مفتوحًا ظاهرًا
      // يحسمه المسوّي عند المورّد نفسه. تُرفض إن سُلّم البند بطريق آخر بعد الحجز، أو كان له طلب مفتوح آخر.
      const callId = await this.openIntent(item, candidate, key, compared);
      if (!callId) return { status: 'PROCESSING' };
      const { outcome, durationMs } = await this.submit(item, candidate, supplier, inputs, key);

      if (outcome.status !== 'FAILED') return this.apply(item.id, candidate.providerId, outcome, callId, durationMs);
      await this.closeFailed(callId, outcome, durationMs);

      lastError = `${outcome.errorCode}: ${outcome.errorMessage}`;
      previousProviderCode = code;
      await this.noteProviderFailure(candidate.providerId, outcome, code);

      // A definitive rejection will not change on the next provider either.
      if (!outcome.retryable) break;
      this.logger.warn(`Provider ${candidate.providerId} failed for item ${item.id}, trying next: ${lastError}`);
    }

    return this.fail(item.id, 'all_providers_failed', lastError, balanceBlocks);
  }

  /**
   * حسم طلب مفتوح عند المورّد (الاستعلام الدوري والمسوّي): يُسأل المورّد نفسه فقط، بالمرجع المعروف أو
   * بالمفتاح نفسه، ولا يُشترى من مورّد آخر أبدًا. نية بلا ردّ تُترك حتى تتقادم (ربما ما زال عامل يرسلها).
   */
  async pollItem(orderItemId: string): Promise<FulfilmentResult> {
    const item = await this.prisma.orderItem.findUniqueOrThrow({
      where: { id: orderItemId },
      include: { inputs: true, order: { select: CAP_ORDER_SELECT } },
    });
    let open = await findOpenSupplierOrder(this.prisma, item.id);
    if (!open) return { status: item.status };
    if (open.legacy) {
      // القاعدة القديمة لا تخصّ إلا بندًا ما زال «قيد المعالجة»
      if (item.status !== 'PROCESSING') return { status: item.status };
      open = await this.adopt(item.orderId, item.id, open);
      if (!open) return { status: item.status };
    }
    return this.followOpen(item, open);
  }

  /**
   * طلب مفتوح عند المورّد (المسوّي، أو شراء وجد طلبًا مفتوحًا): يُسأل المورّد نفسه بالمرجع أو بالمفتاح،
   * وإعادة الإرسال بشروطها فقط. نية بلا ردّ تُترك حتى تتقادم (ربما ما زال عامل يرسلها).
   */
  private async followOpen(item: EngineItem, open: OpenSupplierOrder): Promise<FulfilmentResult> {
    if (open.ref === null && Date.now() - open.createdAt.getTime() < SUBMIT_STALE_MS) {
      return { status: item.status === 'PROCESSING' ? 'PROCESSING' : item.status };
    }

    const checks = await this.noteCheck(open.id);
    const supplier = await this.registry.credentialsFor(open.providerId);
    const result = isUnconfirmed(open)
      ? await this.replay(item, supplier, open)
      : await this.settle(item, supplier, open, await this.check(supplier, open.ref!, this.cleanerFor(item.inputs), isVoucherSku(open.sku)), { ref: open.ref! });
    if (result.status === 'PROCESSING' && checks >= RECONCILE_ALERT_CHECKS && checks % RECONCILE_ALERT_CHECKS === 0) {
      await this.alertUnresolved(item.id, open.providerId, checks);
    }
    return result;
  }

  /**
   * طلب أُرسل ولم يُعرف مصيره (نية بلا ردّ، أو مهلة، أو 5xx): يُسأل عنه المورّد نفسه بالمفتاح نفسه. المورّد
   * الذي يبحث بالمفتاح (lookupByKey) يُسأل به فقط، فلا يُعاد التسعير ولا إنشاء الطلب. غيره يُعاد إليه
   * الإرسال بالمفتاح نفسه، فيعيد طلبه الأصلي إن نفّذه، أو ينفّذه مرة واحدة إن لم يصله؛ وذلك لبند ما زال
   * «قيد المعالجة» فقط. لا مورّد آخر أبدًا.
   */
  private async replay(item: EngineItem, supplier: Supplier, open: OpenSupplierOrder): Promise<FulfilmentResult> {
    const stored = open.key ?? (open.ref?.startsWith(UNCONFIRMED_REF_PREFIX) ? open.ref.slice(UNCONFIRMED_REF_PREFIX.length) : null);
    if (!stored) return { status: item.status }; // لا مفتاح يُسأل به: يحسمه الموظف
    const byKey = !!supplier.adapter.lookupByKey;
    // نية بلا أي ردّ (توقف العامل): المحوّل الذي يحسب مهلة إعادة الإرسال من الإرسال الأول يأخذ وقت النية
    const key = !byKey && supplier.adapter.marksFirstSend && open.ref === null && !stored.includes('~t')
      ? `${stored}~t${open.createdAt.getTime()}`
      : stored;
    const waiting: FulfilmentResult = { status: item.status === 'PROCESSING' ? 'PROCESSING' : item.status };
    let outcome: FulfilOutcome;
    if (byKey) {
      outcome = await this.lookup(supplier, key, this.cleanerFor(item.inputs), isVoucherSku(open.sku));
    } else {
      // إعادة الإرسال شراءٌ محتمل: لا لبند حُسم بطريق آخر، ولا لطلب أُغلق (استرجاع، إلغاء)، ولا لطلب قديم
      // ربما نسي المورّد مفتاحه. يبقى مفتوحًا وينبَّه المالك ليحسمه مع المورّد.
      const order = await this.prisma.order.findUnique({ where: { id: item.orderId }, select: { status: true } });
      const why = item.status !== 'PROCESSING' ? `item_${item.status.toLowerCase()}`
        : !order || !OPEN_PAID_STATUSES.includes(order.status) ? `order_${String(order?.status ?? 'missing').toLowerCase()}`
          : Date.now() - open.createdAt.getTime() > RESEND_MAX_AGE_MS ? 'too_old' : null;
      if (why) {
        await this.alertNoResend(item.id, open.providerId, why, open.id);
        return waiting;
      }
      // بيانات دخول الزبون مُحيت (بعد 7 أيام، أو مع حسم سابق): لا إعادة إرسال ببيانات ناقصة قد يقبلها المورّد
      // طلبًا آخر أو يرفضها فيُظن رفضًا للأول؛ يبقى للموظف
      if (item.inputs.some((i) => i.isSensitive && isPurged(i.value))) {
        await this.alertNoResend(item.id, open.providerId, 'inputs_purged', open.id);
        return waiting;
      }
      const link = await this.prisma.productProvider.findFirst({
        where: { productId: item.productId, providerId: open.providerId },
        include: { provider: { select: { isActive: true } } },
      });
      if (!link) {
        // حُذف الربط: لا إعادة إرسال، يبقى البند للموظف ليحسمه مع المورّد (لا «فشل» يفتح باب شراء ثانٍ)
        await this.alertNoResend(item.id, open.providerId, 'link_removed', open.id);
        return { status: 'PROCESSING' };
      }
      // مورّد أو ربط عطّله المالك: إعادة الإرسال شراءٌ محتمل، فلا تُرسل إليه؛ يبقى للموظف
      if (link.isActive === false || link.provider?.isActive === false) {
        await this.alertNoResend(item.id, open.providerId, 'supplier_inactive', open.id);
        return waiting;
      }
      // غيّر المالك عرض المنتج عند المورّد بعد الإرسال (ربما كان خاطئًا أو لمنطقة أخرى): لا إعادة إرسال بعرض آخر
      // (المفتاح نفسه بعرض آخر قد يكون طلبًا ثانيًا) ولا بالعرض القديم دون علمه؛ يبقى للموظف
      if (open.sku && open.sku !== link.providerSku) {
        await this.alertNoResend(item.id, open.providerId, 'sku_changed', open.id);
        return waiting;
      }
      // المورّد ذو السعر الثابت يأخذ تكلفة الربط الحالية، كما في الإرسال الأول: إن تجاوزت حدّ الشراء (ما دفعه
      // الزبون، وحدّ هامش الجملة) فلا إعادة إرسال بخسارة أو بهامش أقل من الحد الأدنى؛ يبقى للموظف
      if (!supplier.adapter.quotesLivePrice) {
        const cap = purchaseCap(item, link.providerCost);
        if (cap.saleCeiling !== undefined && cap.maxUnitCost < Number(link.providerCost)) {
          await this.alertNoResend(item.id, open.providerId, 'below_sale_price', open.id);
          return waiting;
        }
      }
      // يُعاد ما أُرسل أول مرة تمامًا: العرض نفسه وحدّ السعر نفسه (لا حدّ الربط بعد أن رفعته مراقبة الأسعار)
      const sent = { ...link, providerSku: open.sku ?? link.providerSku, providerCost: open.maxUnitCost ?? link.providerCost };
      outcome = (await this.submit(item, sent, supplier, this.decryptInputs(item.inputs), key)).outcome;
      // رفضُ إعادة الإرسال ليس رفضًا للطلب الأول (ربما نُفِّذ، والمورّد يرفض المفتاح المكرر): لا إغلاق ولا
      // مفتاح جديد، يبقى مفتوحًا وينبَّه الموظف مرة واحدة ليحسمه مع المورّد
      if (outcome.status === 'FAILED') {
        await this.attention(item.id, open.providerId, {
          status: 'PENDING',
          providerRef: `${UNCONFIRMED_REF_PREFIX}${stored}`,
          raw: {
            needsStaff: `انقطع الاتصال أثناء طلب شراء، ورفض المورّد إعادة إرساله (${outcome.errorCode}). ربما نُفِّذ الطلب الأول: `
              + 'راجع المورّد، فإن لم ينفّذه فاضغط «المورّد أكّد عدم التنفيذ»، وإن نفّذه فسلّم الزبون يدويًا مع إغلاق طلب المورّد.',
          },
        });
        return waiting;
      }
    }
    return this.settle(item, supplier, open, outcome, { key });
  }

  /** نتيجة سؤال المورّد عن طلب مفتوح: لا جديد، أو «غير موجود»، أو حسم (تسليم، رفض، مرجع حقيقي). */
  private async settle(
    item: EngineItem,
    supplier: Supplier,
    open: OpenSupplierOrder,
    outcome: FulfilOutcome,
    asked: { key?: string; ref?: string },
  ): Promise<FulfilmentResult> {
    const providerId = open.providerId;
    const waiting: FulfilmentResult = { status: item.status === 'PROCESSING' ? 'PROCESSING' : item.status };
    if (outcome.status === 'FAILED' && outcome.errorCode === 'order_not_found') return this.notFound(item, supplier, open, outcome);
    // فشل قابل لإعادة المحاولة (خطأ نقل، 5xx، نفاد مؤقت، سعر تغيّر…) لا يثبت أن الطلب الأول لم يُنفَّذ
    if (outcome.status === 'FAILED' && (outcome.retryable || outcome.errorCode === 'transport_error' || /^http_\d+$/.test(outcome.errorCode))) {
      return waiting;
    }
    // لا جديد (المرجع نفسه، أو غير مؤكد، أو لم يجد البحث بالمفتاح طلبًا معروفًا بعد): لا سطر سجلّ في كل دورة
    if (outcome.status === 'PENDING'
      && (outcome.providerRef === open.ref || outcome.providerRef.startsWith(UNCONFIRMED_REF_PREFIX)
        || (!!asked.key && outcome.providerRef.endsWith(asked.key)))) {
      // أول ردّ «غير مؤكد» لنية لم يصلها ردّ: يُحفظ، فيبقى وقت الإرسال الأول معروفًا للمحاولات التالية
      const firstRef = open.ref === null && outcome.providerRef.startsWith(UNCONFIRMED_REF_PREFIX);
      if (open.notFoundCount || firstRef) {
        await this.prisma.providerCall.updateMany({
          where: { id: open.id, openOrder: true },
          data: { notFoundCount: 0, ...(firstRef && { responseBody: (outcome.raw ?? Prisma.JsonNull) as Prisma.InputJsonValue }) },
        });
      }
      await this.attention(item.id, providerId, outcome);
      return waiting;
    }
    if (outcome.status === 'FAILED') {
      // رفض صريح: لم يُشترَ شيء، ويتجدّد المفتاح للمحاولة التالية عند هذا المورّد. الإغلاق وسطر الحسم معًا
      await this.prisma.$transaction(async (tx) => {
        await this.createCall(tx, item.id, providerId, null, { ...asked, lookup: true }, outcome, 0, item.attemptCount, 'status');
        await this.closeFailed(open.id, outcome, undefined, tx);
      });
      await resolveUnresolvedNotice(this.prisma, item.id);
      return this.fail(item.id, outcome.errorCode, outcome.errorMessage);
    }
    await this.recordCall(item.id, providerId, null, { ...asked, lookup: true }, outcome, 0, item.attemptCount, 'status');
    if (outcome.status === 'DELIVERED') {
      await this.deliver(item.id, providerId, outcome, open.id);
      return { status: 'DELIVERED', providerId };
    }
    // وُجد الطلب عند المورّد بمرجع حقيقي وما زال يُنفَّذ
    await this.prisma.providerCall.updateMany({
      where: { id: open.id, openOrder: true },
      data: { responseBody: (outcome.raw ?? Prisma.JsonNull) as Prisma.InputJsonValue, notFoundCount: 0 },
    });
    await this.attention(item.id, providerId, outcome);
    if (item.status === 'PROCESSING') {
      await this.prisma.orderItem.updateMany({ where: { id: item.id, status: 'PROCESSING' }, data: { fulfilledByProviderId: providerId } });
      return { status: 'PROCESSING', providerId, providerRef: outcome.providerRef };
    }
    // البند حُسم بطريق آخر والمورّد نفّذ طلبه: دفعنا له مرتين على الأرجح
    await this.alertDuplicate(item.id, providerId, outcome.providerRef, `after_${item.status.toLowerCase()}`, outcome.raw);
    return waiting;
  }

  /**
   * «غير موجود» عند المورّد. لا يحرّر الطلب إلا محوّلٌ يعرّف لنفسه نافذة آمنة (notFoundFinalAfterMs، مثل
   * GamesDrop الذي يبحث بـ transactionId في طلباته مباشرة)، وبعد NOT_FOUND_RELEASE_COUNT إجابات متتالية
   * وانقضاء النافذة منذ الإرسال. غير ذلك (Reloadly: قد يتأخر ظهور العملية في التقرير) يبقى مفتوحًا حتى
   * يحسمه المورّد أو الموظف. التحرير لا يجدّد المفتاح: إعادة الشراء عند المورّد نفسه تُرسل المفتاح نفسه،
   * فإن ظهر الطلب الأول متأخرًا أعاده المورّد بدل شراء ثانٍ.
   */
  private async notFound(item: EngineItem, supplier: Supplier, open: OpenSupplierOrder, outcome: Extract<FulfilOutcome, { status: 'FAILED' }>): Promise<FulfilmentResult> {
    const { notFoundCount } = await this.prisma.providerCall.update({
      where: { id: open.id },
      data: { notFoundCount: { increment: 1 } },
      select: { notFoundCount: true },
    });
    const window = supplier.adapter.notFoundFinalAfterMs;
    const age = Date.now() - open.createdAt.getTime();
    if (window === undefined || notFoundCount < NOT_FOUND_RELEASE_COUNT || age < window) {
      return { status: item.status === 'PROCESSING' ? 'PROCESSING' : item.status };
    }
    // الإغلاق وسطر الحسم في معاملة واحدة: لا لحظة يُرى فيها السطر مغلقًا بلا حسم
    const released = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.providerCall.updateMany({
        where: { id: open.id, openOrder: true },
        // يبقى success كما هو (لا رفض صريح فلا يتجدّد المفتاح)؛ errorCode يُخرجه من صرف اليوم ويُبقيه تحت المراقبة
        data: {
          openOrder: false, tracked: true, errorCode: RELEASED_CODE, errorMessage: outcome.errorMessage.slice(0, 500),
          watchUntil: watchUntilFromNow(), checkedAt: new Date(),
        },
      });
      if (!count) return false;
      await this.createCall(tx, item.id, open.providerId, null, { key: open.key, notFound: notFoundCount }, outcome, 0, item.attemptCount, 'status');
      return true;
    });
    if (!released) return { status: item.status };
    await resolveUnresolvedNotice(this.prisma, item.id);
    const minutes = Math.floor(age / 60_000);
    return this.fail(item.id, 'order_not_found', `${outcome.errorMessage} (${notFoundCount} answers over ${minutes} min)`);
  }

  /**
   * المسوّي (يستدعيه المسح الدوري كل دقيقة): الطلبات المفتوحة عند المورّدين التي حان سؤالها، والحجوزات
   * التي توقف عاملها قبل أي نية شراء. بعد RECONCILE_ALERT_CHECKS محاولة يُسأل المورّد كل 30 دقيقة فقط.
   */
  async dueForReconcile(now = new Date()): Promise<{ open: string[]; abandoned: string[]; watch: string[] }> {
    const after = new Date(now.getTime() - POLL_AFTER_MS);
    const slow = new Date(now.getTime() - SLOW_RECHECK_MS);
    const open = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT c."orderItemId" AS id FROM provider_calls c
      WHERE c."openOrder" AND c."orderItemId" IS NOT NULL AND c."createdAt" < ${after}
        AND (c."checks" < ${RECONCILE_ALERT_CHECKS} OR c."checkedAt" IS NULL OR c."checkedAt" < ${slow})
      ORDER BY c."checkedAt" ASC NULLS FIRST, c."createdAt" ASC
      LIMIT ${POLL_BATCH}`;
    // طلبات كتبها الكود السابق دون العلامة (أثناء النشر): تُتبنّى عند أول سؤال
    const legacy = await this.prisma.orderItem.findMany({
      where: {
        status: 'PROCESSING',
        fulfilledByProviderId: { not: null },
        providerCalls: { none: { openOrder: true } },
        updatedAt: { lt: after, gt: new Date(now.getTime() - LEGACY_POLL_FOR_MS) },
        order: { is: { status: { in: OPEN_PAID_STATUSES } } },
      },
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take: POLL_BATCH,
    });
    const abandoned = await this.prisma.orderItem.findMany({
      where: { status: 'PROCESSING', claimedAt: { lt: new Date(now.getTime() - CLAIM_STALE_MS) }, providerCalls: { none: { openOrder: true } } },
      select: { id: true },
      orderBy: { claimedAt: 'asc' },
      take: POLL_BATCH,
    });
    // طلبات أُغلقت دون أن يثبت عدم تنفيذها («غير موجود»، إغلاق الموظف، تسليم يدوي مع الإغلاق) وما زالت
    // تحت المراقبة: سؤال كل ساعة، فإن ظهرت مُنفَّذة نُبّه المالك وحُجزت أكوادها
    const watch = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT c."id" FROM provider_calls c
      WHERE c."watchUntil" > ${now} AND NOT c."openOrder" AND c."endpoint" = 'fulfil' AND c."orderItemId" IS NOT NULL
        AND (c."checkedAt" IS NULL OR c."checkedAt" < ${new Date(now.getTime() - WATCH_RECHECK_MS)})
      ORDER BY c."checkedAt" ASC NULLS FIRST
      LIMIT ${POLL_BATCH}`;
    return {
      open: [...new Set([...open.map((r) => r.id), ...legacy.map((r) => r.id)])],
      abandoned: abandoned.map((r) => r.id),
      watch: watch.map((r) => r.id),
    };
  }

  /**
   * حجزٌ توقف عامله قبل كتابة نية الشراء: لم يُرسل إلى أي مورّد شيء (النية تُكتب دائمًا قبل الإرسال)،
   * فيصير البند «فاشلًا» للموظف (إعادة المحاولة، أو التسليم اليدوي، أو الاسترجاع). تحت قفل الطلب، ولا
   * يُمسّ بند له طلب مفتوح (ولو بالقاعدة القديمة) ولا بند حجزه الكود السابق (claimedAt فارغ).
   */
  async releaseAbandonedClaim(orderItemId: string, now = new Date()): Promise<boolean> {
    const head = await this.prisma.orderItem.findUnique({ where: { id: orderItemId }, select: { orderId: true } });
    if (!head) return false;
    return this.prisma.$transaction(async (tx) => {
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: head.orderId }]);
      if (await findOpenSupplierOrder(tx, orderItemId)) return false;
      const { count } = await tx.orderItem.updateMany({
        where: { id: orderItemId, status: 'PROCESSING', claimedAt: { lt: new Date(now.getTime() - CLAIM_STALE_MS) } },
        data: { status: 'FAILED', claimedAt: null, lastError: 'claim_abandoned: the worker stopped before sending anything to a supplier' },
      });
      return count > 0;
    });
  }

  /**
   * مراقبة طلب أُغلق دون أن يثبت أن المورّد لم ينفّذه («غير موجود»، إغلاق الموظف، تسليم يدوي مع الإغلاق):
   * يُسأل المورّد نفسه بالمرجع أو بالمفتاح (سؤال فقط، لا إعادة إرسال أبدًا). إن ظهر مُنفَّذًا تُحجز أكواده
   * مشفّرة (أو تُسلَّم إن كان البند ما زال ينتظر) ويُنبَّه المالك عاجلًا، وتنتهي مراقبته. إن ظهر قيد التنفيذ
   * يُنبَّه المالك مرة واحدة لكل مرجع. يعيد البند إن تغيّر حاله.
   */
  async watchReleased(callId: string): Promise<string | null> {
    const row = await this.prisma.providerCall.findUnique({
      where: { id: callId },
      select: {
        id: true, providerId: true, orderItemId: true, idempotencyKey: true, requestBody: true, responseBody: true, openOrder: true,
        errorCode: true, watchUntil: true,
      },
    });
    if (!row?.orderItemId || row.openOrder || !row.watchUntil || row.watchUntil.getTime() <= Date.now()) return null;
    await this.prisma.providerCall.update({ where: { id: row.id }, data: { checks: { increment: 1 }, checkedAt: new Date() } });
    // البند اشتُري من جديد وطلبه مفتوح: المسوّي يتابعه، والمراقبة تعود في الدورة التالية
    if (await findOpenSupplierOrder(this.prisma, row.orderItemId)) return null;
    const supplier = await this.registry.credentialsFor(row.providerId);
    const sent = (row.requestBody as { idempotencyKey?: unknown } | null)?.idempotencyKey;
    const key = row.idempotencyKey ?? (typeof sent === 'string' ? sent : null);
    const ref = refOf(row.responseBody);
    const realRef = ref && !ref.startsWith(UNCONFIRMED_REF_PREFIX) ? ref : null;
    // المراقبة تعمل بعد الحسم، وبيانات الدخول تُمحى معه غالبًا: لا يُحفظ نص المورّد الحر فيها أبدًا، ويُمحى من الباقي
    // ما بقي من بيانات البند
    const clean = this.cleanerFor(
      await this.prisma.orderInput.findMany({ where: { orderItemId: row.orderItemId }, select: { value: true, isSensitive: true } }),
      true,
    );
    const strict = isVoucherSku((row.requestBody as { sku?: unknown } | null)?.sku);
    const outcome = realRef ? await this.check(supplier, realRef, clean, strict)
      : key && supplier.adapter.lookupByKey ? await this.lookup(supplier, key, clean, strict) : null;
    if (!outcome) return null;
    const released = row.errorCode === RELEASED_CODE || row.errorCode === RELEASE_UNPINNED_CODE;
    // «سلّم يدويًا وأغلق»: المورّد نفّذ هذا الطلب، فبقاؤه هو نفسه «قيد التنفيذ» ليس شراءً ثانيًا
    const staffDelivered = row.errorCode === CLOSED_STAFF_DELIVERED_CODE;
    const reason = released ? 'after_release' : 'after_staff_close';
    if (outcome.status === 'DELIVERED') {
      await this.prisma.providerCall.update({
        where: { id: row.id },
        data: { watchUntil: null, ...(released && { errorCode: APPEARED_CODE }) },
      });
      await this.recordCall(row.orderItemId, row.providerId, null, { key, watch: true }, outcome, 0, 0, 'status');
      await this.deliver(row.orderItemId, row.providerId, outcome, undefined, undefined, reason);
      return row.orderItemId;
    }
    if (outcome.status !== 'PENDING' || outcome.providerRef.startsWith(UNCONFIRMED_REF_PREFIX) || (key && outcome.providerRef.endsWith(key))) {
      return null;
    }
    // تعذّر السؤال (شبكة، خطأ المورّد): لا يثبت شيئًا عن أي طلب
    if ((outcome.raw as { lookupFailed?: unknown } | null)?.lookupFailed === true) return null;
    if (staffDelivered) {
      // طلب «سلّم وأغلق» بلا مرجع حقيقي: أول ما يجده السؤال بالمفتاح هو الطلب نفسه، فيُحفظ مرجعه ويُتابَع به
      if (!realRef) {
        const body = row.responseBody && typeof row.responseBody === 'object' && !Array.isArray(row.responseBody) ? row.responseBody : {};
        await this.prisma.providerCall.update({
          where: { id: row.id },
          data: { responseBody: { ...body, order_id: outcome.providerRef, refFoundByWatch: true } as Prisma.InputJsonValue },
        });
        return null;
      }
      if (sameOrderRef(outcome.providerRef, realRef)) return null;
    }
    // ما عدا ذلك ظهر طلب ما زال يُنفَّذ: بعد «المورّد أكّد عدم التنفيذ» أو «غير موجود» حتى بمرجعه نفسه (ربما اشتُري
    // البند من مورّد آخر بعدها)، أو بمرجع آخر غير طلب «سلّم وأغلق»
    // مرة واحدة لكل مرجع: تنبيه حسمه المالك لا يُعاد فتحه كل ساعة
    await this.alertDuplicate(row.orderItemId, row.providerId, outcome.providerRef, reason, outcome.raw, { once: 'pending' });
    return null;
  }

  // ─────────────── internals ───────────────

  /**
   * التسليم المؤجَّل (قرار المالك، 19 ديسمبر 2026): بند مدفوع لم يُرسل بعد (PENDING)، ولا طلب مفتوح له عند مورّد،
   * وكل روابطه المفعّلة عند مورّدين رصيدهم لا يكفي (supplier-balance.ts) → لا يُرسل إلى أي مورّد ولا يُعدّ فشلًا: يُعلَّم
   * «بانتظار الرصيد» مع آخر موعد (وقت الدفع + المهلة) ويُنبَّه المالك بالمبلغ الناقص، وتسلّمه الدورة الدقيقية حين
   * يُشحن الرصيد أو تسترجع ثمنه إلى المحفظة بعد الموعد. يعمل للبند المبيع مؤجَّلًا دائمًا، ولغيره ما دام الإعداد مفعّلًا.
   * بند فشل سابقًا (FAILED) يبقى على السلوك القديم (يتولاه الموظف). null = يُكمل الشراء كالمعتاد.
   */
  private async parkIfUnfunded(orderItemId: string): Promise<FulfilmentResult | null> {
    if (!this.deferredSettings) return null;
    const item = await this.prisma.orderItem.findUnique({
      where: { id: orderItemId },
      select: {
        id: true, orderId: true, productId: true, quantity: true, status: true, deferred: true,
        awaitingBalanceAt: true, deferredDeadline: true, deferredRefundId: true,
        product: { select: { isActive: true, metadata: true } },
        order: {
          select: {
            paidAt: true, status: true,
            payments: { where: { status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } }, select: { gateway: true } },
          },
        },
      },
    });
    if (!item || item.status !== 'PENDING' || item.deferredRefundId || !item.order.paidAt) return null;
    if (!OPEN_PAID_STATUSES.includes(item.order.status)) return null;
    // الاسترجاع الآلي يعود إلى المحفظة: لا ينتظر الرصيد إلا ما دُفع من المحفظة أو بالتحويل اليدوي. ما دُفع ببطاقة
    // (أو غيرها) يبقى على السلوك القديم (balance_short → فشل يتولاه الموظف)، فلا يتحوّل ماله رصيدًا في المتجر بلا موافقته
    const gateway = item.order.payments[0]?.gateway;
    if (!gateway || !DEFERRABLE_GATEWAYS.includes(gateway)) return null;
    // أي طلب شراء ذهب إلى مورّد لهذا البند (مفتوح، غير مؤكد، محرَّر بـ«غير موجود»، أو محسوم): لا تعليم أبدًا. يمضي
    // البند في مسار الشراء العادي بضماناته (لا شراء ثانٍ، ولا انتقال إلى مورّد آخر لطلب مفتوح أو محصور)
    if (await this.prisma.providerCall.count({ where: { orderItemId: item.id, endpoint: 'fulfil' } })) return null;
    const candidates = await this.registry.candidatesFor(item.productId);
    // بلا رابط صالح: الفشل المعتاد (no_provider) يتولاه الموظف
    if (candidates.length === 0 || candidates.some(c => isVoucherSku(c.providerSku))) return null;
    const half = (await this.trial?.enabled()) || trialOpened(item);
    if (candidates.some((c) => purchaseFunded(c.provider, Number(c.providerCost) * item.quantity, Date.now(), half, isVoucherSku(c.providerSku)))) return null;
    const settings = await this.deferredSettings.settings();
    if (!item.deferred && !settings.enabled) return null;

    const now = new Date();
    const deadline = item.deferredDeadline ?? deferredDeadline(item.order.paidAt, settings);
    const parked = await this.prisma.$transaction(async (tx) => {
      // قفل الطلب كما في الحجز: استرجاع متزامن إمّا يسبق (فلا تعليم) وإمّا ينتظر
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: item.orderId }]);
      // تحت القفل مرة أخرى: لا تعليم لبند ذهب طلب شرائه إلى مورّد بين القراءة والقفل
      if (await tx.providerCall.count({ where: { orderItemId: item.id, endpoint: 'fulfil' } })) return false;
      const { count } = await tx.orderItem.updateMany({
        where: { id: item.id, status: 'PENDING', deferredRefundId: null, order: { is: PAID_ORDER } },
        data: {
          awaitingBalanceAt: item.awaitingBalanceAt ?? now,
          deferredDeadline: deadline,
          lastError: `awaiting_balance: no linked supplier has the balance for ${item.quantity} unit(s)`,
        },
      });
      return count > 0;
    });
    if (!parked) return null;
    this.logger.warn(`item ${item.id} awaits supplier balance until ${deadline.toISOString()}; no supplier was called`);
    this.metrics.fulfilmentAttempts.inc({ result: 'awaiting_balance' });
    // أول مرة فقط: إعادة الدورة لبند ينتظر لا تعيد الإشعار
    if (!item.awaitingBalanceAt) await this.awaiting?.notifyOwner(item.id);
    return { status: 'PENDING', error: 'awaiting_balance' };
  }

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

  /**
   * سؤال المورّد عن طلب بمرجعه؛ استثناء منه لا يثبت شيئًا فيبقى الطلب كما هو. الرد يمرّ على clean (cleanerFor) قبل أن
   * يصل إلى أي حفظ (provider_calls، lastError، الأكواد المحجوزة) أو تنبيه، في كل مسار يسأل به.
   */
  private async check({ adapter, creds, code }: Supplier, ref: string, clean: OutcomeCleaner, strict = false): Promise<FulfilOutcome> {
    try {
      const outcome = strict ? await adapter.checkStatus(ref, creds, true) : await adapter.checkStatus(ref, creds);
      this.metrics.providerCalls.inc({ provider: code, operation: 'status', result: outcome.status.toLowerCase() });
      return clean(outcome);
    } catch (err) {
      return clean({ status: 'PENDING', providerRef: ref, raw: { order_id: ref, lookupFailed: true, note: `status_exception: ${(err as Error).message}` } });
    }
  }

  /** سؤال المورّد بالمفتاح دون شراء؛ استثناء منه لا يثبت شيئًا فيبقى الطلب «غير مؤكد». الرد يمرّ على clean كما في check. */
  private async lookup({ adapter, creds, code }: Supplier, idempotencyKey: string, clean: OutcomeCleaner, strict = false): Promise<FulfilOutcome> {
    try {
      const outcome = strict ? await adapter.lookupByKey?.(idempotencyKey, creds, true) : await adapter.lookupByKey?.(idempotencyKey, creds);
      if (!outcome) return unconfirmed(idempotencyKey, 'lookup_unsupported');
      this.metrics.providerCalls.inc({ provider: code, operation: 'status', result: outcome.status.toLowerCase() });
      return clean(outcome);
    } catch (err) {
      return clean(unconfirmed(idempotencyKey, `lookup_exception: ${(err as Error).message}`));
    }
  }

  /**
   * طلب شراء واحد عند مورّد واحد، مع التتبع والقياس. استثناء من المحوّل لا يُعرف معه
   * هل وصل الطلب، فيُعامل «غير مؤكد» (قيد الانتظار) لا فشلًا يُنتقل بعده إلى مورّد آخر.
   * لا يسجّل شيئًا: النية سُجّلت قبله، ويُحدَّث سطرها بالنتيجة.
   */
  private async submit(
    item: EngineItem,
    link: SupplierLink,
    { adapter, creds, code }: Supplier,
    inputs: Record<string, string>,
    idempotencyKey: string,
  ): Promise<{ outcome: FulfilOutcome; durationMs: number }> {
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
          // استثناء المحوّل يُلتقط هنا لا في withSpan: رسالته قد تحمل نص المورّد، فلا تصل إلى التتبّع
          // (recordException). النتيجة نفسها كما كانت: «غير مؤكد» بالمفتاح، وتُنظَّف بعد ذلك
          let result: FulfilOutcome;
          try {
            result = await adapter.fulfil(request, creds);
          } catch (err) {
            span.setAttribute('patron.outcome', 'ADAPTER_EXCEPTION');
            return unconfirmed(idempotencyKey, `adapter_exception: ${(err as Error).message}`);
          }
          span.setAttribute('patron.outcome', result.status);
          if (result.status === 'FAILED') {
            span.setAttribute('patron.error_code', safeToken(result.errorCode, 'supplier_error'));
            span.setAttribute('patron.retryable', result.retryable);
          }
          return result;
        },
      );
    } catch (err) {
      outcome = unconfirmed(idempotencyKey, `adapter_exception: ${(err as Error).message}`);
    }
    // ما يعيده المورّد (رسالة خطأ، رد) لا يحمل بيانات دخول الزبون إلى provider_calls أو السجل أو التنبيهات
    outcome = this.cleanerFor(item.inputs)(outcome);

    stopTimer();
    this.metrics.providerCalls.inc({ provider: code, operation: 'fulfil', result: outcome.status.toLowerCase() });
    return { outcome, durationMs: Date.now() - startedAt };
  }

  /** ما يُحفظ مع طلب الشراء: الكمية والتكلفة المتفق عليها والمفتاح وأسماء الحقول فقط (لا قيمها). */
  private requestBody(item: EngineItem, link: SupplierLink, idempotencyKey: string, compared?: LiveComparison) {
    return {
      sku: link.providerSku,
      quantity: item.quantity,
      // the agreed cost at the time of this purchase (capped by what the customer paid):
      // today's spend is counted from it
      maxUnitCost: purchaseCap(item, link.providerCost).maxUnitCost,
      idempotencyKey,
      inputKeys: item.inputs.map((i) => i.fieldKey), // values may be personal data — keys only
      // مقارنة الأسعار التي سبقت هذا الشراء (للوحة): كل مورّد وسعره الآن أو سببه، ومن اختير
      ...(compared && { liveQuotes: { ...compared, chosen: link.providerId } }),
    };
  }

  /**
   * نية الشراء: سطر provider_calls مفتوح (openOrder) يُكتب في معاملته وحده ويُثبَّت قبل الإرسال. تحت قفل
   * الطلب وبعد إعادة قراءة البند: لا نية إن سُلّم البند أو أُغلق أو حجزه غيرنا (attemptCount حارس الملكية)،
   * أو كان له طلب مفتوح آخر؛ والفهرس الفريد الجزئي يرفض الثاني حتى لو سبق كل ذلك. null = لا شراء.
   */
  private async openIntent(item: EngineItem, link: SupplierLink, idempotencyKey: string, compared?: LiveComparison): Promise<string | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await acquireLocks(tx, [{ rank: LockRank.ORDER, id: item.orderId }]);
        const current = await tx.orderItem.findUnique({
          where: { id: item.id },
          select: { status: true, attemptCount: true, order: { select: { status: true } } },
        });
        if (!current || current.status !== 'PROCESSING' || current.attemptCount !== item.attemptCount) return null;
        if (!OPEN_PAID_STATUSES.includes(current.order.status)) return null;
        if (await tx.providerCall.findFirst({ where: { orderItemId: item.id, openOrder: true }, select: { id: true } })) return null;
        // المفتاح ثابت عبر المحاولات والعمود فريد: سطر لاحق بالمفتاح نفسه يحفظه في requestBody فقط
        const taken = await tx.providerCall.findUnique({ where: { idempotencyKey }, select: { id: true } });
        const row = await tx.providerCall.create({
          data: {
            providerId: link.providerId,
            orderItemId: item.id,
            endpoint: 'fulfil',
            httpMethod: 'POST',
            idempotencyKey: taken ? null : idempotencyKey,
            requestBody: this.requestBody(item, link, idempotencyKey, compared) as unknown as Prisma.InputJsonValue,
            responseBody: Prisma.DbNull,
            // يُعدّ في صرف اليوم من لحظة النية (الاتجاه الآمن)، ويُلغى إن رفض المورّد صراحة
            success: true,
            openOrder: true,
            // سطر المحرّك الجديد: إن أُغلق لا تُعيد القاعدة القديمة فتحه
            tracked: true,
            attemptNo: item.attemptCount,
          },
          select: { id: true },
        });
        return row.id;
      });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
      this.logger.error(`Item ${item.id} already has an open supplier order; no second purchase`);
      return null;
    }
  }

  /**
   * طلب مفتوح كتبه الكود السابق: يُعلَّم صراحة (openOrder + tracked) تحت قفل الطلب، بعد التأكد أنه ما زال
   * آخر سطر مفتوح بالقاعدة القديمة والبند «قيد المعالجة». null إن حُسم أو سبقه طلب مفتوح آخر.
   */
  private async adopt(orderId: string, orderItemId: string, open: OpenSupplierOrder): Promise<OpenSupplierOrder | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await acquireLocks(tx, [{ rank: LockRank.ORDER, id: orderId }]);
        const current = await findOpenSupplierOrder(tx, orderItemId);
        if (!current) return null;
        if (!current.legacy) return current; // تبنّاه غيرنا للتو
        if (current.id !== open.id) return null;
        const item = await tx.orderItem.findUnique({ where: { id: orderItemId }, select: { status: true } });
        if (item?.status !== 'PROCESSING') return null;
        const { count } = await tx.providerCall.updateMany({
          where: { id: open.id, openOrder: false, tracked: false },
          data: { openOrder: true, tracked: true },
        });
        return count ? { ...current, legacy: false } : null;
      });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
      return null;
    }
  }

  /** محاولة حسم أخرى لهذا الطلب: تُعدّ، ويُحفظ وقتها (للتنبيه والتباطؤ). */
  private async noteCheck(callId: string): Promise<number> {
    const row = await this.prisma.providerCall.update({
      where: { id: callId },
      data: { checks: { increment: 1 }, checkedAt: new Date() },
      select: { checks: true },
    });
    return row.checks;
  }

  /** رفض صريح من المورّد: لم يُشترَ شيء، فيُغلق الطلب ويُسجَّل رفضًا (يتجدّد المفتاح ويخرج من صرف اليوم). */
  private async closeFailed(
    callId: string,
    outcome: Extract<FulfilOutcome, { status: 'FAILED' }>,
    durationMs: number | undefined,
    db: Pick<Prisma.TransactionClient, 'providerCall'> = this.prisma,
  ) {
    await db.providerCall.updateMany({
      where: { id: callId },
      data: {
        openOrder: false,
        success: false,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage.slice(0, 500),
        responseBody: (outcome.raw ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        ...(durationMs !== undefined && { durationMs }),
      },
    });
  }

  /** نتيجة قبلها المورّد: تسليم، أو «قيد المعالجة» حتى يحسمها الاستعلام الدوري. */
  private async apply(
    itemId: string,
    providerId: string,
    outcome: Exclude<FulfilOutcome, { status: 'FAILED' }>,
    callId: string,
    durationMs: number,
  ): Promise<FulfilmentResult> {
    const raw = outcome.raw && typeof outcome.raw === 'object' ? (outcome.raw as Record<string, unknown>) : null;
    if (raw?.priceAboveCap === true) await this.stopAboveCap(itemId, providerId, raw);
    await this.attention(itemId, providerId, outcome);
    if (outcome.status === 'DELIVERED') {
      await this.deliver(itemId, providerId, outcome, callId, durationMs);
      this.metrics.fulfilmentAttempts.inc({ result: 'delivered' });
      return { status: 'DELIVERED', providerId, providerRef: outcome.providerRef };
    }
    // الطلب يبقى مفتوحًا بمرجعه (حقيقي أو غير مؤكد) حتى يحسمه المسوّي عند المورّد نفسه
    const body = (outcome.raw ?? Prisma.JsonNull) as Prisma.InputJsonValue;
    const { count } = await this.prisma.providerCall.updateMany({ where: { id: callId, openOrder: true }, data: { responseBody: body, durationMs } });
    if (!count) {
      // أغلق موظف الطلب («المورّد أكّد عدم التنفيذ» أو «سلّم يدويًا وأغلق») والإرسال جارٍ، ثم قبله المورّد:
      // يُحفظ الرد ويُعاد فتح الطلب ليتابعه المسوّي (تُحجز أكواده إن وصلت)، وينبَّه المالك عاجلًا
      await this.prisma.providerCall.updateMany({ where: { id: callId }, data: { responseBody: body, durationMs } });
      try {
        await this.prisma.providerCall.updateMany({ where: { id: callId, openOrder: false }, data: { openOrder: true } });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
      }
      await this.alertAcceptedAfterClose(itemId, providerId, outcome.providerRef);
      const now = await this.prisma.orderItem.findUnique({ where: { id: itemId }, select: { status: true } });
      return { status: now?.status ?? 'PROCESSING', providerId, providerRef: outcome.providerRef };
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
        AND ("errorCode" IS NULL OR "errorCode" = ${CLOSED_STAFF_DELIVERED_CODE})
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
        // ولا لبند بدأ استرجاعه التلقائي بعد انتهاء مهلة التسليم المؤجَّل
        where: { id: orderItemId, status: { in: ['PENDING', 'FAILED'] }, deferredRefundId: null, order: { is: PAID_ORDER } },
        data: { status: 'PROCESSING', attemptCount: { increment: 1 }, claimedAt: new Date() },
      });
      return claimed.count;
    });
    if (count === 0) return null;

    return this.prisma.orderItem.findUniqueOrThrow({
      where: { id: orderItemId },
      // ظهور المنتج: ما فتحه وضع التجربة يُفحص رصيد مورّده قبل الشراء
      include: { inputs: true, order: { select: CAP_ORDER_SELECT }, product: { select: { isActive: true, metadata: true, sku: true } } },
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

  /**
   * منظّف ردود المورّد لبند: يمحو منها بيانات دخول الزبون (scrubSecrets، ولا يمسّ المعرّفات ولا الأكواد). فإن مُحيت
   * بيانات البند (أو withhold، كالمراقبة) فلا يُعرف ما يُمحى، فلا يُحفظ نص المورّد الحر أصلًا (withoutSupplierText).
   */
  private cleanerFor(inputs: Array<{ value: string; isSensitive: boolean }>, withhold = false): OutcomeCleaner {
    // قيمة حساسة تعذّر فكّها لا يُعرف ما يُمحى بها: تُعامل كالممحوّة، فيُحجب نص المورّد
    const undecryptable = inputs.some((i) => {
      if (!i.isSensitive || isPurged(i.value)) return false;
      try {
        this.crypto.decrypt(i.value);
        return false;
      } catch {
        return true;
      }
    });
    const purged = withhold || undecryptable || inputs.some((i) => i.isSensitive && isPurged(i.value));
    const secrets = this.secretsFor({ inputs });
    return (outcome) => {
      const scrubbed = scrubSecrets(outcome, secrets);
      return purged ? withoutSupplierText(scrubbed) : scrubbed;
    };
  }

  /** مدخلات الزبون للمورّد: الحساسة تُفكّ هنا فقط؛ الممحوة (بعد التسليم أو 7 أيام) لا تُرسل. */
  private decryptInputs(inputs: Array<{ fieldKey: string; value: string; isSensitive: boolean }>) {
    return Object.fromEntries(
      inputs.filter((i) => !(i.isSensitive && isPurged(i.value)))
        .map((i) => [i.fieldKey, i.isSensitive ? this.crypto.decrypt(i.value) : i.value]),
    );
  }

  /**
   * تسليم ما أعطاه المورّد. تحت قفل الطلب: يُغلق الطلب المفتوح (سطر النية) بالرد، ثم إن كان البند ما زال
   * «قيد المعالجة» والطلب مفتوحًا تُشفَّر الأكواد في نتائج الطلب. التسليم نفسه إن رُئي مرتين (مسحان
   * متزامنان) لا يُعدّ تكرارًا. وإلا فقد حُسم البند بطريق آخر (يدوي، مخزون، استرجاع، إلغاء، مورّد آخر):
   * تُحفظ الأكواد مشفّرة في supplier_held_results ولا تصل إلى الزبون، ويُنبَّه المالك عاجلًا.
   */
  private async deliver(
    itemId: string,
    providerId: string,
    outcome: Extract<FulfilOutcome, { status: 'DELIVERED' }>,
    callId?: string,
    durationMs?: number,
    lateReason?: string,
  ) {
    const held = await this.prisma.$transaction(async (tx) => {
      // قفل الطلب وإعادة قراءة حالته: طلب استُرجع أو أُلغي أثناء انتظار المورّد لا يُسلَّم له
      // الكود، وإلا نال الزبون الكود والمال معًا.
      const { orderId } = await tx.orderItem.findUniqueOrThrow({ where: { id: itemId }, select: { orderId: true } });
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: orderId }]);
      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
      if (callId) {
        // سطر النية يحمل ردّ المورّد (بلا أكواد: المحوّلات تنزعها) ويُغلق؛ حتى لو أغلقه موظف قبلُ فهو دليل
        await tx.providerCall.updateMany({
          where: { id: callId },
          data: {
            openOrder: false,
            success: true,
            responseBody: (outcome.raw ?? Prisma.JsonNull) as Prisma.InputJsonValue,
            ...(durationMs !== undefined && { durationMs }),
          },
        });
      }
      const current = await tx.orderItem.findUniqueOrThrow({
        where: { id: itemId },
        select: { status: true, results: { select: { providerRef: true } } },
      });
      const refs = (current.results ?? []).map((r) => r.providerRef);
      // التسليم نفسه رُئي مرة ثانية: ليس شراءً ثانيًا
      if (refs.includes(outcome.providerRef)) return null;
      // كيف حُسم البند قبل وصول هذا التسليم
      const settledBy = () => (current.status === 'DELIVERED'
        ? (refs.includes('manual') ? 'after_manual' : refs.some((r) => r?.startsWith('stock:')) ? 'after_stock' : 'second_delivery')
        : lateReason ?? `after_${String(current.status).toLowerCase()}`);

      if (!OPEN_PAID_STATUSES.includes(order.status)) {
        await tx.orderItem.updateMany({
          where: { id: itemId, status: 'PROCESSING' },
          data: { status: 'FAILED', claimedAt: null, lastError: `order_${order.status.toLowerCase()}: supplier delivered ${outcome.providerRef} after the order closed` },
        });
        this.logger.error(`Order ${orderId} is ${order.status}; results of ${outcome.providerRef} for item ${itemId} held, not attached`);
        return this.hold(tx, itemId, providerId, outcome, order.status === 'COMPLETED' ? settledBy() : `after_${order.status.toLowerCase()}`);
      }
      // شرطي: إن سلّم موظف البند يدويًا أثناء انتظار المورّد، لا يحصل الزبون على مجموعة أكواد ثانية
      const { count } = await tx.orderItem.updateMany({
        where: { id: itemId, status: 'PROCESSING' },
        data: {
          status: 'DELIVERED',
          fulfilledByProviderId: providerId,
          deliveredAt: new Date(),
          lastError: null,
          claimedAt: null,
        },
      });
      if (count === 0) {
        this.logger.error(`Item ${itemId} was no longer PROCESSING when ${outcome.providerRef} delivered; results held, not attached`);
        return this.hold(tx, itemId, providerId, outcome, settledBy());
      }
      await tx.orderResult.createMany({
        data: outcome.results.map((r) => ({
          orderItemId: itemId,
          resultType: r.resultType,
          valueEnc: this.crypto.encrypt(r.value), // codes are secrets
          providerRef: outcome.providerRef,
        })),
      });
      return null;
    });
    if (held) await this.alertDuplicate(itemId, providerId, outcome.providerRef, held, outcome.raw);
    // نفّذ المورّد الطلب ببيانات دخول الزبون (سُلّم أو حُجز): لا حاجة لها بعده، تُمحى فورًا في كل مسار تسليم آلي
    // (الشراء، المسوّي، المراقبة) دون انتظار مهمة الصيانة
    await this.sensitive?.purgeItem(itemId);
    await resolveUnresolvedNotice(this.prisma, itemId);
  }

  /**
   * أكواد مورّد وصلت بعد حسم البند: مشفّرة، محجوزة للموظف، مرة واحدة لكل تسليم (الفهرس الفريد مع
   * skipDuplicates). يعيد السبب إن حُفظ شيء جديد (فيُنبَّه المالك)، وإلا null.
   */
  private async hold(
    tx: Prisma.TransactionClient,
    itemId: string,
    providerId: string,
    outcome: Extract<FulfilOutcome, { status: 'DELIVERED' }>,
    reason: string,
  ): Promise<string | null> {
    const { count } = await tx.supplierHeldResult.createMany({
      data: outcome.results.map((r, position) => ({
        orderItemId: itemId,
        providerId,
        providerRef: outcome.providerRef,
        reason,
        resultType: r.resultType,
        valueEnc: this.crypto.encrypt(r.value),
        position,
      })),
      skipDuplicates: true,
    });
    return count > 0 ? reason : null;
  }

  /** تنبيه عاجل للمالك: المورّد نفّذ طلبًا لبند حُسم بطريق آخر. أرقام فقط، لا أكواد أبدًا. */
  private async alertDuplicate(
    itemId: string,
    providerId: string,
    providerRef: string,
    reason: string,
    raw: unknown,
    /** تنبيه يُرفع مرة واحدة لهذه الحالة: لا يُعاد فتحه بعد أن يحسمه المالك. */
    opts: { once?: string } = {},
  ) {
    if (!this.staff) return;
    const dedupeKey = `supplier.duplicate_purchase:${itemId}:${providerRef}${opts.once ? `:${opts.once}` : ''}`;
    try {
      if (opts.once && (await this.noticeExists(dedupeKey))) return;
      const [item, provider] = await Promise.all([
        this.prisma.orderItem.findUnique({
          where: { id: itemId },
          select: { productNameAr: true, quantity: true, unitPrice: true, order: { select: { id: true, orderNumber: true, currency: true } } },
        }),
        this.prisma.provider.findUnique({ where: { id: providerId }, select: { name: true, code: true } }),
      ]);
      if (!item) return;
      const unitCost = Number((raw as { unitPrice?: unknown } | null)?.unitPrice);
      const name = provider?.name ?? provider?.code ?? 'المورّد';
      await this.staff.notify({
        type: 'supplier.duplicate_purchase',
        priority: 'URGENT',
        title: `اشتباه دفع مزدوج للمورّد — ${item.order.orderNumber}`,
        body: `نفّذ ${name} طلب الشراء ${providerRef} للبند «${item.productNameAr}» (×${item.quantity}) ${HELD_REASON_AR[reason] ?? `(${reason})`}. `
          + `سعر البيع ${Number(item.unitPrice)} ${item.order.currency} للقطعة`
          + (Number.isFinite(unitCost) ? `، وتكلفة المورّد ${unitCost} دولار للقطعة` : '')
          + '. حُفظ ما سلّمه مشفّرًا ولم يُعطَ للزبون. راجع المورّد (إلغاء أو استرداد الرصيد)، أو استعمل الأكواد المحجوزة من صفحة الطلب.',
        link: `/orders/${item.order.id}`,
        dedupeKey,
        entityType: 'Order',
        entityId: item.order.id,
        data: { itemId, providerId, providerRef, reason, quantity: item.quantity, unitPrice: Number(item.unitPrice), ...(Number.isFinite(unitCost) && { unitCost }) },
      });
    } catch (err) {
      this.logger.warn(`duplicate purchase alert for item ${itemId} not raised: ${(err as Error).message}`);
    }
  }

  /** تنبيه عاجل: طلب عند المورّد سُئل عنه مرارًا ولم يُحسم، فلا شراء آخر ولا تسليم يدوي حتى يحسمه الموظف. */
  private async alertUnresolved(itemId: string, providerId: string, checks: number) {
    if (!this.staff) return;
    try {
      const [item, provider] = await Promise.all([
        this.prisma.orderItem.findUnique({
          where: { id: itemId },
          select: { productNameAr: true, quantity: true, unitPrice: true, order: { select: { id: true, orderNumber: true, currency: true } } },
        }),
        this.prisma.provider.findUnique({ where: { id: providerId }, select: { name: true, code: true } }),
      ]);
      if (!item) return;
      await this.staff.notify({
        type: 'supplier.unresolved',
        priority: 'URGENT',
        title: `طلب عند المورّد لم يُحسم — ${item.order.orderNumber}`,
        body: `سُئل ${provider?.name ?? provider?.code ?? 'المورّد'} ${checks} مرة عن البند «${item.productNameAr}» (×${item.quantity}، ${Number(item.unitPrice)} ${item.order.currency} للقطعة) ولم يُعرف هل نفّذه. `
          + 'لا شراء من مورّد آخر ولا تسليم يدوي حتى يُحسم: راجع المورّد، فإن أكّد أنه لم ينفّذه فاضغط «المورّد أكّد عدم التنفيذ».',
        link: `/orders/${item.order.id}`,
        dedupeKey: unresolvedNoticeKey(itemId),
        entityType: 'Order',
        entityId: item.order.id,
        data: { itemId, providerId, checks },
      });
    } catch (err) {
      this.logger.warn(`unresolved supplier alert for item ${itemId} not raised: ${(err as Error).message}`);
    }
  }

  /** تنبيه عاجل بأرقام البند والمورّد (لا أكواد أبدًا). لا يرمي. */
  /** هل رُفع تنبيه بهذا المفتاح من قبل (محسومًا أو لا)؟ */
  private async noticeExists(dedupeKey: string): Promise<boolean> {
    return !!(await this.prisma.staffNotification.findUnique({ where: { dedupeKey }, select: { id: true } }));
  }

  private async urgent(
    itemId: string,
    providerId: string,
    n: {
      type: string; dedupeKey: string; title: (orderNumber: string) => string; body: (ctx: { product: string; supplier: string }) => string;
      data?: Record<string, unknown>;
      /** مرة واحدة لهذا المفتاح: تنبيه حسمه المالك لا يُعاد فتحه في كل دورة. */
      once?: boolean;
    },
  ) {
    if (!this.staff) return;
    try {
      if (n.once && (await this.noticeExists(n.dedupeKey))) return;
      const [item, provider] = await Promise.all([
        this.prisma.orderItem.findUnique({
          where: { id: itemId },
          select: { productNameAr: true, quantity: true, order: { select: { id: true, orderNumber: true } } },
        }),
        this.prisma.provider.findUnique({ where: { id: providerId }, select: { name: true, code: true } }),
      ]);
      if (!item) return;
      await this.staff.notify({
        type: n.type,
        priority: 'URGENT',
        title: n.title(item.order.orderNumber),
        body: n.body({ product: `«${item.productNameAr}» (×${item.quantity})`, supplier: provider?.name ?? provider?.code ?? 'المورّد' }),
        link: `/orders/${item.order.id}`,
        dedupeKey: n.dedupeKey,
        entityType: 'Order',
        entityId: item.order.id,
        data: { itemId, providerId, ...n.data },
      });
    } catch (err) {
      this.logger.warn(`${n.type} alert for item ${itemId} not raised: ${(err as Error).message}`);
    }
  }

  /** طلب مفتوح لا يجوز إعادة إرساله (طلب مسترجع أو ملغى، بند حُسم، طلب قديم) والمورّد لا يُسأل بالمفتاح. */
  private alertNoResend(itemId: string, providerId: string, why: string, callId: string) {
    const reason: Record<string, string> = {
      too_old: 'مضى على إرساله أكثر من 3 أيام فلا يُعاد إرساله',
      supplier_inactive: 'المورّد أو ربطه بالمنتج معطّل فلا يُعاد إرساله إليه',
      link_removed: 'حُذف ربط المنتج بهذا المورّد فلا يُعاد إرساله إليه',
      sku_changed: 'تغيّر عرض المنتج عند المورّد بعد الإرسال، فلا يُعاد الإرسال بعرض آخر ولا بالقديم دون موظف',
      inputs_purged: 'مُحيت بيانات دخول الزبون (كلمة السر) فلا يُعاد الإرسال ببيانات ناقصة',
      below_sale_price: 'صارت تكلفة المورّد فوق حدّ الشراء لهذا الطلب (ما دفعه الزبون أو هامش الجملة) فلا يُعاد إرساله',
      order_refunded: 'استُرجع مبلغ الطلب',
      order_cancelled: 'أُلغي الطلب',
    };
    return this.urgent(itemId, providerId, {
      type: 'supplier.no_resend',
      // مرة واحدة لكل طلب مفتوح ولكل سبب
      dedupeKey: `supplier.no_resend:${itemId}:${callId}:${why}`,
      once: true,
      title: (o) => `طلب عند المورّد بلا حسم ولا إعادة إرسال — ${o}`,
      body: ({ product, supplier }) => `انقطع الاتصال أثناء شراء ${product} من ${supplier}، و${reason[why] ?? `لا تُعاد المحاولة (${why})`}. `
        + 'لا يُشترى مرة ثانية تلقائيًا: راجع المورّد، فإن لم ينفّذه فاضغط «المورّد أكّد عدم التنفيذ»، وإن نفّذه فاطلب منه الإلغاء أو الاسترداد.',
      data: { why },
    });
  }

  /** قبل المورّد طلبًا كان موظف قد أغلقه أثناء إرساله: اشتباه دفع مزدوج. */
  private alertAcceptedAfterClose(itemId: string, providerId: string, providerRef: string) {
    return this.urgent(itemId, providerId, {
      type: 'supplier.duplicate_purchase',
      dedupeKey: `supplier.duplicate_purchase:${itemId}:${providerRef}`,
      title: (o) => `اشتباه دفع مزدوج للمورّد — ${o}`,
      body: ({ product, supplier }) => `قبل ${supplier} طلب شراء ${product} (${providerRef}) بعد أن أُغلق طلبه في اللوحة. `
        + 'أُعيد فتح الطلب ليتابعه المتجر، وما يسلّمه المورّد يُحجز مشفّرًا ولا يصل للزبون. راجع المورّد (إلغاء أو استرداد).',
      data: { providerRef, reason: 'after_staff_close' },
    });
  }

  private async fail(itemId: string, code: string, message: string, balanceBlocks: Array<{ providerId: string; message: string }> = []): Promise<FulfilmentResult> {
    this.metrics.fulfilmentAttempts.inc({ result: 'failed' });
    // شرطي: لا يقلب فشلُ المورّد بندًا سلّمه موظف يدويًا إلى «فشل»
    const updated = await this.prisma.orderItem.updateMany({
      where: { id: itemId, status: { in: ['PENDING', 'PROCESSING'] } },
      data: { status: 'FAILED', claimedAt: null, lastError: `${code}: ${message}`.slice(0, 500) },
    });
    // لا تنبيه عن مورّد بديل إذا نجحت عملية الشراء لاحقًا؛ ولا عن بند حسمه موظف بالتزامن.
    if (updated?.count) for (const block of balanceBlocks) {
      const info = parseBalanceFailure(block.message);
      await this.urgent(itemId, block.providerId, {
        type: 'supplier.balance_order_failed',
        dedupeKey: `supplier.balance_order_failed:${itemId}:${block.providerId}`,
        title: (o) => `فشل طلب مدفوع بسبب رصيد ${info?.code ?? 'المورّد'} — ${o}`,
        body: ({ product, supplier }) => `تعذّر شراء ${product} من ${supplier} بسبب قيد الرصيد. ` +
          (info?.shortUsd != null ? `المبلغ الناقص وقت الفحص: ${info.shortUsd.toFixed(2)} دولار. ` : 'تحقّق من رصيد المورّد وحدود الصرف. ') +
          'راجع الطلب قبل إعادة المحاولة أو الاسترجاع؛ لا يُطلب من الزبون الدفع مجددًا.',
        data: { code: info?.code ?? null, requiredUsd: info?.requiredUsd ?? null, shortUsd: info?.shortUsd ?? null },
      });
    }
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
      return await this.createCall(this.prisma, orderItemId, providerId, idempotencyKey, requestBody, outcome, durationMs, attemptNo, endpoint);
    } catch (err) {
      // المفتاح ثابت عبر المحاولات وعمود provider_calls.idempotencyKey فريد: المحاولة
      // التالية بالمفتاح نفسه تُسجَّل بلا قيمة في العمود (المفتاح باقٍ في requestBody)
      if ((err as { code?: string }).code !== 'P2002' || idempotencyKey === null) throw err;
      return this.createCall(this.prisma, orderItemId, providerId, null, requestBody, outcome, durationMs, attemptNo, endpoint);
    }
  }

  private createCall(
    db: Pick<Prisma.TransactionClient, 'providerCall'>,
    orderItemId: string,
    providerId: string,
    idempotencyKey: string | null,
    requestBody: Record<string, unknown>,
    outcome: FulfilOutcome,
    durationMs: number,
    attemptNo: number,
    endpoint: 'fulfil' | 'status',
  ) {
    return db.providerCall.create({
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
 * مرجعا الطلب نفسه؟ Reloadly يضيف pin: إلى مرجع عملية رمز PIN نجحت بلا رمز (guardPin)، وهي العملية نفسها،
 * فيُقارَن المرجعان بلا هذه البادئة.
 */
function sameOrderRef(a: string, b: string): boolean {
  const bare = (ref: string) => (ref.startsWith(PIN_REF_PREFIX) ? ref.slice(PIN_REF_PREFIX.length) : ref);
  return bare(a) === bare(b);
}

/** ما يمرّ عليه كل رد من المورّد قبل أي حفظ أو تنبيه (ProviderEngine.cleanerFor). */
type OutcomeCleaner = (outcome: FulfilOutcome) => FulfilOutcome;

/** نتيجة طلب أُرسل ولم يُعرف مصيره: يحلّها ProviderEngine.pollItem بالسؤال بالمفتاح نفسه عند المورّد نفسه. */
function unconfirmed(idempotencyKey: string, note: string): FulfilOutcome {
  const ref = `${UNCONFIRMED_REF_PREFIX}${idempotencyKey}`;
  return { status: 'PENDING', providerRef: ref, raw: { order_id: ref, note } };
}
