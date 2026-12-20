import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional,
} from '@nestjs/common';
import { OrderStatus, PaymentStatus, Prisma, PriceTier, QuoteStatus } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { AuditService } from '../../common/audit/audit.service';
import { ReferenceService } from '../../common/reference/reference.service';
import { cursorWhere, toCursorPage } from '../../common/dto/cursor.dto';
import { assertTransition, canTransition, deriveOrderStatus } from './order-state.machine';
import { createdAtRange, ManualFulfilDto, QueryOrdersDto } from './dto/order.dto';
import { agentForOrder } from '../agents/referrals';
import { WholesaleService } from '../catalog/wholesale.service';
import { LockRank, acquireLocks } from '../../common/locking/lock-order';
import { TRANSFER_UNDER_REVIEW_SQL, transferUnderReview } from '../payments/transfer-review';
import { STAFF_CLOSED_CODE, UNCONFIRMED_REF_PREFIX } from '../providers/adapters/provider-adapter.interface';
import {
  CLOSED_STAFF_DELIVERED_CODE, RELEASE_UNPINNED_CODE, STAFF_DELIVERED_CODE, findOpenSupplierOrder, findReleasedOrder, resolveUnresolvedNotice,
  supplierOrderOpen, watchUntilFromNow,
} from '../providers/supplier-order';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';

/** حالات طلب مدفوع ما زال ينتظر التسليم. */
const DELIVERABLE: OrderStatus[] = ['PAID', 'PROCESSING', 'PARTIALLY_COMPLETED', 'FAILED'];

/** بند «قيد المعالجة» عند المورّد أطول من هذا يظهر للمالك ليحسمه. */
const STUCK_SUPPLIER_MINUTES = 30;

/**
 * لا يُغلق الشراء المعلّق عند المورّد قبل هذه المدة من إرساله إليه: ربما ما زال المورّد يجيب،
 * وإغلاقه الآن ثم إعادة الشراء قد يدفع للمورّد مرتين.
 */
export const CLOSE_SUPPLIER_MIN_MINUTES = 10;

/**
 * The shape `present()` reads. Declared structurally rather than pulled from a
 * Prisma payload type because the two callers pass different `include` shapes;
 * what matters is that both carry items, inputs and results.
 */
interface PresentableOrder {
  items: Array<{
    inputs: Array<{ fieldKey: string; fieldLabel: string; value: string; isSensitive: boolean }>;
    results: Array<{
      id: string;
      resultType: string;
      viewedAt: Date | null;
      deliveredAt: Date;
      providerRef: string | null;
    }>;
  }>;
}

