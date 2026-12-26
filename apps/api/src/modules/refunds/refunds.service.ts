import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { OrderItemStatus, Prisma, RefundStatus, WalletTxnType } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { WalletService } from '../wallet/wallet.service';
import { GatewayRegistry } from '../payments/gateways/gateway.registry';
import { D } from '../../common/money/money';
import { LockRank, acquireLocks } from '../../common/locking/lock-order';
import { toAuditJson } from '../../common/audit/audit.service';
import { StaffEventsService } from '../staff-notifications/staff-events.service';
import { assertTransition } from '../orders/order-state.machine';
import { DEFERRED_REFUND_REASON } from '../catalog/deferred';

/** بند عند المورّد: «قيد المعالجة»، أو له طلب شراء مفتوح لم يُحسم (provider_calls.openOrder). */
const IN_FLIGHT_SELECT = { status: true, providerCalls: { where: { openOrder: true }, select: { id: true }, take: 1 } } as const;

/** بند عند المورّد الآن: الاسترجاع الكامل ينتظر نتيجته. */
const inFlight = (i: { status: OrderItemStatus; providerCalls?: unknown[] }) => i.status === 'PROCESSING' || !!i.providerCalls?.length;

function assertNothingInFlight(items: Array<{ status: OrderItemStatus; providerCalls?: unknown[] }>) {
  if (items.some(inFlight)) {
    throw new BadRequestException({
      message: 'بند من هذا الطلب قيد التسليم عند المورّد؛ انتظر نتيجته قبل الاسترجاع الكامل، أو أغلق الشراء المعلّق إن أكّد لك المورّد أنه لم ينفّذه',
      error: 'ITEM_IN_FLIGHT',
    });
  }
}

@Injectable()
export class RefundsService {
  constructor(
    private prisma: PrismaService,
    private wallet: WalletService,
    private gateways: GatewayRegistry,
    private outbox: OutboxService,
    @Optional() private staffEvents?: StaffEventsService,
  ) {}

