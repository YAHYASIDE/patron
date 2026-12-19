import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PaymentGateway as GatewayEnum, PaymentStatus, Prisma, WalletTxnType } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { GatewayRegistry } from './gateways/gateway.registry';
import { assertTransition } from '../orders/order-state.machine';
import { MetricsService } from '../../common/metrics/metrics.service';
import { LockRank, acquireLocks } from '../../common/locking/lock-order';
import { AuditService } from '../../common/audit/audit.service';
import {
  ManualAccount, ManualTransferGateway, MANUAL_ACCOUNTS_KEY, MANUAL_NOTE_KEY, isUsable,
} from './gateways/manual.gateway';
import { UploadsService, IncomingFile, MAX_PROOFS_PER_PAYMENT, PROOF_LIMIT_MESSAGE } from '../uploads/uploads.service';
import { ManualAccountsDto, SubmitTransferDto } from './dto/payment.dto';
import { writeInAppNotification } from '../notifications/in-app';
import { WalletService } from '../wallet/wallet.service';
import { currencyNotOffered, servedMarkets } from '../markets/served-markets';
import { reportServerError } from '../../common/filters/server-error-sink';
import { StaffEventsService } from '../staff-notifications/staff-events.service';
import { TRANSFER_UNDER_REVIEW_SQL, transferUnderReview } from './transfer-review';

/** الطلب دُفع أو أُلغي: لا تحويل ولا إيصال له بعد الآن (رمز تعرضه واجهة المتجر برسالة مفهومة). */
const orderNotAwaitingPayment = () =>
  new BadRequestException({ message: 'This order is not awaiting payment', error: 'ORDER_NOT_AWAITING_PAYMENT' });
/** راجع الموظف التحويل (وافق أو رفض): لا يُعدَّل بلاغه بعد الآن. */
const paymentAlreadyReviewed = () =>
  new BadRequestException({ message: 'This payment has already been reviewed', error: 'PAYMENT_ALREADY_REVIEWED' });

/** سجل الدفعة الخام، أو دالة تبنيه من السجل الحالي تحت قفل الدفعة. */
type RawBuilder = (current: Prisma.JsonValue | null) => unknown;
type RawOrBuilder = unknown;