/** The customer-facing guide a product carries in `metadata.guide` (null when none). */
export function guideOf(metadata: Prisma.JsonValue | undefined): unknown {
  const guide = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata.guide : null;
  return guide && typeof guide === 'object' ? guide : null;
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private prisma: PrismaService,
    private crypto: CryptoService,
    private outbox: OutboxService,
    private audit: AuditService,
    private reference: ReferenceService,
    // تنبيه المالك عند كل «تسليم يدوي مع إغلاق طلب المورّد»
    @Optional() private staff?: StaffNotificationsService,
    // سعر الجملة: إعادة التحقق من أهلية المندوب قبل الطلب؛ غيابه في الاختبارات = لا تحقق
    @Optional() private wholesale?: WholesaleService,
  ) {}

  /**
   * Turn a quote into an order. Every monetary value is copied from the quote —
   * nothing is recalculated, so the customer pays exactly what was shown.
   *
   * The quote is consumed with a conditional update: only one request can flip
   * ACTIVE → CONSUMED, so a double-tapped checkout produces one order even if
   * the idempotency layer is bypassed.
   */
  async createFromQuote(userId: string, quoteId: string, meta: { ip?: string; userAgent?: string }) {
    const quote = await this.prisma.checkoutQuote.findUnique({
      where: { id: quoteId },
      include: { items: { include: { inputs: true } } },
    });

    if (!quote) throw new NotFoundException('Quote not found');
    if (quote.userId !== userId) throw new ForbiddenException('This quote belongs to another account');
    if (quote.status === QuoteStatus.CONSUMED) {
      const existing = await this.prisma.order.findUnique({ where: { quoteId } });
      if (existing) return this.findOne(existing.id, userId);
    }
    // a code the store can act on (price the cart again), with the English for logs and the API docs
    if (quote.status !== QuoteStatus.ACTIVE) {
      throw new BadRequestException({ message: 'This quote is no longer valid', error: 'QUOTE_EXPIRED' });
    }
    if (quote.expiresAt < new Date()) {
      await this.prisma.checkoutQuote.update({ where: { id: quoteId }, data: { status: QuoteStatus.EXPIRED } });
      throw new BadRequestException({ message: 'This quote has expired — please request a new price', error: 'QUOTE_EXPIRED' });
    }
    // عرض بسعر الجملة: المندوب يجب أن يبقى مستحقًا الآن (أُطفئ الإعداد أو أُوقف المندوب بعد العرض → سعر جديد)
    if (quote.priceTier === PriceTier.WHOLESALE && this.wholesale && !(await this.wholesale.termsFor(userId))) {
      await this.prisma.checkoutQuote.updateMany({ where: { id: quoteId, status: QuoteStatus.ACTIVE }, data: { status: QuoteStatus.EXPIRED } });
      throw new BadRequestException({
        message: 'لم يعد سعر الجملة متاحًا لحسابك؛ اطلب السعر من جديد',
        error: 'WHOLESALE_NOT_ELIGIBLE',
      });
    }

    const order = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.checkoutQuote.updateMany({
        where: { id: quoteId, status: QuoteStatus.ACTIVE, expiresAt: { gt: new Date() } },
        data: { status: QuoteStatus.CONSUMED, consumedAt: new Date() },
      });
      if (claimed.count === 0) throw new BadRequestException('This quote has already been used or expired');

      if (quote.couponId) await this.redeemCoupon(tx, quote.couponId, userId);

      const created = await tx.order.create({
        data: {
          orderNumber: await this.reference.order(tx),
          userId,
          quoteId,
          status: OrderStatus.PENDING_PAYMENT,
          // ── frozen values, copied verbatim ──
          subtotal: quote.subtotal,
          discount: quote.discount,
          fees: quote.fees,
          taxAmount: quote.taxAmount,
          taxRate: quote.taxRate,
          taxInclusive: quote.taxInclusive,
          total: quote.total,
          currency: quote.currency,
          baseCurrency: quote.baseCurrency,
          fxRate: quote.fxRate,
          fxRateId: quote.fxRateId,
          totalBase: quote.totalBase,
          couponId: quote.couponId,
          // credited to the customer's referring agent, if still active; fixed from here on.
          // شراء المندوب بسعر الجملة لا يُنسب لأي مندوب: لا عمولة عليه (ولا لمندوب أحال هذا المندوب)
          priceTier: quote.priceTier,
          fxMarkup: quote.fxMarkup,
          wholesaleMinMarginPercent: quote.wholesaleMinMarginPercent,
          agentId: quote.priceTier === PriceTier.WHOLESALE ? null : await agentForOrder(tx, userId),
          ipAddress: meta.ip,
          userAgent: meta.userAgent,
          items: {
            create: quote.items.map((qi) => ({
              productId: qi.productId,
              productNameAr: qi.productNameAr,
              productNameEn: qi.productNameEn,
              quantity: qi.quantity,
              unitPrice: qi.unitPrice,
              unitCost: qi.unitCostBase,
              lineTotal: qi.lineTotal,
              listUnitPrice: qi.listUnitPrice,
              taxAmount: qi.taxAmount,
              plannedProviderId: qi.plannedProviderId,
              // التسليم المؤجَّل مجمّد من عرض السعر
              deferred: qi.deferred,
              inputs: {
                create: qi.inputs.map((input) => ({
                  fieldKey: input.fieldKey,
                  fieldLabel: input.fieldLabel,
                  value: input.value, // already encrypted if sensitive
                  isSensitive: input.isSensitive,
                })),
              },
            })),
          },
        },
        include: { items: true },
      });

      await this.outbox.emit(tx, {
        aggregate: 'Order',
        aggregateId: created.id,
        eventType: 'order.created',
        payload: { orderId: created.id, userId, total: created.total.toString(), currency: created.currency },
      });

      return created;
    });

    return this.findOne(order.id, userId);
  }

  /**
   * استعمال واحد للكوبون داخل معاملة إنشاء الطلب. الزيادة شرطية في قاعدة البيانات
   * (لا تتجاوز maxUses)، وقفل صف الكوبون الذي تأخذه يرتّب الطلبات المتزامنة، فيُعاد
   * عدّ استعمالات الزبون بعده ويرى ما أُنشئ قبله. الفحص عند التسعير وحده كان يسمح
   * لطلبين متزامنين بتجاوز الحدّين معًا.
   */
  private async redeemCoupon(tx: Prisma.TransactionClient, couponId: string, userId: string) {
    const taken = await tx.$executeRaw`
      UPDATE "coupons" SET "usedCount" = "usedCount" + 1, "updatedAt" = NOW()
      WHERE "id" = ${couponId}::uuid AND ("maxUses" IS NULL OR "usedCount" < "maxUses")`;
    if (taken === 0) {
      throw new BadRequestException({ message: 'نفدت استعمالات هذا الكوبون؛ أزله من السلة وأعد المحاولة', error: 'COUPON_EXHAUSTED' });
    }
    const coupon = await tx.coupon.findUniqueOrThrow({ where: { id: couponId }, select: { maxUsesPerUser: true } });
    if (coupon.maxUsesPerUser !== null) {
      // العدّ نفسه الذي يجريه التسعير، لكن بعد قفل الكوبون
      const used = await tx.order.count({
        where: { userId, couponId, status: { notIn: ['CANCELLED', 'FAILED'] } },
      });
      if (used >= coupon.maxUsesPerUser) {
        throw new BadRequestException({ message: 'استعملت هذا الكوبون من قبل', error: 'COUPON_ALREADY_USED' });
      }
    }
  }

  /**
   * Cursor-paginated: a customer's order history grows without bound, and
   * OFFSET plus COUNT would degrade for the platform's best customers first.
   */
  async findAllForUser(userId: string, query: QueryOrdersDto) {
    const rows = await this.prisma.order.findMany({
      where: { userId, ...(query.status && { status: query.status }), ...cursorWhere(query.cursor, query.order) },
      take: query.limit + 1, // the extra row decides hasMore without a COUNT
      orderBy: [{ createdAt: query.order }, { id: query.order }],
      include: {
        items: { select: { id: true, productId: true, productNameAr: true, productNameEn: true, quantity: true, status: true, deferred: true, awaitingBalanceAt: true } },
      },
    });

    const page = toCursorPage(rows, query.limit);
    return { ...page, data: page.data.map(forCustomer) };
  }

  async findAllAdmin(query: QueryOrdersDto) {
    const createdAt = createdAtRange(query.from, query.to);
    const where: Prisma.OrderWhereInput = {
      ...(query.status && { status: query.status }),
      ...(query.userId && { userId: query.userId }),
      ...(query.gateway && { payments: { some: { gateway: query.gateway } } }),
      ...(query.country && { user: { country: query.country } }),
      ...(createdAt && { createdAt }),
      ...(query.search && {
        OR: [
          { orderNumber: { contains: query.search, mode: 'insensitive' } },
          { user: { email: { contains: query.search, mode: 'insensitive' } } },
          // the owner looks customers up by WhatsApp number ("22123456") or name
          { user: { phone: { contains: query.search.replace(/[^\d+]/g, '') || query.search } } },
          { user: { fullName: { contains: query.search, mode: 'insensitive' } } },
        ],
      }),
    };

    const rows = await this.prisma.order.findMany({
      // the cursor goes under AND: spread at the top level, its OR replaced the search's OR from page 2 on
      where: { ...where, AND: [cursorWhere(query.cursor, query.order)] },
      take: query.limit + 1,
      orderBy: [{ createdAt: query.order }, { id: query.order }],
      include: {
        user: { select: { id: true, email: true, fullName: true, phone: true, country: true } },
        items: true,
        payments: { select: { id: true, gateway: true, status: true, amount: true } },
      },
    });

    // rows carry every order column, so the staff note (adminNote) comes along
    const page = toCursorPage(rows, query.limit);
    return {
      ...page,
      data: page.data.map((o) => ({
        ...o,
        country: o.user.country,
        // Margin is knowable per order because cost was frozen at quote time.
        marginBase: o.items.reduce(
          (acc, i) => acc.plus(i.unitPrice.div(o.fxRate).minus(i.unitCost).mul(i.quantity)),
          new Prisma.Decimal(0),
        ),
      })),
    };
  }

  async findOne(id: string, userId?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: { include: { inputs: true, results: true, product: { select: { metadata: true } } } },
        payments: { select: { id: true, gateway: true, status: true, amount: true, refundedAmount: true, failureReason: true, createdAt: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (userId && order.userId !== userId) throw new ForbiddenException('This order belongs to another account');

    // the customer gets each product's how-to-use guide, not the rest of the product
    const presented = this.present(order, !!userId);
    const items = presented.items.map(({ product, ...item }) => ({ ...item, guide: guideOf(product?.metadata) }));
    if (!userId) return { ...presented, items };
    // and nothing staff-only: the owner's note, costs, provider routing, request metadata
    return { ...forCustomer(presented), items: items.map(itemForCustomer) };
  }

  /**
   * Staff view of one order: the customer, what they entered, each item's
   * delivery mode, and any manual transfer they reported. Codes stay encrypted:
   * staff deliver them, they do not need to read them back.
   */
  async findOneAdmin(id: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, email: true, fullName: true, phone: true, phoneVerifiedAt: true } },
        items: {
          include: {
            inputs: true,
            results: true,
            // أكواد مورّد وصلت بعد حسم البند (اشتباه دفع مزدوج): بيانات وصفية فقط، والقيم بالكشف المدقَّق
            heldResults: {
              orderBy: [{ createdAt: 'asc' }, { position: 'asc' }],
              select: {
                id: true, providerId: true, providerRef: true, reason: true, resultType: true, createdAt: true, revealedAt: true,
              },
            },
            product: {
              select: {
                sku: true, delivery: true, imageUrl: true,
                // codes in stock, so the order page can offer "deliver from stock"
                _count: { select: { codes: { where: { isUsed: false, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } } } },
              },
            },
          },
        },
        payments: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true, gateway: true, status: true, amount: true, currency: true, refundedAmount: true,
            failureCode: true, failureReason: true, rawResponse: true, createdAt: true, updatedAt: true,
          },
        },
        refunds: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true, amount: true, currency: true, reason: true, status: true, toWallet: true, gatewayRef: true,
            createdAt: true, processedAt: true,
            requestedBy: { select: { fullName: true } }, processedBy: { select: { fullName: true } },
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const presented = this.present(order, false);
    // طلب شراء مفتوح عند المورّد لكل بند ينتظر (بلا ردّ المورّد الخام): يمنع التسليم اليدوي والاسترجاع الكامل
    const supplierOrders = new Map<string, unknown>();
    const supplierPins = new Map<string, unknown>();
    for (const it of order.items) {
      if (!['PENDING', 'PROCESSING', 'FAILED', 'REFUNDED', 'CANCELLED'].includes(it.status)) continue;
      const open = await findOpenSupplierOrder(this.prisma, it.id);
      if (!open) {
        // شراء محصور عند مورّد بعد «غير موجود»: يحرّره الموظف بعد تأكيد المورّد
        const pinned = ['PENDING', 'FAILED'].includes(it.status) ? await findReleasedOrder(this.prisma, it.id) : null;
        if (pinned) {
          const p = await this.prisma.provider.findUnique({ where: { id: pinned.providerId }, select: { name: true, code: true } });
          supplierPins.set(it.id, { provider: p?.name ?? p?.code ?? null });
        }
        continue;
      }
      const [provider, row] = await Promise.all([
        this.prisma.provider.findUnique({ where: { id: open.providerId }, select: { name: true, code: true } }),
        this.prisma.providerCall.findUnique({ where: { id: open.id }, select: { responseBody: true } }),
      ]);
      const needsStaff = (row?.responseBody as { needsStaff?: unknown } | null)?.needsStaff;
      supplierOrders.set(it.id, {
        open: true,
        provider: provider?.name ?? provider?.code ?? null,
        since: open.createdAt,
        unconfirmed: open.ref === null || open.ref.startsWith(UNCONFIRMED_REF_PREFIX),
        ref: open.ref && !open.ref.startsWith(UNCONFIRMED_REF_PREFIX) ? open.ref : null,
        checks: open.checks,
        needsStaff: typeof needsStaff === 'string' ? needsStaff : null,
      });
    }
    (presented as { items: Array<{ id: string; supplierOrder?: unknown; supplierPin?: unknown }> }).items.forEach((it) => {
      it.supplierOrder = supplierOrders.get(it.id) ?? null;
      it.supplierPin = supplierPins.get(it.id) ?? null;
    });
    // أي تحويل يدوي أُرفق إيصاله: «إيصال مرفوع دون مرجع» يُراجَع من هذه الصفحة أيضًا.
    // كل إيصالات الدفعة تُعرض (لا يُحذف إيصال أبدًا)، الأحدث أولًا وهو الحالي؛ دون بايتات الصورة
    const manualIds = order.payments.filter((p) => p.gateway === 'MANUAL').map((p) => p.id);
    const uploads = manualIds.length
      ? await this.prisma.upload.findMany({
        where: { paymentId: { in: manualIds }, kind: 'payment_proof' },
        orderBy: { createdAt: 'desc' },
        select: { id: true, paymentId: true, size: true, createdAt: true },
      })
      : [];
    const proofsOf = (paymentId: string) =>
      uploads.filter((u) => u.paymentId === paymentId).map(({ id, size, createdAt }) => ({ id, size, createdAt }));
    // what can still be refunded: the order total less every refund not rejected
    const settled = order.payments.find((p) => ['CAPTURED', 'PARTIALLY_REFUNDED'].includes(p.status));
    const committed = order.refunds
      .filter((r) => r.status !== 'REJECTED')
      .reduce((acc, r) => acc.plus(r.amount), new Prisma.Decimal(0));
    return {
      ...presented,
      refundable: settled ? Prisma.Decimal.max(order.total.minus(committed), 0).toString() : '0',
      refundGateway: settled?.gateway ?? null,
      // only the transfer report and review, never a gateway's raw payload
      payments: order.payments.map(({ rawResponse, ...p }) => {
        const raw = (rawResponse ?? {}) as { transfer?: unknown; review?: unknown };
        const proofs = proofsOf(p.id);
        return { ...p, transfer: raw.transfer ?? null, review: raw.review ?? null, hasProof: proofs.length > 0, proofs };
      }),
    };
  }

  /**
   * Staff deliver a paid item by hand (MANUAL delivery, or any item a provider
   * could not fulfil). Values are encrypted like provider results; the audit
   * entry records that it happened, never the codes. The order status is then
   * re-derived, so the last delivered item completes the order.
   */
  async deliverManually(
    orderId: string,
    orderItemId: string,
    dto: ManualFulfilDto,
    actorId: string,
    /** «سلّم يدويًا وأغلق طلب المورّد»: المورّد نفّذ الطلب (أكواد ناقصة أو عالقة) والموظف يسلّم بملاحظة مدقّقة. */
    closing?: { note: string },
  ) {
    let closedSupplierOrder: { providerId: string; ref: string | null; orderNumber: string; product: string; quantity: number } | null = null;
    await this.prisma.$transaction(async (tx) => {
      // قفل الطلب: استرجاع كامل متزامن إمّا يسبق (فيُرفض التسليم) وإمّا ينتظر
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: orderId }]);
      const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
      if (!order) throw new NotFoundException('Order not found');
      const item = order.items.find((i) => i.id === orderItemId);
      if (!item) throw new NotFoundException('This item is not part of the order');
      if (!['PAID', 'PROCESSING', 'PARTIALLY_COMPLETED', 'FAILED'].includes(order.status)) {
        throw new BadRequestException(
          order.status === 'PENDING_PAYMENT' ? 'This order is not paid yet' : `An order that is ${order.status} cannot be delivered`,
        );
      }
      // طلب شراء مفتوح عند المورّد (نية، أو قبول، أو مهلة): التسليم اليدوي الآن قد يدفع ثمن البند مرتين.
      // تحت قفل الطلب نفسه الذي تُكتب تحته نية الشراء، فلا يتسلّل أحدهما بين قراءة الآخر وكتابته.
      const open = ['PENDING', 'PROCESSING', 'FAILED'].includes(item.status) ? await findOpenSupplierOrder(tx, orderItemId) : null;
      if (open && !closing) throw supplierOrderOpen();
      if (open && closing) {
        // كالإغلاق «المورّد أكّد عدم التنفيذ»: لا قبل 10 دقائق من النية، فربما ما زال المورّد يجيب
        if (open.createdAt.getTime() > Date.now() - CLOSE_SUPPLIER_MIN_MINUTES * 60_000) throw tooRecent();
        // يُغلق الطلب المفتوح (لا يجدّد المفتاح: نفّذه المورّد) ويُسجَّل الحسم والسبب، ثم يُسلَّم كالعادة.
        // يبقى تحت المراقبة 72 ساعة: إن سلّم المورّد بعدُ تُحجز أكواده ويُنبَّه المالك (لا دفع مزدوج صامت)
        await tx.providerCall.updateMany({ where: { orderItemId, openOrder: true }, data: { openOrder: false } });
        // وسم الحسم على سطر الشراء نفسه: المراقبة تميّزه عن «المورّد أكّد عدم التنفيذ» (لا تنبيه لبقاء طلبه هو)
        await tx.providerCall.updateMany({
          where: { id: open.id },
          data: { tracked: true, watchUntil: watchUntilFromNow(), errorCode: CLOSED_STAFF_DELIVERED_CODE },
        });
        await tx.providerCall.create({
          data: {
            providerId: open.providerId,
            orderItemId,
            endpoint: 'status',
            httpMethod: 'NONE',
            requestBody: { closedBy: actorId, note: closing.note, ref: open.ref } as Prisma.InputJsonValue,
            success: true,
            errorCode: STAFF_DELIVERED_CODE,
            errorMessage: 'نفّذ المورّد الطلب وسلّمه الموظف يدويًا',
            attemptNo: item.attemptCount,
            durationMs: 0,
          },
        });
        await this.audit.record(tx, {
          actorId,
          action: 'orders.close_supplier_order_and_deliver',
          entityType: 'OrderItem',
          entityId: orderItemId,
          before: { status: item.status, supplierOrder: open.ref ?? 'unconfirmed' },
          after: { orderId, providerId: open.providerId, note: closing.note },
        });
        await resolveUnresolvedNotice(tx, orderItemId);
        closedSupplierOrder = {
          providerId: open.providerId, ref: open.ref, orderNumber: order.orderNumber, product: item.productNameAr, quantity: item.quantity,
        };
      }

      // PAID/FAILED → PROCESSING first: the machine has no direct PAID → COMPLETED.
      if (order.status === 'PAID' || order.status === 'FAILED') {
        assertTransition(order.status, 'PROCESSING');
        await tx.order.update({ where: { id: orderId }, data: { status: 'PROCESSING', version: { increment: 1 } } });
      }

      // Conditional, so two staff delivering the same item cannot both succeed.
      const { count } = await tx.orderItem.updateMany({
        where: { id: orderItemId, status: { in: ['PENDING', 'PROCESSING', 'FAILED'] } },
        data: { status: 'DELIVERED', deliveredAt: new Date(), lastError: null, claimedAt: null },
      });
      if (count === 0) throw new BadRequestException('This item was already delivered or cancelled');

      await tx.orderResult.createMany({
        data: dto.values.map((value) => ({
          orderItemId,
          resultType: dto.resultType ?? 'code',
          valueEnc: this.crypto.encrypt(value.trim()),
          providerRef: 'manual',
        })),
      });
      await this.audit.record(tx, {
        actorId,
        action: 'orders.fulfil_manual',
        entityType: 'OrderItem',
        entityId: orderItemId,
        after: { orderId, values: dto.values.length, resultType: dto.resultType ?? 'code' },
      });
    });

    if (closedSupplierOrder) await this.noticeDeliveredClosing(orderId, orderItemId, actorId, closing!.note, closedSupplierOrder);
    await this.syncStatus(orderId);
    return this.findOneAdmin(orderId);
  }

  /** كل استعمال لـ«سلّم يدويًا وأغلق طلب المورّد» يُبلَّغ به المالك (عاجل): قد يعني دفعًا مزدوجًا إن أخطأ الموظف. */
  private async noticeDeliveredClosing(
    orderId: string,
    orderItemId: string,
    actorId: string,
    note: string,
    c: { providerId: string; ref: string | null; orderNumber: string; product: string; quantity: number },
  ) {
    if (!this.staff) return;
    try {
      const [provider, actor] = await Promise.all([
        this.prisma.provider.findUnique({ where: { id: c.providerId }, select: { name: true, code: true } }),
        this.prisma.user.findUnique({ where: { id: actorId }, select: { fullName: true } }),
      ]);
      await this.staff.notify({
        type: 'supplier.closed_by_manual_delivery',
        priority: 'URGENT',
        title: `تسليم يدوي مع إغلاق طلب المورّد — ${c.orderNumber}`,
        body: `سلّم ${actor?.fullName ?? 'موظف'} «${c.product}» (×${c.quantity}) يدويًا وأغلق طلب الشراء المفتوح عند `
          + `${provider?.name ?? provider?.code ?? 'المورّد'}${c.ref ? ` (${c.ref})` : ''}. السبب: ${note}. `
          + 'تأكد أن المورّد نفّذ الطلب فعلًا؛ يراقبه المتجر 72 ساعة، وإن سلّم المورّد بعدُ تُحجز أكواده وتُنبَّه.',
        link: `/orders/${orderId}`,
        dedupeKey: `supplier.closed_by_manual_delivery:${orderItemId}`,
        entityType: 'Order',
        entityId: orderId,
        data: { itemId: orderItemId, providerId: c.providerId, ref: c.ref, actorId },
      });
    } catch (err) {
      this.logger.warn(`manual-delivery close notice for item ${orderItemId} not raised: ${(err as Error).message}`);
    }
  }

  /**
   * «المورّد أكّد عدم التنفيذ»: بند بقي «قيد المعالجة» عند المورّد (مهلة لم تُحسم، أو عامل توقف بين
   * الحجز والإرسال، أو استعلام يفشل دائمًا) يُغلقه الموظف بعد أن يتأكد من المورّد نفسه. تحت قفل
   * الطلب: يُسجَّل سطر «status» فلا يُعدّ طلب المورّد مفتوحًا بعده، ويصير البند «فاشلًا» بالسبب
   * supplier_closed_by_staff، ويُكتب في سجل التدقيق. بعدها يعمل الاسترجاع أو الشراء من جديد كالمعتاد.
   */
  async closeSupplierOrder(orderId: string, orderItemId: string, actorId: string, note?: string) {
    const reason = note?.trim().slice(0, 300) || null;
    await this.prisma.$transaction(async (tx) => {
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: orderId }]);
      const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
      if (!order) throw new NotFoundException('Order not found');
      const item = order.items.find((i) => i.id === orderItemId);
      if (!item) throw new NotFoundException('This item is not part of the order');
      // المورّد صاحب الطلب المفتوح، وإلا صاحب آخر طلب لهذا البند؛ بلا أي طلب مسجّل (توقف العامل قبل
      // الإرسال) لا شيء يُغلق عنده. بند «فاشل» أو «معلّق» بقي له طلب مفتوح يُغلق كذلك (لا يتغيّر حاله)
      const open = await findOpenSupplierOrder(tx, orderItemId);
      const waiting = item.status === 'PROCESSING';
      // بند فاشل أو معلّق أو مسترجَع أو ملغى بقي له طلب مفتوح: يُغلق الطلب فقط (لا يتغيّر حال البند)
      const closeOnly = !waiting && !!open && ['PENDING', 'FAILED', 'REFUNDED', 'CANCELLED'].includes(item.status);
      // بند فاشل حصره «غير موجود» عند مورّده: الموظف يحرّر الحصر بعد تأكيد المورّد (تبقى المراقبة)
      const released = !waiting && !open && ['PENDING', 'FAILED'].includes(item.status) ? await findReleasedOrder(tx, orderItemId) : null;
      if (released) {
        await tx.providerCall.updateMany({ where: { id: released.id }, data: { errorCode: RELEASE_UNPINNED_CODE } });
        await tx.providerCall.create({
          data: {
            providerId: released.providerId,
            orderItemId,
            endpoint: 'status',
            httpMethod: 'NONE',
            requestBody: { closedBy: actorId, note: reason, unpinned: released.id } as Prisma.InputJsonValue,
            // لا رفض للمفتاح: لو اشتُري من المورّد نفسه بعدُ فبالمفتاح نفسه
            success: true,
            errorCode: 'supplier_pin_cleared_by_staff',
            errorMessage: 'حرّر الموظف حصر الشراء عند المورّد بعد «غير موجود»',
            attemptNo: item.attemptCount,
            durationMs: 0,
          },
        });
        await this.audit.record(tx, {
          actorId,
          action: 'orders.clear_supplier_pin',
          entityType: 'OrderItem',
          entityId: orderItemId,
          before: { status: item.status, pinnedProviderId: released.providerId },
          after: { orderId, note: reason },
        });
        return;
      }
      if (!waiting && !closeOnly) {
        throw new BadRequestException({
          message: 'هذا البند ليس عند المورّد الآن، فلا شراء معلّقًا لإغلاقه',
          error: 'ITEM_NOT_IN_FLIGHT',
        });
      }
      // آخر تغيير للبند «قيد المعالجة» تقريبٌ لوقت إرساله إلى المورّد؛ لغيره: وقت الطلب المفتوح
      const sentAt = waiting ? item.updatedAt.getTime() : open!.createdAt.getTime();
      if (sentAt > Date.now() - CLOSE_SUPPLIER_MIN_MINUTES * 60_000) throw tooRecent();

      const last = await tx.providerCall.findFirst({
        where: { orderItemId },
        orderBy: { createdAt: 'desc' },
        select: { providerId: true },
      });
      const providerId = open?.providerId ?? last?.providerId ?? item.fulfilledByProviderId;
      // الطلب المفتوح يُغلق: بعده يجوز التسليم اليدوي أو الاسترجاع أو الشراء من جديد. يبقى تحت المراقبة
      // 72 ساعة: إن ظهر مُنفَّذًا رغم تأكيد المورّد تُحجز أكواده ويُنبَّه المالك
      await tx.providerCall.updateMany({ where: { orderItemId, openOrder: true }, data: { openOrder: false } });
      if (open) await tx.providerCall.updateMany({ where: { id: open.id }, data: { tracked: true, watchUntil: watchUntilFromNow() } });
      if (providerId) {
        await tx.providerCall.create({
          data: {
            providerId,
            orderItemId,
            endpoint: 'status',
            httpMethod: 'NONE',
            requestBody: { closedBy: actorId, note: reason } as Prisma.InputJsonValue,
            success: false,
            errorCode: STAFF_CLOSED_CODE,
            errorMessage: 'المورّد أكّد للموظف أنه لم ينفّذ الطلب',
            attemptNo: item.attemptCount,
            durationMs: 0,
          },
        });
      }

      if (waiting) {
        const { count } = await tx.orderItem.updateMany({
          where: { id: orderItemId, status: 'PROCESSING' },
          data: { status: 'FAILED', claimedAt: null, lastError: reason ? `${STAFF_CLOSED_CODE}: ${reason}` : STAFF_CLOSED_CODE },
        });
        if (count === 0) throw new BadRequestException({ message: 'تغيّرت حالة البند للتو؛ حدّث الصفحة', error: 'ITEM_NOT_IN_FLIGHT' });
      }

      await this.audit.record(tx, {
        actorId,
        action: 'orders.close_supplier_order',
        entityType: 'OrderItem',
        entityId: orderItemId,
        before: { status: item.status, supplierOrder: open ? open.ref ?? 'unconfirmed' : null },
        after: { orderId, status: waiting ? 'FAILED' : item.status, providerId: providerId ?? null, note: reason },
      });
      await resolveUnresolvedNotice(tx, orderItemId);
    });

    await this.syncStatus(orderId);
    return this.findOneAdmin(orderId);
  }

  /**
   * كشف أكواد مورّد محجوزة (وصلت بعد حسم البند بطريق آخر) للموظف: فك تشفير مدقَّق، يُسجَّل من كشفها
   * ومتى في سجل التدقيق (العدد فقط، لا القيم). لا تصل إلى الزبون بهذا الطريق.
   */
  async revealHeldResults(orderId: string, orderItemId: string, actorId: string) {
    const item = await this.prisma.orderItem.findFirst({
      where: { id: orderItemId, orderId },
      select: { id: true, heldResults: { orderBy: [{ createdAt: 'asc' }, { position: 'asc' }] } },
    });
    if (!item) throw new NotFoundException('This item is not part of the order');
    if (!item.heldResults.length) throw new NotFoundException('لا أكواد محجوزة لهذا البند');
    await this.prisma.$transaction(async (tx) => {
      await tx.supplierHeldResult.updateMany({
        where: { orderItemId, revealedAt: null },
        data: { revealedAt: new Date(), revealedById: actorId },
      });
      await this.audit.record(tx, {
        actorId,
        action: 'orders.reveal_held_result',
        entityType: 'OrderItem',
        entityId: orderItemId,
        after: { orderId, count: item.heldResults.length },
      });
    });
    return item.heldResults.map((r) => ({
      id: r.id,
      resultType: r.resultType,
      value: this.crypto.decrypt(r.valueEnc),
      providerRef: r.providerRef,
      reason: r.reason,
      createdAt: r.createdAt,
    }));
  }

  /**
   * Hand out codes from the owner's stock to each paid item that has enough of
   * them. An item without enough stock is left as it is: for staff (MANUAL) or
   * the provider engine. Codes are claimed with SKIP LOCKED, so two orders paid
   * at the same moment never receive the same code, and an item is delivered
   * all at once or not at all.
   */
  async deliverFromStock(orderId: string, actorId?: string): Promise<number> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: { include: { product: { select: { delivery: true } } } } },
    });
    if (!order || !DELIVERABLE.includes(order.status)) return 0;

    let delivered = 0;
    for (const item of order.items) {
      if (!['PENDING', 'FAILED'].includes(item.status) || item.product?.delivery === 'AUTO_PROVIDER') continue;

      const done = await this.prisma.$transaction(async (tx) => {
        // قفل الطلب وإعادة قراءة حالته: طلب استُرجع أو أُلغي بعد القراءة أعلاه لا يُسلَّم له كود
        await acquireLocks(tx, [{ rank: LockRank.ORDER, id: orderId }]);
        const current = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
        if (!DELIVERABLE.includes(current.status)) return false;
        // بند له طلب شراء مفتوح عند مورّد: لا كود من المخزون حتى يُحسم، وإلا دُفع ثمنه مرتين
        if (await findOpenSupplierOrder(tx, item.id)) return false;

        const codes = await tx.$queryRaw<{ id: string; codeEnc: string; serialEnc: string | null }[]>`
          SELECT "id", "codeEnc", "serialEnc" FROM "product_codes"
          WHERE "productId" = ${item.productId}::uuid AND "isUsed" = false
            AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
          ORDER BY "createdAt" ASC
          LIMIT ${item.quantity}
          FOR UPDATE SKIP LOCKED`;
        if (codes.length < item.quantity) return false;

        const claimed = await tx.orderItem.updateMany({
          where: { id: item.id, status: { in: ['PENDING', 'FAILED'] } },
          data: { status: 'DELIVERED', deliveredAt: new Date(), lastError: null },
        });
        if (claimed.count === 0) return false;

        if (current.status === 'PAID' || current.status === 'FAILED') {
          assertTransition(current.status, 'PROCESSING');
          await tx.order.update({ where: { id: orderId }, data: { status: 'PROCESSING', version: { increment: 1 } } });
        }

        await tx.productCode.updateMany({
          where: { id: { in: codes.map((c) => c.id) } },
          data: { isUsed: true, usedAt: new Date(), orderItemId: item.id },
        });
        // stock and results share one key, so the ciphertext moves as it is
        await tx.orderResult.createMany({
          data: codes.flatMap((c) => [
            { orderItemId: item.id, resultType: 'code', valueEnc: c.codeEnc, providerRef: `stock:${c.id}` },
            ...(c.serialEnc ? [{ orderItemId: item.id, resultType: 'serial', valueEnc: c.serialEnc, providerRef: `stock:${c.id}` }] : []),
          ]),
        });
        await this.audit.record(tx, {
          actorId, action: 'orders.deliver_from_stock', entityType: 'OrderItem', entityId: item.id,
          after: { orderId, codes: codes.length },
        });
        return true;
      });
      if (done) delivered++;
    }

    if (delivered > 0) await this.syncStatus(orderId);
    return delivered;
  }

  /**
   * Reveal a delivered code. Decryption is a separate, audited call rather than
   * part of the order payload — codes should not sit in every list response,
   * browser cache and log line.
   */
  async revealResult(orderItemId: string, userId: string) {
    const item = await this.prisma.orderItem.findUnique({
      where: { id: orderItemId },
      include: { order: true, results: true },
    });
    if (!item) throw new NotFoundException('Order item not found');
    if (item.order.userId !== userId) throw new ForbiddenException('This order belongs to another account');
    if (item.status !== 'DELIVERED') throw new BadRequestException('This item has not been delivered yet');

    await this.prisma.$transaction(async (tx) => {
      await tx.orderResult.updateMany({
        where: { orderItemId, viewedAt: null },
        data: { viewedAt: new Date() },
      });
      await this.audit.record(tx, {
        actorId: userId, action: 'orders.reveal_result', entityType: 'OrderItem', entityId: orderItemId,
      });
    });

    return item.results.map((r) => ({
      resultType: r.resultType,
      value: this.crypto.decrypt(r.valueEnc),
      deliveredAt: r.deliveredAt,
    }));
  }

  /**
   * Recompute order status from its items. Called after every fulfilment
   * attempt; the aggregate is derived, never assigned ad hoc.
   */
  syncStatus(orderId: string) {
    return this.prisma.$transaction(async (tx) => {
      // قفل الطلب ثم إعادة قراءته: استرجاع أو إلغاء متزامن إمّا يسبق فيُحترم، وإمّا ينتظر
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: orderId }]);
      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: { items: { select: { status: true } } },
      });
      // لا يخرج طلب من «مسترجع» أو «ملغى» أبدًا، مهما قالت بنوده
      if (['PENDING_PAYMENT', 'REFUNDED', 'CANCELLED'].includes(order.status)) return order;

      const derived = deriveOrderStatus(order.items.map((i) => i.status));
      if (derived === order.status) return order;

      // PAID/FAILED → COMPLETED (أو PARTIALLY_COMPLETED من FAILED) غير مباشر في الآلة: يمرّ بـ«قيد المعالجة»
      // كما يفعل التسليم اليدوي. يحدث حين يسلّم المسوّي بندًا لطلب لم يُنقل بعدُ إلى «قيد المعالجة».
      if (!canTransition(order.status, derived) && canTransition(order.status, 'PROCESSING') && canTransition('PROCESSING', derived)) {
        await tx.order.update({ where: { id: orderId }, data: { status: 'PROCESSING', version: { increment: 1 } } });
        order.status = 'PROCESSING';
      }
      assertTransition(order.status, derived);

      const updated = await tx.order.update({
        where: { id: orderId },
        data: {
          status: derived,
          version: { increment: 1 },
          completedAt: derived === 'COMPLETED' ? new Date() : undefined,
        },
      });

      await this.outbox.emit(tx, {
        aggregate: 'Order',
        aggregateId: orderId,
        eventType: `order.${derived.toLowerCase()}`,
        payload: { orderId, userId: order.userId, status: derived },
      });

      return updated;
    });
  }

  /**
   * إلغاء من الموظف لطلب لم يُدفع فقط. الطلب المدفوع يُعاد ماله عبر الاسترجاع؛
   * والطلب الذي ينتظر تحويله مراجعةً يُراجَع أولًا (قبولًا أو رفضًا) ثم يُلغى.
   */
  cancelUnpaid(orderId: string, reason: string, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      // قفل الطلب، فلا يسبقه دفع من المحفظة أو قبول تحويل في اللحظة نفسها
      await acquireLocks(tx, [{ rank: LockRank.ORDER, id: orderId }]);
      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
      if (order.status !== 'PENDING_PAYMENT') {
        throw new BadRequestException({
          message: 'لا يُلغى إلا طلب لم يُدفع؛ الطلب المدفوع يُعاد ماله من «الاسترجاع»',
          error: 'ORDER_NOT_CANCELLABLE',
        });
      }
      // تحويل أُبلغ عنه أو أُرفق إيصاله: ربما خرج المال، فيُراجَع أولًا
      if (await transferUnderReview(tx, orderId)) {
        throw new BadRequestException({
          message: 'لهذا الطلب دفعة قيد المراجعة؛ اقبلها أو ارفضها قبل الإلغاء',
          error: 'PAYMENT_UNDER_REVIEW',
        });
      }
      assertTransition(order.status, 'CANCELLED');

      const updated = await tx.order.update({
        where: { id: orderId },
        data: { status: 'CANCELLED', version: { increment: 1 } },
      });
      await tx.orderItem.updateMany({
        where: { orderId, status: { in: ['PENDING', 'FAILED'] } },
        data: { status: 'CANCELLED' },
      });
      // Releasing the coupon matters: an abandoned checkout should not burn
      // a single-use code.
      if (order.couponId) {
        await tx.coupon.update({ where: { id: order.couponId }, data: { usedCount: { decrement: 1 } } });
      }
      // يُخبَر الزبون كما في الإلغاء التلقائي، وتُغلق تنبيهات الطلب وعمولته
      await this.outbox.emit(tx, {
        aggregate: 'Order',
        aggregateId: orderId,
        eventType: 'order.cancelled',
        payload: { orderId, userId: order.userId, status: 'CANCELLED', reason: 'staff' },
      });
      await this.audit.record(tx, {
        actorId, action: 'orders.cancel', entityType: 'Order', entityId: orderId, after: { reason },
      });
      return updated;
    });
  }

  /**
   * Sweeper: cancel orders that were never paid.
   *
   * Batched rather than one transaction per order. At a thousand stale orders
   * the previous implementation opened a thousand transactions and held a
   * connection for the duration; this holds one, briefly.
   */
  async expireUnpaid(minutes: number, batchSize = 500) {
    const cutoff = new Date(Date.now() - minutes * 60_000);

    // Not abandoned: an order whose customer reported a manual transfer is
    // waiting on staff, and one with any payment activity inside the window
    // (a transfer the owner just rejected, a card page just opened) gives the
    // customer the full window again from that moment, so "you can pay
    // again" is never followed by a cancellation minutes later.
    //
    // ولا يُعدّ متروكًا طلب أرفق زبونه إيصال تحويل ولم يُرسل المرجع بعد: المال
    // ربما خرج، وإلغاؤه يجعل إرسال المرجع المتأخر مرفوضًا.
    const withProof = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT p."id" FROM "payments" p
      JOIN "orders" o ON o."id" = p."orderId"
      WHERE ${TRANSFER_UNDER_REVIEW_SQL}
        AND o."status" = 'PENDING_PAYMENT' AND o."createdAt" < ${cutoff}`;
    const abandoned: Prisma.OrderWhereInput = {
      status: 'PENDING_PAYMENT',
      createdAt: { lt: cutoff },
      payments: {
        none: {
          OR: [
            { gateway: 'MANUAL', status: 'AUTHORIZED' },
            { updatedAt: { gte: cutoff } },
            ...(withProof.length ? [{ id: { in: withProof.map((p) => p.id) } }] : []),
          ],
        },
      },
    };
    const stale = await this.prisma.order.findMany({
      where: abandoned,
      select: { id: true },
      take: batchSize,
      orderBy: { createdAt: 'asc' },
    });
    if (stale.length === 0) return 0;

    const cancelled = await this.prisma.$transaction(async (tx) => {
      // Row locks, so a wallet payment or an approval racing the sweep either
      // lands first (and the order is no longer abandoned) or waits for it.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "orders"
        WHERE "id" = ANY(${stale.map((o) => o.id)}::uuid[]) AND "status" = 'PENDING_PAYMENT'
        ORDER BY "id" FOR UPDATE`;
      const due = await tx.order.findMany({
        where: { id: { in: locked.map((o) => o.id) }, ...abandoned },
        select: { id: true, userId: true, couponId: true },
      });
      if (due.length === 0) return 0;
      const ids = due.map((o) => o.id);

      await tx.order.updateMany({ where: { id: { in: ids } }, data: { status: 'CANCELLED', version: { increment: 1 } } });
      await tx.orderItem.updateMany({
        where: { orderId: { in: ids }, status: { in: ['PENDING', 'FAILED'] } },
        data: { status: 'CANCELLED' },
      });
      // An abandoned checkout must not burn a single-use coupon: one use back per order.
      for (const o of due) {
        if (o.couponId) await tx.coupon.update({ where: { id: o.couponId }, data: { usedCount: { decrement: 1 } } });
        // the customer is told, instead of finding a cancelled order later
        await this.outbox.emit(tx, {
          aggregate: 'Order',
          aggregateId: o.id,
          eventType: 'order.cancelled',
          payload: { orderId: o.id, userId: o.userId, status: 'CANCELLED', reason: 'unpaid' },
        });
      }
      return due.length;
    });

    this.logger.log(`Expired ${cancelled} unpaid order(s)`);
    return cancelled;
  }

  /**
   * What needs the owner now, for the dashboard: paid orders whose delivery
   * failed or is late, transfers waiting for review, and payments taken twice.
   * Each list is short (the oldest first) and each has a total.
   */
  async attention(lateMinutes = 15) {
    const late = new Date(Date.now() - lateMinutes * 60_000);
    const orderSelect = {
      id: true, orderNumber: true, status: true, total: true, currency: true, paidAt: true, createdAt: true,
      user: { select: { fullName: true, phone: true } },
    } as const;
    const minutesSince = (d: Date | null) => (d ? Math.floor((Date.now() - d.getTime()) / 60_000) : null);

    const failedWhere: Prisma.OrderWhereInput = {
      OR: [
        { status: { in: ['FAILED', 'PARTIALLY_COMPLETED'] } },
        { status: { in: ['PAID', 'PROCESSING'] }, items: { some: { status: 'FAILED' } } },
      ],
    };
    // بند بقي عند المورّد طويلًا (مرجع غير مؤكد، أو عامل توقف، أو استعلام يفشل دائمًا):
    // لا يحسمه الاستعلام الدوري، فيحسمه المالك مع المورّد
    const stuckWhere: Prisma.OrderItemWhereInput = {
      status: 'PROCESSING',
      updatedAt: { lt: new Date(Date.now() - STUCK_SUPPLIER_MINUTES * 60_000) },
      // والطلب المسترجَع أيضًا: استرجاعٌ عبر البوابة سُوّي والبند ما زال عند المورّد يحسمه المالك معه
      order: { is: { status: { in: [...DELIVERABLE, 'REFUNDED'] } } },
    };
    const lateWhere: Prisma.OrderWhereInput = {
      status: { in: ['PAID', 'PROCESSING'] },
      paidAt: { lt: late },
      // طلب فيه بند فاشل أو معلّق عند المورّد له قائمته، فلا يُعدّ هنا مرتين
      items: { none: { OR: [{ status: 'FAILED' }, { status: 'PROCESSING', updatedAt: stuckWhere.updatedAt }] } },
    };
    // تحويلات قيد المراجعة بالشرط المشترك (transfer-review.ts): أبلغ عنها الزبون، أو أرفق إيصالها
    // وما زالت INITIATED لم يُرسل مرجعها؛ كلاهما مال ربما خرج وينتظر قرار المالك
    const reviewing = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT p."id" FROM "payments" p WHERE ${TRANSFER_UNDER_REVIEW_SQL} AND p."updatedAt" < ${late}`;
    const transferWhere: Prisma.PaymentWhereInput = { id: { in: reviewing.map((r) => r.id) } };
    // Payments taken twice: the ones the payment service turned away, and any order that
    // was settled more than once before that guard existed (all but its first payment,
    // unless already refunded).
    const settled: PaymentStatus[] = ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'];
    const twice = await this.prisma.payment.groupBy({
      by: ['orderId'],
      where: { status: { in: settled } },
      having: { orderId: { _count: { gt: 1 } } },
    });
    const extra: string[] = [];
    if (twice.length) {
      const seen = new Set<string>();
      const rows = await this.prisma.payment.findMany({
        where: { orderId: { in: twice.map((t) => t.orderId) }, status: { in: settled } },
        select: { id: true, orderId: true, status: true },
        orderBy: { createdAt: 'asc' },
      });
      for (const p of rows) {
        if (!seen.has(p.orderId)) seen.add(p.orderId);
        else if (p.status !== 'REFUNDED') extra.push(p.id);
      }
    }
    const duplicateWhere: Prisma.PaymentWhereInput = {
      OR: [{ failureCode: 'duplicate_payment', status: 'FAILED' }, ...(extra.length ? [{ id: { in: extra } }] : [])],
    };

    // طلبات شحن المحفظة قيد المراجعة: المال ربما وصل والزبون ينتظر رصيده
    const topupWhere: Prisma.WalletTopupWhereInput = { status: 'UNDER_REVIEW', updatedAt: { lt: late } };
    const [failed, failedCount, lateOrders, lateCount, transfers, transferCount, duplicates, duplicateCount, stuck, stuckCount, topups, topupCount] = await Promise.all([
      this.prisma.order.findMany({ where: failedWhere, select: { ...orderSelect, items: { where: { status: 'FAILED' }, select: { lastError: true }, take: 1 } }, orderBy: { paidAt: 'asc' }, take: 20 }),
      this.prisma.order.count({ where: failedWhere }),
      this.prisma.order.findMany({ where: lateWhere, select: orderSelect, orderBy: { paidAt: 'asc' }, take: 20 }),
      this.prisma.order.count({ where: lateWhere }),
      this.prisma.payment.findMany({
        where: transferWhere,
        select: { id: true, status: true, amount: true, currency: true, updatedAt: true, order: { select: orderSelect } },
        orderBy: { updatedAt: 'asc' },
        take: 20,
      }),
      this.prisma.payment.count({ where: transferWhere }),
      this.prisma.payment.findMany({
        where: duplicateWhere,
        select: { id: true, gateway: true, amount: true, currency: true, createdAt: true, order: { select: orderSelect } },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.prisma.payment.count({ where: duplicateWhere }),
      this.prisma.orderItem.findMany({
        where: stuckWhere,
        select: {
          id: true, productNameAr: true, updatedAt: true,
          order: { select: orderSelect },
          // الطلب المفتوح أولًا، وإلا آخر سطر
          providerCalls: {
            orderBy: [{ openOrder: 'desc' }, { createdAt: 'desc' }],
            take: 1,
            select: { responseBody: true, openOrder: true, provider: { select: { name: true } } },
          },
        },
        orderBy: { updatedAt: 'asc' },
        take: 20,
      }),
      this.prisma.orderItem.count({ where: stuckWhere }),
      this.prisma.walletTopup.findMany({
        where: topupWhere,
        select: {
          id: true, number: true, amount: true, currency: true, accountMethod: true, submittedAt: true, updatedAt: true,
          user: { select: { fullName: true, phone: true } },
        },
        orderBy: { updatedAt: 'asc' },
        take: 20,
      }),
      this.prisma.walletTopup.count({ where: topupWhere }),
    ]);

    return {
      lateMinutes,
      total: failedCount + lateCount + transferCount + duplicateCount + stuckCount + topupCount,
      failed: {
        count: failedCount,
        items: failed.map(({ items, ...o }) => ({ ...o, minutes: minutesSince(o.paidAt), error: items[0]?.lastError ?? null })),
      },
      lateDelivery: { count: lateCount, items: lateOrders.map((o) => ({ ...o, minutes: minutesSince(o.paidAt) })) },
      waitingTransfers: {
        count: transferCount,
        items: transfers.map((p) => ({
          paymentId: p.id, amount: p.amount, currency: p.currency, minutes: minutesSince(p.updatedAt), order: p.order,
          // «إيصال مرفوع دون مرجع»
          awaitingReference: p.status === 'INITIATED',
        })),
      },
      duplicatePayments: {
        count: duplicateCount,
        items: duplicates.map((p) => ({ paymentId: p.id, gateway: p.gateway, amount: p.amount, currency: p.currency, createdAt: p.createdAt, order: p.order })),
      },
      stuckSupplier: {
        count: stuckCount,
        items: stuck.map((i) => {
          const call = i.providerCalls[0];
          const ref = (call?.responseBody as { order_id?: unknown } | null | undefined)?.order_id;
          return {
            itemId: i.id,
            productNameAr: i.productNameAr,
            minutes: minutesSince(i.updatedAt),
            // أُرسل الطلب ولم يُعرف هل نفّذه المورّد (أو كُتبت نية الشراء ولم يصل ردّ)
            unconfirmed: (typeof ref === 'string' && ref.startsWith(UNCONFIRMED_REF_PREFIX)) || (!!call?.openOrder && ref === undefined),
            provider: call?.provider?.name ?? null,
            order: i.order,
          };
        }),
      },
      walletTopups: {
        count: topupCount,
        items: topups.map((t) => ({
          id: t.id, number: t.number, amount: t.amount, currency: t.currency, method: t.accountMethod,
          minutes: minutesSince(t.submittedAt ?? t.updatedAt), user: t.user,
        })),
      },
    };
  }

  /** Never leak raw code values or decrypted inputs in list/detail payloads. */
  private present<T extends PresentableOrder>(order: T, maskSensitive: boolean) {
    return {
      ...order,
      items: order.items.map((item) => ({
        ...item,
        inputs: item.inputs.map((i) => ({
          fieldKey: i.fieldKey,
          fieldLabel: i.fieldLabel,
          value: i.isSensitive ? '••••' : i.value,
        })),
        results: item.results.map((r) => ({
          id: r.id,
          resultType: r.resultType,
          hasValue: true,
          revealed: !!r.viewedAt,
          deliveredAt: r.deliveredAt,
          ...(maskSensitive ? {} : { providerRef: r.providerRef }),
        })),
      })),
    };
  }
}

/** Order columns only staff may read; the customer's API never carries them. */
const STAFF_ONLY_ORDER_FIELDS = ['adminNote', 'idempotencyKey', 'ipAddress', 'userAgent', 'fxRateId', 'quoteId', 'version', 'agentId', 'fxMarkup', 'wholesaleMinMarginPercent'] as const;
/** Order line columns only staff may read: what it cost us and how it was routed. */
const STAFF_ONLY_ITEM_FIELDS = ['unitCost', 'plannedProviderId', 'fulfilledByProviderId', 'attemptCount', 'lastError', 'version', 'claimedAt', 'deferredRefundId'] as const;

/** 409: أُرسل إلى المورّد للتو وربما ما زال يجيب، فلا يُغلق طلبه بعد. */
function tooRecent() {
  return new ConflictException({
    message: `أُرسل هذا البند إلى المورّد منذ أقل من ${CLOSE_SUPPLIER_MIN_MINUTES} دقائق وربما ما زال يجيب؛ انتظر قليلًا ثم أعد المحاولة`,
    error: 'ITEM_TOO_RECENT',
  });
}

function omit<T extends object>(row: T, keys: readonly string[]): T {
  const out = { ...row } as Record<string, unknown>;
  for (const k of keys) delete out[k];
  return out as T;
}

export function forCustomer<T extends object>(order: T): T {
  return omit(order, STAFF_ONLY_ORDER_FIELDS);
}

export function itemForCustomer<T extends object>(item: T): T {
  return omit(item, STAFF_ONLY_ITEM_FIELDS);
}