  /**
   * Refunds are requested, then processed. Splitting the two keeps an approval
   * step available and means a failed gateway call leaves an auditable
   * REQUESTED row rather than vanishing.
   */
  /**
   * `requestedById` null = النظام (الاسترجاع التلقائي للتسليم المؤجَّل). `within`، إن أُعطي، يعمل داخل معاملة الإنشاء
   * نفسها وتحت قفل الطلب بعد إنشاء الاسترجاع: يربطه ببنده أو يرمي فيُلغى الاسترجاع معه (فلا استرجاع بلا ربط).
   */
  async request(
    orderId: string,
    amount: number | Prisma.Decimal | undefined,
    reason: string,
    requestedById: string | null,
    toWallet = false,
    within?: (tx: Prisma.TransactionClient, refundId: string) => Promise<void>,
  ) {
    // قفل الطلب: طلبا استرجاع متزامنان لا يتجاوزان معًا إجمالي الطلب
    const { refund, order } = await this.prisma.$transaction(async (tx) => {
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: orderId }]);
      const order = await tx.order.findUnique({
        where: { id: orderId },
        // a payment already partly refunded can still be refunded up to what is left
        include: {
          payments: { where: { status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } } },
          refunds: true,
          items: { select: IN_FLIGHT_SELECT },
        },
      });
      if (!order) throw new NotFoundException('Order not found');

      const payment = order.payments[0];
      if (!payment)
        throw new BadRequestException({ message: 'This order has no captured payment', error: 'NO_PAYMENT' });

      // refunds still waiting count too: two requests must not add up past the total
      const alreadyRefunded = order.refunds
        .filter((r) => r.status !== RefundStatus.REJECTED)
        .reduce((acc, r) => acc.plus(r.amount), new Prisma.Decimal(0));

      const requested = amount !== undefined ? D(amount) : order.total.minus(alreadyRefunded);
      if (requested.lte(0)) throw new BadRequestException('Refund amount must be positive');
      if (alreadyRefunded.plus(requested).gt(order.total)) {
        throw new BadRequestException(
          `Refund exceeds order total. Already refunded: ${alreadyRefunded} ${order.currency}`,
        );
      }
      // استرجاع كامل وبند عند المورّد: لو سلّم المورّد بعده لنال الزبون الكود والمال معًا
      if (alreadyRefunded.plus(requested).gte(order.total)) assertNothingInFlight(order.items);
      // wallet money can only go back to the wallet
      if (payment.gateway === 'WALLET') toWallet = true;
      // الاسترجاع الآلي (بلا موظف) يعود إلى المحفظة فقط، ولا يجوز إلا لما دُفع من المحفظة أو بالتحويل اليدوي: مال بطاقة
      // لا يتحوّل رصيدًا في المتجر بلا موافقة الزبون (حارس ثانٍ بعد المحرّك)
      if (requestedById === null && (!toWallet || !['WALLET', 'MANUAL'].includes(payment.gateway))) {
        throw new BadRequestException({
          message: 'لا استرجاع آلي إلى المحفظة لطلب دُفع بغير المحفظة أو التحويل؛ يتولاه موظف',
          error: 'AUTOMATIC_REFUND_NOT_ALLOWED',
        });
      }

      const refund = await tx.refund.create({
        data: {
          orderId,
          paymentId: payment.id,
          amount: requested,
          currency: order.currency,
          // Reuse the order's frozen rate: refunding at today's rate would hand
          // the customer an FX gain or loss they never agreed to.
          fxRate: order.fxRate,
          amountBase: requested.div(order.fxRate).toDecimalPlaces(4),
          reason,
          toWallet,
          requestedById,
          // بلا موظف = استرجاع آلي يُنسب إلى النظام صراحةً (قيد refunds_requested_has_actor)
          automatic: requestedById === null,
        },
      });
      if (within) await within(tx, refund.id);
      return { refund, order };
    });
    // closed by refund.processed (outbox) or by a rejection below
    await this.staffEvents?.refundRequested({
      refundId: refund.id,
      orderId,
      orderNumber: order.orderNumber,
      amount: refund.amount.toString(),
      currency: refund.currency,
    });
    return refund;
  }

  /**
   * `reference` is the transfer the owner made back to the customer. A manual
   * transfer has no gateway to call, so its refund is only marked done once
   * the owner says the money went out and how — never on its own.
   */
  async process(refundId: string, processedById: string | null, reference?: string) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
      include: { order: true, payment: true },
    });
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status === RefundStatus.PROCESSED) return refund;
    if (refund.status === RefundStatus.REJECTED) throw new BadRequestException('This refund was rejected');
    // لا تنفيذ بلا موظف إلا لاسترجاع آلي (قيد refunds_processed_has_actor)
    if (processedById === null && !refund.automatic) throw new BadRequestException('A staff member must process this refund');
    // فحص مبكر تحت قفل الطلب قبل أي نداء للبوابة (المال لا يُستعاد بعد خروجه)؛ حجز الشراء من
    // المورّد يأخذ القفل نفسه، ويُعاد الفحص تحت القفل عند التسوية أدناه
    await this.prisma.$transaction(async (tx) => {
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: refund.orderId }]);
      if (await this.completesRefund(tx, refund.orderId, refund.amount, refund.order.total)) {
        assertNothingInFlight(await tx.orderItem.findMany({ where: { orderId: refund.orderId }, select: IN_FLIGHT_SELECT }));
      }
    });

    let gatewayRef: string | undefined;
    const byHand = !refund.toWallet && refund.payment?.gateway === 'MANUAL';
    if (byHand) {
      if (!reference?.trim()) {
        throw new BadRequestException({
          message: 'Send the money back to the customer first, then enter the transfer number',
          error: 'REFUND_REFERENCE_REQUIRED',
        });
      }
      gatewayRef = `manual:${reference.trim()}`;
    }

    // Wallet refunds settle internally; card refunds must reach the gateway
    // first, so a gateway failure never credits a balance we did not recover.
    const viaGateway = !byHand && !refund.toWallet && !!refund.payment?.gatewayRef;
    if (viaGateway && refund.payment?.gatewayRef) {
      const gateway = this.gateways.get(refund.payment.gateway);
      const result = await gateway.refund({
        gatewayRef: refund.payment.gatewayRef,
        amount: refund.amount,
        currency: refund.currency,
        reason: refund.reason,
        idempotencyKey: refund.id,
      });
      gatewayRef = result.gatewayRef;
    }

    const settled = await this.prisma.$transaction(async (tx) => {
      // Rank 1: acquired before any order/payment/refund row is touched.
      await this.wallet.lockWallet(refund.order.userId, refund.currency, tx);

      /**
       * ADR 010 — global lock order: wallet → order → payment → refund.
       *
       * The natural reading order here is the exact reverse (refund first),
       * which is what could deadlock against a concurrent wallet payment for
       * the same customer. The wallet lock is taken unconditionally, even for
       * card refunds that will never touch the balance, because a conditional
       * lock is a lock ordering that depends on data — and that is the same
       * bug wearing a disguise.
       */
      const resources: Array<{ rank: LockRank; id: string }> = [
        { rank: LockRank.ORDER, id: refund.orderId },
        { rank: LockRank.REFUND, id: refund.id },
      ];
      if (refund.paymentId) resources.push({ rank: LockRank.PAYMENT, id: refund.paymentId });

      await acquireLocks(tx, resources);

      // تحت قفل الطلب: حالته الآن، لا كما قُرئت قبل القفل
      const current = await tx.order.findUniqueOrThrow({
        where: { id: refund.orderId },
        select: { status: true, items: { select: IN_FLIGHT_SELECT } },
      });

      const claimed = await tx.refund.updateMany({
        where: { id: refundId, status: { in: [RefundStatus.REQUESTED, RefundStatus.APPROVED] } },
        data: { status: RefundStatus.PROCESSED, processedById, processedAt: new Date(), gatewayRef },
      });
      if (claimed.count === 0) throw new BadRequestException('This refund is already being processed');

      // أي رفض هنا يُرجع المعاملة كلها، ومعها تعليم الاسترجاع «منفّذًا»
      const completes = await this.completesRefund(tx, refund.orderId, new Prisma.Decimal(0), refund.order.total);
      let inFlightAfterGateway = false;
      if (completes) {
        if (viaGateway) {
          // البوابة أعادت المال فعلًا ولا رجعة فيه: التراجع هنا يترك مالًا مُعادًا وطلبًا «مدفوعًا»
          // قابلًا للتسليم. نُسوّي الاسترجاع (deliver() يرفض الطلب المسترجَع) ونُنبّه المالك ليحسم البند مع المورّد
          // ومنه بند «فاشل» بقي له طلب مفتوح عند المورّد
          inFlightAfterGateway = current.items.some(inFlight);
        } else {
          assertNothingInFlight(current.items);
        }
        assertTransition(current.status, 'REFUNDED');
      }

      if (refund.toWallet) {
        await this.wallet.credit(
          {
            userId: refund.order.userId,
            currency: refund.currency,
            amount: refund.amount,
            type: WalletTxnType.REFUND,
            referenceType: 'refund',
            referenceId: refund.id,
            description: `Refund for order ${refund.order.orderNumber}`,
            createdById: processedById ?? undefined,
          },
          tx,
        );
      }

      if (refund.paymentId) {
        // fully refunded once every refund together covers the payment, not only a single one
        const paid = await tx.payment.findUniqueOrThrow({
          where: { id: refund.paymentId },
          select: { amount: true, refundedAmount: true },
        });
        const refundedNow = D(paid.refundedAmount).plus(refund.amount);
        await tx.payment.update({
          where: { id: refund.paymentId },
          data: {
            refundedAmount: refundedNow,
            status: refundedNow.gte(paid.amount) ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
            version: { increment: 1 },
          },
        });
      }

      if (completes) {
        await tx.order.update({
          where: { id: refund.orderId },
          data: { status: 'REFUNDED', version: { increment: 1 } },
        });
        await tx.orderItem.updateMany({
          where: { orderId: refund.orderId, status: { in: ['DELIVERED', 'FAILED'] } },
          data: { status: 'REFUNDED' },
        });
      }

      await this.outbox.emit(tx, {
        aggregate: 'Refund',
        aggregateId: refund.id,
        eventType: 'refund.processed',
        payload: {
          refundId: refund.id,
          orderId: refund.orderId,
          userId: refund.order.userId,
          amount: refund.amount.toString(),
          currency: refund.currency,
          destination: refund.toWallet ? 'wallet' : byHand ? 'transfer' : 'card',
          // إشعار الزبون بنصّ خاص: لم يُجهَّز المنتج المؤجَّل خلال المهلة
          ...(refund.reason === DEFERRED_REFUND_REASON && { kind: 'deferred_timeout' }),
        },
      });
      await tx.auditLog.create({
        data: {
          userId: processedById,
          action: 'payments.refund',
          entityType: 'Refund',
          entityId: refund.id,
          after: toAuditJson({
            amount: refund.amount.toString(),
            currency: refund.currency,
            toWallet: refund.toWallet,
            reference: gatewayRef ?? null,
          }),
        },
      });

      return { row: await tx.refund.findUniqueOrThrow({ where: { id: refundId } }), inFlightAfterGateway };
    });
    // بند صار عند المورّد بعد أن أعادت البوابة المال: سُوّي الاسترجاع، ويُنبَّه المالك بعد الحفظ
    if (settled.inFlightAfterGateway) {
      await this.staffEvents?.refundedWithItemInFlight({
        refundId: refund.id, orderId: refund.orderId, orderNumber: refund.order.orderNumber,
      });
    }
    return settled.row;
  }

  async reject(refundId: string, processedById: string, reason: string) {
    const head = await this.prisma.refund.findUnique({ where: { id: refundId }, select: { orderId: true, automatic: true } });
    if (!head) throw new NotFoundException('Refund not found');
    // الاسترجاع الآلي (انتهاء مهلة التسليم المؤجَّل) حقّ للزبون وبنده أُغلق معه: لا يُرفض، تُكمله الدورة التالية
    if (head.automatic) {
      throw new BadRequestException({ message: 'لا يُرفض استرجاع آلي؛ يُنفَّذ وحده خلال دقيقة', error: 'AUTOMATIC_REFUND_NOT_REJECTABLE' });
    }
    const rejected = await this.prisma.$transaction(async (tx) => {
      // القفل نفسه الذي يأخذه process(): رفض واسترجاع متزامنان لا ينجحان معًا
      await acquireLocks(tx, [
        { rank: LockRank.ORDER, id: head.orderId },
        { rank: LockRank.REFUND, id: refundId },
      ]);
      // شرطي: استرجاع نُفّذ (والمال خرج) لا يُقلب إلى «مرفوض»
      const { count } = await tx.refund.updateMany({
        where: { id: refundId, status: { in: [RefundStatus.REQUESTED, RefundStatus.APPROVED] } },
        data: {
          status: RefundStatus.REJECTED,
          processedById,
          processedAt: new Date(),
          reason: reason.slice(0, 500),
        },
      });
      if (count === 0) {
        throw new BadRequestException({ message: 'هذا الاسترجاع نُفّذ أو رُفض من قبل', error: 'REFUND_ALREADY_CLOSED' });
      }
      return tx.refund.findUniqueOrThrow({ where: { id: refundId } });
    });
    await this.staffEvents?.refundClosed(refundId);
    return rejected;
  }

  /** هل يبلغ هذا الاسترجاع مع ما نُفّذ قبله إجماليَّ الطلب؟ */
  private async completesRefund(
    db: Prisma.TransactionClient | PrismaService,
    orderId: string,
    amount: Prisma.Decimal,
    total: Prisma.Decimal,
  ) {
    const done = await db.refund.aggregate({
      where: { orderId, status: RefundStatus.PROCESSED },
      _sum: { amount: true },
    });
    return (done._sum.amount ?? new Prisma.Decimal(0)).plus(amount).gte(total);
  }

  findAll(status?: RefundStatus) {
    return this.prisma.refund.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { order: { select: { orderNumber: true, userId: true } } },
    });
  }
}