/** What the customer reported for a manual transfer, kept on the payment. */
interface TransferReport {
  accountId: string;
  method: string;
  reference?: string;
  payerName?: string;
  /** The number or account the money came from. */
  payerPhone: string;
  hasProof: boolean;
  submittedAt: string;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private prisma: PrismaService,
    private gateways: GatewayRegistry,
    private outbox: OutboxService,
    private metrics: MetricsService,
    private audit: AuditService,
    private manual: ManualTransferGateway,
    private uploads: UploadsService,
    private wallet: WalletService,
    @Optional() private staffEvents?: StaffEventsService,
  ) {}

  /**
   * Start payment for an order. The amount is taken from the order, never from
   * the client — a client-supplied amount is how you get $0.01 orders.
   */
  async initiate(orderId: string, userId: string, gatewayCode: GatewayEnum, returnUrl?: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Order not found');
    if (order.userId !== userId) throw new BadRequestException('This order belongs to another account');
    if (order.status !== 'PENDING_PAYMENT') throw new BadRequestException('This order is not awaiting payment');
    // طلب سُعّر بعملة دولة جُمّدت لا يُدفع؛ يعيد الزبون الطلب بعملة دولة مفعّلة.
    const served = await servedMarkets(this.prisma);
    if (served && !served.currencies.has(order.currency)) throw currencyNotOffered(order.currency, served);

    // طلب بسعر الجملة (مندوب) يُدفع من المحفظة فقط: لا تحويل يدوي ولا بطاقة
    if (order.priceTier === 'WHOLESALE' && gatewayCode !== 'WALLET') {
      throw new BadRequestException({
        message: 'طلبات سعر الجملة تُدفع من المحفظة فقط؛ اشحن محفظتك ثم ادفع منها',
        error: 'WHOLESALE_WALLET_ONLY',
      });
    }
    // تسليم مؤجَّل (لا مورّد رصيده يكفي عند التسعير): يُدفع من المحفظة أو بالتحويل فقط، فالاسترجاع التلقائي بعد المهلة
    // يعود إلى المحفظة ولا يمرّ ببوابة بطاقة أبدًا
    if (gatewayCode !== 'WALLET' && gatewayCode !== 'MANUAL'
      && (await this.prisma.orderItem.count({ where: { orderId, deferred: true } })) > 0) {
      throw new BadRequestException({
        message: 'في طلبك منتج يُجهَّز بعد الدفع؛ ادفعه من المحفظة أو بالتحويل اليدوي',
        error: 'DEFERRED_WALLET_OR_TRANSFER',
      });
    }
    if (gatewayCode === 'WALLET') return this.payFromWallet(orderId, userId);

    // Reuse an in-flight attempt rather than creating a second charge.
    const inFlight = await this.prisma.payment.findFirst({
      where: { orderId, status: { in: ['INITIATED', 'AUTHORIZED'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (inFlight && inFlight.gateway === gatewayCode) {
      const inFlightGateway = this.gateways.get(gatewayCode);
      const verified = await inFlightGateway.verify(inFlight.gatewayRef ?? '');
      if (verified.status === 'PENDING') {
        // a card page still open is reused; an expired one falls through to a new attempt
        const redirectUrl = inFlight.gatewayRef ? await inFlightGateway.resumeUrl?.(inFlight.gatewayRef) : undefined;
        if (!inFlightGateway.resumeUrl || redirectUrl) {
          return { paymentId: inFlight.id, status: inFlight.status, gatewayRef: inFlight.gatewayRef, redirectUrl };
        }
      }
    }

    const gateway = this.gateways.get(gatewayCode);

    const payment = await this.prisma.payment.create({
      data: {
        orderId,
        userId,
        gateway: gatewayCode,
        amount: order.total,
        currency: order.currency,
        baseCurrency: order.baseCurrency,
        fxRate: order.fxRate,          // frozen with the order, not re-read
        amountBase: order.totalBase,
        fxRateId: order.fxRateId,
        status: PaymentStatus.INITIATED,
      },
    });

    const result = await gateway.initiate({
      paymentId: payment.id,
      orderId,
      userId,
      amount: order.total,
      currency: order.currency,
      description: `Order ${order.orderNumber}`,
      returnUrl,
      metadata: { orderNumber: order.orderNumber },
    });

    if (result.status === 'FAILED') {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.FAILED,
          failureCode: result.failureCode,
          failureReason: result.failureReason,
          version: { increment: 1 },
        },
      });
      throw new BadRequestException(result.failureReason);
    }

    if (result.status === 'CAPTURED') {
      await this.markCaptured(payment.id, result.gatewayRef, result.raw);
      return { paymentId: payment.id, status: 'CAPTURED' as const, gatewayRef: result.gatewayRef };
    }

    // A manual transfer stays INITIATED until the customer submits a reference;
    // only then is there something for staff to review.
    await this.prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: gateway.awaitsCustomerProof ? PaymentStatus.INITIATED : PaymentStatus.AUTHORIZED,
        gatewayRef: result.gatewayRef,
        version: { increment: 1 },
      },
    });

    return {
      paymentId: payment.id,
      status: 'REQUIRES_ACTION' as const,
      gatewayRef: result.gatewayRef,
      redirectUrl: result.redirectUrl,
      clientSecret: result.clientSecret,
    };
  }

  /**
   * Pay an order from the wallet: the order check, the debit and the capture
   * are one transaction under the order's row lock. Two taps, two tabs or a
   * retry after a dropped connection each carry a new Idempotency-Key, so the
   * key cannot stop them; the lock does — the second request waits, then finds
   * the order already paid and charges nothing. Locks follow ADR 010: wallet
   * first, then order, then payment.
   */
  private payFromWallet(orderId: string, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const head = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { currency: true } });
      await this.wallet.lockWallet(userId, head.currency, tx);
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: orderId }]);

      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
      if (order.status !== 'PENDING_PAYMENT') throw new BadRequestException('This order is not awaiting payment');
      // تحويل يدوي قيد المراجعة (أُبلغ عنه أو أُرفق إيصاله): الدفع من المحفظة الآن يعني أن يُدفع
      // الطلب مرتين إن صحّ التحويل
      if (await transferUnderReview(tx, orderId)) {
        throw new BadRequestException({
          message: 'تحويلك لهذا الطلب قيد المراجعة؛ انتظر نتيجتها قبل الدفع من المحفظة',
          error: 'PAYMENT_UNDER_REVIEW',
        });
      }

      const payment = await tx.payment.create({
        data: {
          orderId,
          userId,
          gateway: 'WALLET',
          amount: order.total,
          currency: order.currency,
          baseCurrency: order.baseCurrency,
          fxRate: order.fxRate,
          amountBase: order.totalBase,
          fxRateId: order.fxRateId,
          status: PaymentStatus.INITIATED,
        },
      });
      // an insufficient balance throws here and rolls the payment row back with it
      await this.wallet.debit(
        {
          userId,
          currency: order.currency,
          amount: order.total,
          type: WalletTxnType.ORDER_PAYMENT,
          referenceType: 'order',
          referenceId: orderId,
          description: `Order ${order.orderNumber}`,
        },
        tx,
      );
      const gatewayRef = `wallet_${payment.id}`;
      await this.capture(tx, payment.id, gatewayRef);
      return { paymentId: payment.id, status: 'CAPTURED' as const, gatewayRef };
    });
  }

  /**
   * Confirm with the gateway directly. The client telling us it paid is not
   * evidence; only the gateway's own answer moves an order to PAID.
   */
  async confirm(paymentId: string, userId?: string) {
    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    // الزبون يؤكد دفعاته هو فقط
    if (userId && payment.userId !== userId) throw new NotFoundException('Payment not found');
    if (payment.status === PaymentStatus.CAPTURED) return { status: 'CAPTURED' as const };
    if (!payment.gatewayRef) throw new BadRequestException('This payment was never submitted to a gateway');

    const verified = await this.gateways.get(payment.gateway).verify(payment.gatewayRef);

    if (verified.status === 'CAPTURED') {
      await this.markCaptured(payment.id, payment.gatewayRef, verified.raw);
      return { status: 'CAPTURED' as const };
    }
    if (verified.status === 'FAILED') {
      await this.prisma.payment.update({
        where: { id: paymentId },
        data: { status: PaymentStatus.FAILED, rawResponse: verified.raw as Prisma.InputJsonValue, version: { increment: 1 } },
      });
      return { status: 'FAILED' as const };
    }
    return { status: 'PENDING' as const };
  }

  /**
   * Transition a payment to CAPTURED and its order to PAID, atomically, exactly
   * once. The conditional updateMany makes a replayed webhook a no-op instead of
   * a double fulfilment.
   */
  markCaptured(paymentId: string, gatewayRef: string, raw?: RawOrBuilder) {
    return this.prisma.$transaction((tx) => this.capture(tx, paymentId, gatewayRef, raw));
  }

  private async capture(tx: Prisma.TransactionClient, paymentId: string, gatewayRef: string, rawOrBuild?: RawOrBuilder) {
    // ADR 010 — payment (rank 3) is claimed first here only because the order
    // id is not known until the payment row is read. The lock is then taken
    // in canonical order before either row is *modified*.
    const target = await tx.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: { orderId: true },
    });
    await acquireLocks(tx, [
      { rank: LockRank.ORDER, id: target.orderId },
      { rank: LockRank.PAYMENT, id: paymentId },
    ]);
    // سجلٌّ يُبنى من الدفعة كما هي تحت القفل (مراجعة الموظف تُدمج في بلاغ الزبون ولا تمحوه)
    let raw: unknown = rawOrBuild;
    if (typeof rawOrBuild === 'function') {
      const current = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { rawResponse: true } });
      raw = (rawOrBuild as RawBuilder)(current.rawResponse);
    }

    // حالة الطلب تُقرأ تحت قفله قبل لمس الدفعة: دفعة ثانية لطلب دُفع (أو أُلغي) لا تمرّ
    // بحالة CAPTURED أبدًا، وإلا اصطدمت بالفهرس payments_one_settled_per_order وبقي
    // التحويل اليدوي AUTHORIZED إلى الأبد. تُنحّى فاشلةً بسبب duplicate_payment فتظهر
    // في قائمة الدفعات المكررة ليُعاد المال إلى الزبون.
    const order = await tx.order.findUniqueOrThrow({
      where: { id: target.orderId },
      select: { status: true, orderNumber: true },
    });
    if (order.status !== 'PENDING_PAYMENT') {
      const setAside = await tx.payment.updateMany({
        where: { id: paymentId, status: { in: [PaymentStatus.INITIATED, PaymentStatus.AUTHORIZED] } },
        data: {
          status: PaymentStatus.FAILED,
          gatewayRef,
          rawResponse: (raw ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          failureCode: 'duplicate_payment',
          failureReason: order.status === 'CANCELLED' ? 'The order was cancelled before this payment' : 'The order was already paid',
          version: { increment: 1 },
        },
      });
      // A replayed webhook lands here and is a no-op, by design.
      if (setAside.count === 0) return { alreadyCaptured: true };
      reportServerError({
        message: `Duplicate payment ${paymentId} for order ${order.orderNumber}: refund it to the customer`,
        method: 'CAPTURE',
        path: `/orders/${target.orderId}`,
        status: 409,
        correlationId: `payment:${paymentId}`,
      });
      return { alreadyCaptured: true, duplicate: true };
    }

    const claimed = await tx.payment.updateMany({
      where: { id: paymentId, status: { in: [PaymentStatus.INITIATED, PaymentStatus.AUTHORIZED] } },
      data: {
        status: PaymentStatus.CAPTURED,
        gatewayRef,
        capturedAt: new Date(),
        rawResponse: (raw ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        version: { increment: 1 },
      },
    });
    // A replayed webhook lands here and is a no-op, by design.
    if (claimed.count === 0) return { alreadyCaptured: true };

    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: { order: true },
    });

    assertTransition(payment.order.status, 'PAID');
    await tx.order.update({
      where: { id: payment.orderId },
      data: { status: 'PAID', paidAt: new Date(), version: { increment: 1 } },
    });

    // Fulfilment is triggered from the outbox, not inline: if this
    // transaction rolls back, no job was published; if it commits, the job
    // is guaranteed to exist.
    await this.outbox.emit(tx, {
      aggregate: 'Order',
      aggregateId: payment.orderId,
      eventType: 'order.paid',
      payload: { orderId: payment.orderId, paymentId, userId: payment.userId },
    });

    this.metrics.paymentsTotal.inc({ gateway: payment.gateway, status: 'captured' });
    this.metrics.orderValue.inc({ currency: payment.currency }, Number(payment.amountBase));

    return { alreadyCaptured: false };
  }

  /**
   * Inbound gateway webhook. Stored before processing so a replay is detected
   * by the unique (source, eventId) index rather than applied twice.
   */
  async handleWebhook(source: string, rawBody: string, headers: Record<string, string>, payload: unknown) {
    const gateway = this.gateways.get(source.toUpperCase());

    // الرفض افتراضيًا: بوابة تقرأ الإشعارات بلا دالة توقيع لا يُقبل منها شيء
    if (gateway.parseWebhook && !gateway.verifyWebhookSignature) {
      throw new BadRequestException('This gateway cannot verify its webhooks');
    }
    if (gateway.verifyWebhookSignature && !gateway.verifyWebhookSignature(rawBody, headers)) {
      throw new BadRequestException('Invalid webhook signature');
    }
    const parsed = gateway.parseWebhook?.(payload);
    if (!parsed) return { ignored: true };

    try {
      await this.prisma.inboundWebhook.create({
        data: {
          source, eventId: parsed.eventId, eventType: parsed.status,
          payload: payload as Prisma.InputJsonValue,
          headers: headers as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        this.metrics.webhooksTotal.inc({ source, result: 'duplicate' });
        return { duplicate: true };
      }
      throw err;
    }

    const payment = await this.prisma.payment.findUnique({ where: { gatewayRef: parsed.gatewayRef } });
    if (!payment) {
      this.logger.warn(`Webhook for unknown gatewayRef ${parsed.gatewayRef}`);
      return { unmatched: true };
    }

    if (parsed.status === 'CAPTURED') {
      await this.markCaptured(payment.id, parsed.gatewayRef, payload);
    } else {
      await this.prisma.payment.updateMany({
        where: { id: payment.id, status: { notIn: [PaymentStatus.CAPTURED, PaymentStatus.REFUNDED] } },
        data: { status: PaymentStatus.FAILED, rawResponse: payload as Prisma.InputJsonValue },
      });
    }

    await this.prisma.inboundWebhook.update({
      where: { source_eventId: { source, eventId: parsed.eventId } },
      data: { status: 'PROCESSED', processedAt: new Date() },
    });

    this.metrics.webhooksTotal.inc({ source, result: 'processed' });
    return { processed: true };
  }

  /** Methods the checkout may offer now (Stripe needs keys, manual transfer needs accounts). */
  availableMethods() {
    return this.gateways.listEnabledCodes();
  }

  // ───────────────────────── manual transfer ─────────────────────────

  /**
   * Where to send a manual transfer. Customers only see methods that are
   * switched on and have a receiving number; the dashboard sees them all.
   */
  async manualInstructions(all = false): Promise<{ accounts: ManualAccount[]; note: string | null }> {
    const note = await this.prisma.systemSetting.findUnique({ where: { key: MANUAL_NOTE_KEY } });
    const accounts = await this.manual.accounts();
    // للزبائن: حسابات الدول المفعّلة فقط (أو التي تخدم كل الدول)
    const served = all ? null : await servedMarkets(this.prisma);
    const inServedCountry = (a: ManualAccount) => !served || !a.countries.length || a.countries.some((c) => served.codes.has(c));
    return {
      accounts: all ? accounts : accounts.filter((a) => isUsable(a) && inServedCountry(a)),
      note: typeof note?.value === 'string' ? note.value : null,
    };
  }

  /** Owner sets the transfer accounts customers see at checkout. */
  async setManualInstructions(dto: ManualAccountsDto, actorId: string) {
    const accounts: ManualAccount[] = dto.accounts.map((a) => ({
      id: a.id || randomUUID(),
      method: a.method.trim(),
      countries: [...new Set((a.countries ?? (a.country ? [a.country] : [])).map((c) => c.toUpperCase()))],
      accountName: a.accountName?.trim() ?? '',
      accountNumber: a.accountNumber?.trim() ?? '',
      kind: a.kind ?? 'mobile',
      ...(a.logo && { logo: a.logo }),
      enabled: a.enabled ?? true,
      ...(a.instructions?.trim() && { instructions: a.instructions.trim() }),
    }));
    const missing = accounts.find((a) => a.enabled && a.accountNumber.length < 2);
    if (missing) {
      throw new BadRequestException({
        message: `${missing.method}: add the number customers pay to, or switch it off`,
        error: 'ACCOUNT_NUMBER_REQUIRED',
      });
    }
    const value = JSON.parse(JSON.stringify(accounts)) as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key: MANUAL_ACCOUNTS_KEY },
        update: { value },
        create: { key: MANUAL_ACCOUNTS_KEY, value, group: 'payments', isPublic: true, description: 'Manual transfer accounts shown at checkout' },
      });
      await tx.systemSetting.upsert({
        where: { key: MANUAL_NOTE_KEY },
        update: { value: dto.note?.trim() ?? '' },
        create: { key: MANUAL_NOTE_KEY, value: dto.note?.trim() ?? '', group: 'payments', isPublic: true, description: 'Note shown with the manual transfer accounts' },
      });
      await this.audit.record(tx, { actorId, action: 'payments.manual_accounts.update', entityType: 'SystemSetting', entityId: MANUAL_ACCOUNTS_KEY, after: accounts });
    });
    return this.manualInstructions();
  }

  /**
   * The customer reports the transfer they made. Allowed again until staff
   * review it (to correct a typo); the amount is the order's, never the client's.
   */
  async submitTransfer(paymentId: string, userId: string, dto: SubmitTransferDto) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId }, include: { order: true } });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.userId !== userId) throw new ForbiddenException('This payment belongs to another account');
    if (payment.gateway !== 'MANUAL') throw new BadRequestException('Only a manual transfer takes a transaction reference');
    if (!['INITIATED', 'AUTHORIZED'].includes(payment.status)) throw paymentAlreadyReviewed();
    if (payment.order.status !== 'PENDING_PAYMENT') throw orderNotAwaitingPayment();

    const account = (await this.manual.accounts()).find((a) => a.id === dto.accountId && isUsable(a));
    if (!account) throw new BadRequestException('Unknown transfer account');
    // the owner checks the receipt against their app before approving
    if (!(await this.uploads.hasProof(paymentId))) {
      throw new BadRequestException({ message: 'Attach a screenshot of the transfer', error: 'PROOF_REQUIRED' });
    }

    const transfer: TransferReport = {
      accountId: account.id,
      method: account.method,
      reference: dto.reference?.trim() || undefined,
      payerName: dto.payerName?.trim() || undefined,
      payerPhone: dto.payerPhone.trim(),
      hasProof: true,
      submittedAt: new Date().toISOString(),
    };
    await this.prisma.$transaction(async (tx) => {
      // تحت قفل الطلب ثم الدفعة (ADR 010، كما في الالتقاط): موافقة أو رفض أو دفع من المحفظة
      // متزامن إمّا يسبق فيُرفض البلاغ، وإمّا ينتظر فيرى البلاغ. لا يُعاد تحويلٌ مُلتقَط إلى AUTHORIZED
      await acquireLocks(tx, [
        { rank: LockRank.ORDER, id: payment.orderId },
        { rank: LockRank.PAYMENT, id: paymentId },
      ]);
      const order = await tx.order.findUnique({ where: { id: payment.orderId }, select: { status: true } });
      if (order?.status !== 'PENDING_PAYMENT') throw orderNotAwaitingPayment();
      const current = await tx.payment.findUnique({ where: { id: paymentId }, select: { rawResponse: true } });
      // دمج لا استبدال: يبقى ما سُجّل على الدفعة من قبل
      const raw = { ...((current?.rawResponse as Record<string, unknown> | null) ?? {}), transfer };
      const { count } = await tx.payment.updateMany({
        where: { id: paymentId, status: { in: [PaymentStatus.INITIATED, PaymentStatus.AUTHORIZED] } },
        data: {
          status: PaymentStatus.AUTHORIZED,
          rawResponse: JSON.parse(JSON.stringify(raw)) as Prisma.InputJsonValue,
          version: { increment: 1 },
        },
      });
      if (count === 0) throw paymentAlreadyReviewed();
    });
    // the owner's inbox: a transfer to check (closed by the approval's order.paid, or by a rejection)
    await this.staffEvents?.transferReported({
      paymentId, orderId: payment.orderId, orderNumber: payment.order.orderNumber,
      amount: payment.amount.toString(), currency: payment.currency, method: account.method,
    });
    return { paymentId, status: 'AUTHORIZED' as const };
  }

  /** The customer attaches a screenshot of their transfer before reporting it. */
  async attachProof(paymentId: string, userId: string, file: IncomingFile | undefined) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      select: { userId: true, gateway: true, status: true, orderId: true, order: { select: { status: true } } },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.userId !== userId) throw new ForbiddenException('This payment belongs to another account');
    if (payment.gateway !== 'MANUAL') throw new BadRequestException('Only a manual transfer takes a receipt');
    if (!['INITIATED', 'AUTHORIZED'].includes(payment.status)) throw paymentAlreadyReviewed();
    // طلب دُفع من المحفظة أو أُلغي: إيصال يُرفق الآن يصنع تحويلًا «قيد المراجعة» لا يراه أحد
    if (payment.order?.status !== 'PENDING_PAYMENT') throw orderNotAwaitingPayment();
    return this.uploads.saveProof(paymentId, file, userId, async (tx) => {
      // يُعاد الفحص تحت قفل الطلب داخل معاملة الحفظ نفسها: دفعٌ من المحفظة أو إلغاءٌ أو مراجعةٌ
      // متزامنة إمّا تسبق (فيُرفض الإيصال) وإمّا تنتظر فترى الإيصال
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: payment.orderId }]);
      const order = await tx.order.findUnique({ where: { id: payment.orderId }, select: { status: true } });
      if (order?.status !== 'PENDING_PAYMENT') throw orderNotAwaitingPayment();
      const now = await tx.payment.findUnique({ where: { id: paymentId }, select: { status: true } });
      if (!now || !['INITIATED', 'AUTHORIZED'].includes(now.status)) throw paymentAlreadyReviewed();
      // العدّ تحت قفل الطلب: رفعات متزامنة تمر واحدة تلو الأخرى فلا تتجاوز السقف
      const kept = await tx.upload.count({ where: { paymentId, kind: 'payment_proof' } });
      if (kept >= MAX_PROOFS_PER_PAYMENT) {
        throw new ConflictException({ message: PROOF_LIMIT_MESSAGE, error: 'PROOF_LIMIT_REACHED' });
      }
    });
  }

  /** Staff open the receipt while checking a transfer (the newest, or an earlier one of the same payment). */
  proof(paymentId: string, proofId?: string) {
    return this.uploads.getProof(paymentId, proofId);
  }

  /**
   * Staff queue, oldest first: transfers customers reported, and those still
   * INITIATED whose receipt is uploaded (the shared transfer-review condition).
   */
  async listManualPending() {
    // «إيصال مرفوع دون مرجع» قيد المراجعة أيضًا: المال ربما خرج، فلا يغيب عن المالك
    const ids = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT p."id" FROM "payments" p WHERE ${TRANSFER_UNDER_REVIEW_SQL}`;
    const rows = await this.prisma.payment.findMany({
      where: { id: { in: ids.map((r) => r.id) } },
      orderBy: { updatedAt: 'asc' },
      select: {
        id: true, amount: true, currency: true, status: true, rawResponse: true, createdAt: true, updatedAt: true,
        order: { select: { id: true, orderNumber: true, status: true, user: { select: { email: true, fullName: true, phone: true } } } },
      },
    });
    return rows.map((p) => ({ ...p, awaitingReference: p.status === PaymentStatus.INITIATED }));
  }

  /** Staff confirmed the money arrived: the payment captures and the order becomes PAID. */
  async approveManual(paymentId: string, actorId: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.gateway !== 'MANUAL') throw new NotFoundException('Manual payment not found');
    const settled = this.reviewOutcome(payment);
    if (settled) return settled;
    // INITIATED بإيصال مرفوع (لم يُرسل الزبون المرجع) يُراجَع كذلك؛ الحسم نفسه تحت أقفال الالتقاط
    // (الطلب ثم الدفعة)، والإيصال لا يُحذف بعد رفعه أبدًا: الجديد يُضاف إلى ما سبقه
    const withoutReference = payment.status === PaymentStatus.INITIATED && (await this.uploads.hasProof(paymentId));
    if (payment.status !== PaymentStatus.AUTHORIZED && !withoutReference) {
      throw new BadRequestException('Approve a transfer only after the customer has submitted its reference');
    }

    const review = { decision: 'approved', by: actorId, at: new Date().toISOString(), ...(withoutReference && { withoutReference: true }) };
    // يُبنى تحت قفل الالتقاط من الدفعة كما هي حينها: بلاغ وصل للتو لا يُمحى
    const build: RawBuilder = (current) => ({ ...((current as Record<string, unknown> | null) ?? {}), review });
    const result = await this.markCaptured(payment.id, payment.gatewayRef ?? `manual_${payment.id}`, build);
    // الطلب دُفع بطريق آخر أثناء المراجعة: نُحّي التحويل في قائمة الدفعات المكررة ليُعاد للزبون
    const duplicate = 'duplicate' in result && result.duplicate === true;
    if (result.alreadyCaptured && !duplicate) {
      // لم تلتقطها هذه الموافقة: رفضٌ أو موافقةٌ أخرى سبقتها تحت القفل. تُقال الحالة الحقيقية ولا يُكتب تدقيق
      const now = await this.prisma.payment.findUnique({ where: { id: paymentId }, select: { status: true, failureCode: true } });
      return this.reviewOutcome(now) ?? { status: 'CAPTURED' as const };
    }
    await this.prisma.$transaction((tx) =>
      this.audit.record(tx, {
        actorId, action: 'payments.manual.approve', entityType: 'Payment', entityId: payment.id,
        ...(duplicate && { after: { duplicate: true } }),
      }),
    );
    if (duplicate) {
      await this.staffEvents?.transferReviewed(paymentId);
      return { status: 'FAILED' as const, error: 'DUPLICATE_PAYMENT' };
    }
    return { status: 'CAPTURED' as const };
  }

  /**
   * نتيجة مراجعة حُسمت من قبل: مُلتقَطة (أو استُرجعت بعدها) فتُعاد كما هي، ومنحّاة لأنها مكررة،
   * أو مرفوضة فيُرفض تأكيدها (409). null: ما زالت تنتظر القرار.
   */
  private reviewOutcome(p: { status: PaymentStatus; failureCode: string | null } | null) {
    if (!p) throw new NotFoundException('Manual payment not found');
    const captured: PaymentStatus[] = [PaymentStatus.CAPTURED, PaymentStatus.PARTIALLY_REFUNDED, PaymentStatus.REFUNDED];
    if (captured.includes(p.status)) return { status: 'CAPTURED' as const };
    if (p.status === PaymentStatus.FAILED && p.failureCode === 'duplicate_payment') {
      return { status: 'FAILED' as const, error: 'DUPLICATE_PAYMENT' };
    }
    if (p.status === PaymentStatus.FAILED) {
      throw new ConflictException({ message: 'هذا التحويل رُفض من قبل، فلا يمكن تأكيده', error: 'PAYMENT_ALREADY_REJECTED' });
    }
    return null;
  }

  /** Staff could not find the transfer: the payment fails and the customer can pay again. */
  async rejectManual(paymentId: string, reason: string, actorId: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.gateway !== 'MANUAL') throw new NotFoundException('Manual payment not found');
    const raw = { ...((payment.rawResponse as Record<string, unknown> | null) ?? {}), review: { decision: 'rejected', by: actorId, at: new Date().toISOString(), reason } };

    const { count } = await this.prisma.payment.updateMany({
      where: { id: paymentId, status: { in: [PaymentStatus.INITIATED, PaymentStatus.AUTHORIZED] } },
      data: {
        status: PaymentStatus.FAILED,
        failureCode: 'rejected_by_staff',
        failureReason: reason,
        rawResponse: JSON.parse(JSON.stringify(raw)) as Prisma.InputJsonValue,
        version: { increment: 1 },
      },
    });
    if (count === 0) throw new BadRequestException('This payment has already been reviewed');
    const order = await this.prisma.order.findUnique({ where: { id: payment.orderId }, select: { orderNumber: true } });
    const number = order?.orderNumber ?? '';
    await this.prisma.$transaction(async (tx) => {
      await this.audit.record(tx, { actorId, action: 'payments.manual.reject', entityType: 'Payment', entityId: paymentId, after: { reason } });
      // The customer learns why, and that the order page lets them pay again.
      await writeInAppNotification(tx, {
        userId: payment.userId,
        type: 'payment.rejected',
        orderId: payment.orderId,
        link: `/orders/${payment.orderId}`,
        extra: { reason, paymentId },
        ar: { title: 'لم نتمكّن من تأكيد تحويلك', body: `راجعنا تحويل الطلب ${number} ولم نؤكّده: ${reason}. يمكنك الدفع من جديد من صفحة الطلب.` },
        en: { title: 'We could not confirm your transfer', body: `We checked the transfer for order ${number} and could not confirm it: ${reason}. You can pay again from the order page.` },
        fr: { title: 'Virement non confirmé', body: `Nous avons vérifié le virement de la commande ${number} sans pouvoir le confirmer : ${reason}. Vous pouvez payer à nouveau depuis la page de la commande.` },
      });
    });
    await this.staffEvents?.transferReviewed(paymentId);
    return { status: 'FAILED' as const };
  }
}
