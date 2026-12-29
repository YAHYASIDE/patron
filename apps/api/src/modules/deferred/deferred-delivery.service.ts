import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma, RefundStatus } from '@prisma/client';
import { randomUUID } from 'crypto';

import { PrismaService } from '../../common/prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { DeferredSettingsService } from '../catalog/deferred-settings.service';
import { DEFERRED_REFUND_REASON } from '../catalog/deferred';
import { OrdersService } from '../orders/orders.service';
import { DEFERRABLE_GATEWAYS, ProviderEngine } from '../providers/provider-engine.service';
import { AWAITING_WHERE, DeferredAwaitingService, staffRefundOrders } from '../providers/deferred-awaiting.service';
import { RefundsService } from '../refunds/refunds.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';

/** قفل الدورة (عقد إيجار في system_settings): دورتان متزامنتان لا تعملان معًا. الصحة لا تعتمد عليه. */
const LEASE_KEY = 'orders.deferred_sweep_lease';
const LEASE_MS = 5 * 60_000;

/** رفض من داخل معاملة الاسترجاع: البند لم يعد مؤهلًا (سُلّم، أُرسل إلى مورّد، أو استُرجع قبلُ). يُلغي الاسترجاع معه. */
class NotEligible extends Error {
  constructor(readonly why: string) {
    super(why);
  }
}

export type RefundOutcome = 'refunded' | 'skipped' | 'error';

/**
 * التسليم المؤجَّل بعد الدفع (قرار المالك، 19 ديسمبر 2026). كل دقيقة:
 * (أ) بند بانتظار الرصيد صار لمنتجه مورّد مموّل → الشراء العادي (fulfilItem بكل حراسه ومفاتيح عدم التكرار والبدائل)؛
 * (ب) بند انتهت مهلته ولم يُرسل إلى أي مورّد → يعود ثمنه إلى محفظة الزبون عبر خدمة الاسترجاع، مرة واحدة فقط.
 *
 * ضمان المرة الواحدة: الاسترجاع يُنشأ داخل معاملة طلبه نفسها وتحت قفل الطلب، ومعه يُعلَّم البند (deferredRefundId فريد،
 * والحالة CANCELLED) بتحديث شرطي على PENDING بلا استرجاع سابق ولا استدعاء شراء عند أي مورّد؛ إن لم يطابق يُلغى الاسترجاع.
 * التنفيذ (process) يقلب REQUESTED → PROCESSED شرطيًا فيُقيَّد المال في المحفظة مرة واحدة. دورة توقفت في المنتصف تُكملها
 * التالية من الاسترجاع المعلّق. حجز المحرّك للشراء يأخذ القفل نفسه ويستثني البند المعلَّم، فلا شراء بعد الاسترجاع.
 */
@Injectable()
export class DeferredDeliveryService {
  private readonly logger = new Logger(DeferredDeliveryService.name);

  constructor(
    private prisma: PrismaService,
    private engine: ProviderEngine,
    private refunds: RefundsService,
    private orders: OrdersService,
    private awaiting: DeferredAwaitingService,
    private settings: DeferredSettingsService,
    private audit: AuditService,
    @Optional() private staff?: StaffNotificationsService,
  ) {}

  /** الدورة الدقيقية. تعيد عدّاد ما حدث. */
  async sweep(now = new Date()) {
    const token = await this.acquireLease(now);
    if (!token) return { skipped: 'locked' as const };
    const counts = { delivered: 0, refunded: 0, waiting: 0, resumed: 0, errors: 0 };
    try {
      // استرجاعات بدأت ولم تكتمل (توقف في المنتصف): تُكمل أولًا
      counts.resumed = await this.resumeRefunds();

      for (const batch of await this.awaiting.batches(now.getTime())) {
        for (const item of batch.items) {
          try {
            // استرجاع يدوي في الطلب: لا تسليم ولا استرجاع آلي (قد يكون ثمنه أُعيد)، يتولاه الموظف
            if (item.staffRefund) {
              counts.waiting++;
              await this.handToStaff(item.id, item.orderId, item.orderNumber, item.productNameAr);
              continue;
            }
            // كفى الرصيد: يُسلَّم ولو مرّ الموعد بقليل (الزبون يريد المنتج)؛ وإلا بعد الموعد يُسترجع
            if (item.fundedNow) {
              const r = await this.deliver(item.id);
              if (r.status === 'DELIVERED' || r.status === 'PROCESSING') counts.delivered++;
              else counts.waiting++;
            } else if (item.deadline && item.deadline.getTime() <= now.getTime()) {
              const r = await this.refundItem(item.id, { actorId: null, force: false, now });
              if (r === 'refunded') counts.refunded++;
              if (r === 'error') counts.errors++;
            } else {
              counts.waiting++;
            }
          } catch (err) {
            counts.errors++;
            this.logger.error(`deferred item ${item.id}: ${(err as Error).message}`);
          }
        }
      }
      await this.awaiting.resolveCleared(await this.awaiting.batches(now.getTime()));
      return counts;
    } finally {
      await this.releaseLease(token);
    }
  }

  /** للوحة المالك: الإعداد، والحمل المفتوح، والدفعات لكل مورّد مع بنودها والمبلغ الناقص. */
  async overview() {
    const [settings, load, batches] = await Promise.all([this.settings.settings(), this.settings.load(), this.awaiting.batches()]);
    return { settings, load, batches, now: new Date().toISOString() };
  }

  balanceFailures() { return this.awaiting.balanceFailures(); }

  /** «سلّم الآن»: فقط لبند ينتظر الرصيد وله الآن مورّد مموّل (المحرّك يعيد فحص الرصيد ولا يسأل أي مورّد إن لم يكفِ). */
  async deliverNow(itemId: string, actorId: string) {
    const item = await this.awaitingItem(itemId);
    await this.assertNoStaffRefund(item.orderId);
    await this.audit.recordAsync({ actorId, action: 'orders.deferred_deliver_now', entityType: 'OrderItem', entityId: itemId, after: { orderId: item.orderId } });
    const result = await this.deliver(itemId);
    if (result.error === 'awaiting_balance') {
      throw new BadRequestException({
        error: 'SUPPLIER_NOT_FUNDED',
        message: 'لا يكفي رصيد أي مورّد لهذا البند بعد؛ اشحن رصيد المورّد أولًا ثم اضغط «سلّم الآن»',
      });
    }
    return { ...result, orderId: item.orderId };
  }

  /** «استرجع الآن إلى المحفظة»: قبل انتهاء المهلة، بقرار الموظف (يُسجَّل باسمه). */
  async refundNow(itemId: string, actorId: string) {
    const item = await this.awaitingItem(itemId);
    await this.assertNoStaffRefund(item.orderId);
    const outcome = await this.refundItem(itemId, { actorId, force: true });
    if (outcome !== 'refunded') {
      throw new BadRequestException({
        error: 'ITEM_NOT_REFUNDABLE',
        message: 'لم يعد هذا البند بانتظار الرصيد (سُلّم أو أُرسل إلى مورّد أو استُرجع)؛ حدّث الصفحة',
      });
    }
    return { status: 'REFUNDED', orderId: item.orderId };
  }

  /**
   * يعيد ثمن بند منتظر إلى محفظة الزبون، مرة واحدة. `force` = قبل الموعد (زر الموظف). لا يرمي لعدم الأهلية: يعيد
   * 'skipped'. خطأ آخر (مبلغ لا يُسترجع…) يُسجَّل ويُنبَّه المالك مرة واحدة ويعيد 'error'.
   */
  async refundItem(itemId: string, opts: { actorId: string | null; force: boolean; now?: Date }): Promise<RefundOutcome> {
    const now = opts.now ?? new Date();
    const item = await this.prisma.orderItem.findFirst({
      where: { id: itemId, ...AWAITING_WHERE },
      select: {
        id: true, orderId: true, lineTotal: true, deferredDeadline: true, productNameAr: true,
        order: {
          select: {
            total: true, subtotal: true, currency: true, orderNumber: true, items: { select: { id: true, status: true } },
            payments: { where: { status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } }, select: { gateway: true } },
          },
        },
      },
    });
    if (!item) return 'skipped';
    if (!opts.force && (!item.deferredDeadline || item.deferredDeadline > now)) return 'skipped';
    // إلى المحفظة فقط لما دُفع من المحفظة أو بالتحويل (لا يتحوّل مال بطاقة رصيدًا في المتجر)
    const gateway = item.order.payments[0]?.gateway;
    if (!gateway || !DEFERRABLE_GATEWAYS.includes(gateway)) return 'skipped';

    const amount = await this.amountFor(item);
    try {
      await this.refunds.request(item.orderId, amount, DEFERRED_REFUND_REASON, opts.actorId, true, async (tx, refundId) => {
        // تحت قفل الطلب، في معاملة الاسترجاع نفسها: لا استرجاع لبند ذهب طلب شرائه إلى مورّد (ولو غير مؤكد)
        const sent = await tx.providerCall.count({ where: { orderItemId: item.id, endpoint: 'fulfil' } });
        if (sent) throw new NotEligible('sent_to_supplier');
        // استرجاع من موظف في الطلب (غير مرفوض، ومنه طلبه الذي أُنشئ للتو في معاملة أخرى): لا استرجاع آلي فوقه
        if ((await staffRefundOrders(tx, [item.orderId], refundId)).size) throw new NotEligible('staff_refund');
        const { count } = await tx.orderItem.updateMany({
          where: {
            id: item.id, status: 'PENDING', deferredRefundId: null, awaitingBalanceAt: { not: null },
            ...(!opts.force && { deferredDeadline: { lte: now } }),
          },
          data: { status: 'CANCELLED', deferredRefundId: refundId, lastError: 'deferred_timeout: refunded to the wallet' },
        });
        if (count === 0) throw new NotEligible('not_awaiting');
      });
    } catch (err) {
      if (err instanceof NotEligible) return 'skipped';
      // خاسر السباق: سبقه استرجاع آخر استنفد ما بقي من الطلب، فلا شيء يُعاد (ليس عطلًا يستحق تنبيهًا)
      if (/Refund amount must be positive/.test((err as Error).message)) return 'skipped';
      this.logger.error(`deferred refund for item ${item.id} failed: ${(err as Error).message}`);
      await this.staff?.notify({
        type: 'deferred.refund_failed',
        priority: 'HIGH',
        title: `تعذّر الاسترجاع التلقائي لبند في الطلب ${item.order.orderNumber}`,
        body: `انتهت مهلة «${item.productNameAr}» ولم نستطع إعادة ثمنه إلى المحفظة تلقائيًا (${(err as Error).message}). راجع الطلب واسترجع يدويًا.`,
        link: `/orders/${item.orderId}`,
        entityType: 'OrderItem',
        entityId: item.id,
        dedupeKey: `deferred.refund_failed:${item.id}`,
      });
      return 'error';
    }
    await this.finishRefund(item.id);
    return 'refunded';
  }

  /** ينفّذ الاسترجاع المرتبط بالبند (إن لم يُنفَّذ) ويعيد احتساب حالة الطلب ويُعلم المالك. آمن للتكرار. */
  private async finishRefund(itemId: string) {
    const item = await this.prisma.orderItem.findUniqueOrThrow({
      where: { id: itemId },
      select: { orderId: true, deferredRefundId: true, productNameAr: true, order: { select: { orderNumber: true } } },
    });
    if (!item.deferredRefundId) return;
    const refund = await this.prisma.refund.findUniqueOrThrow({ where: { id: item.deferredRefundId } });
    if (refund.status === RefundStatus.REQUESTED || refund.status === RefundStatus.APPROVED) {
      await this.refunds.process(refund.id, refund.requestedById);
    }
    await this.orders.syncStatus(item.orderId);
    await this.staff?.notify({
      type: 'deferred.refunded',
      priority: 'NORMAL',
      title: refund.automatic
        ? `استرجاع تلقائي إلى المحفظة: ${item.order.orderNumber}`
        : `استرجاع إلى المحفظة قبل الموعد: ${item.order.orderNumber}`,
      body: refund.automatic
        ? `لم يُشحن رصيد المورّد خلال المهلة، فأعدنا ${refund.amount.toString()} ${refund.currency} (ما دفعه الزبون لـ«${item.productNameAr}») إلى محفظته وأخبرناه.`
        : `أعاد موظف ${refund.amount.toString()} ${refund.currency} (ما دفعه الزبون لـ«${item.productNameAr}») إلى محفظته قبل انتهاء المهلة، وأخبرناه.`,
      link: `/orders/${item.orderId}`,
      entityType: 'OrderItem',
      entityId: itemId,
      dedupeKey: `deferred.refunded:${itemId}`,
    });
  }

  /** استرجاعات تلقائية أُنشئت ولم تُنفَّذ (توقفت دورة في المنتصف): تُكمل. */
  private async resumeRefunds() {
    const pending = await this.prisma.refund.findMany({
      where: { reason: DEFERRED_REFUND_REASON, status: { in: [RefundStatus.REQUESTED, RefundStatus.APPROVED] } },
      select: { id: true },
      take: 100,
    });
    let n = 0;
    for (const r of pending) {
      const item = await this.prisma.orderItem.findUnique({ where: { deferredRefundId: r.id }, select: { id: true } });
      if (!item) continue;
      try {
        await this.finishRefund(item.id);
        n++;
      } catch (err) {
        this.logger.error(`resuming deferred refund ${r.id} failed: ${(err as Error).message}`);
      }
    }
    return n;
  }

  /**
   * مبلغ البند: نصيبه من إجمالي الطلب بعد الخصم (سطره × الإجمالي ÷ المجموع)، مقرّبًا لأسفل بمنازل العملة. البند
   * الأخير المفتوح في الطلب يأخذ كل الباقي (undefined)، فيكتمل الاسترجاع ويصير الطلب «مسترجعًا» بلا فرق تقريب.
   */
  private async amountFor(item: {
    id: string; lineTotal: Prisma.Decimal;
    order: { total: Prisma.Decimal; subtotal: Prisma.Decimal; currency: string; items: Array<{ id: string; status: string }> };
  }): Promise<Prisma.Decimal | undefined> {
    const others = item.order.items.filter((i) => i.id !== item.id && !['CANCELLED', 'REFUNDED'].includes(i.status));
    if (others.length === 0) return undefined;
    const currency = await this.prisma.currency.findUnique({ where: { code: item.order.currency }, select: { decimals: true } });
    const share = item.order.subtotal.gt(0) ? item.lineTotal.mul(item.order.total).div(item.order.subtotal) : item.lineTotal;
    return share.toDecimalPlaces(currency?.decimals ?? 2, Prisma.Decimal.ROUND_DOWN);
  }

  /** بند في طلب فيه استرجاع يدوي: تنبيه واحد للموظف، ولا تسليم ولا استرجاع آلي. */
  private async handToStaff(itemId: string, orderId: string, orderNumber: string, name: string) {
    await this.staff?.notify({
      type: 'deferred.staff_refund',
      priority: 'HIGH',
      title: `بند مؤجَّل في طلب استُرجع منه يدويًا: ${orderNumber}`,
      body: `«${name}» ينتظر رصيد المورّد، لكن في الطلب استرجاع من موظف غير مربوط بالبند. لن يُسلَّم ولن يُسترجع آليًا حتى لا يُدفع مرتين: سلّمه يدويًا، أو استرجع ما بقي له من صفحة الطلب.`,
      link: `/orders/${orderId}`,
      entityType: 'OrderItem',
      entityId: itemId,
      dedupeKey: `deferred.staff_refund:${itemId}`,
    });
  }

  private async assertNoStaffRefund(orderId: string) {
    if ((await staffRefundOrders(this.prisma, [orderId])).size) {
      throw new BadRequestException({
        error: 'ORDER_HAS_STAFF_REFUND',
        message: 'في هذا الطلب استرجاع يدوي سابق؛ سلّم البند أو استرجعه من صفحة الطلب حتى لا يُدفع مرتين',
      });
    }
  }

  private async deliver(itemId: string) {
    const { orderId } = await this.prisma.orderItem.findUniqueOrThrow({ where: { id: itemId }, select: { orderId: true } });
    // طلب بقي «مدفوعًا» (لم تحتسب دورة الدفع حالته بعد التعليم): يصير «قيد التجهيز» أولًا، فالانتقال إلى «مكتمل» مشروع
    await this.orders.syncStatus(orderId);
    const result = await this.engine.fulfilItem(itemId);
    await this.orders.syncStatus(orderId);
    return result;
  }

  private async awaitingItem(itemId: string) {
    const item = await this.prisma.orderItem.findFirst({ where: { id: itemId, ...AWAITING_WHERE }, select: { id: true, orderId: true } });
    if (!item) {
      const exists = await this.prisma.orderItem.count({ where: { id: itemId } });
      if (!exists) throw new NotFoundException('البند غير موجود');
      throw new BadRequestException({
        error: 'ITEM_NOT_AWAITING',
        message: 'هذا البند لا ينتظر رصيد المورّد (سُلّم أو أُرسل إلى مورّد أو استُرجع)؛ حدّث الصفحة',
      });
    }
    return item;
  }

  /** عقد إيجار ذرّي: صف واحد، يُؤخذ إن انتهى سابقه. يعيد رمزه أو null. */
  private async acquireLease(now: Date): Promise<string | null> {
    const token = randomUUID();
    await this.prisma.$executeRaw`
      INSERT INTO system_settings (key, value, "group", description, "isPublic", "updatedAt")
      VALUES (${LEASE_KEY}, '{"until":0}'::jsonb, 'orders', 'قفل دورة التسليم المؤجَّل', false, now())
      ON CONFLICT (key) DO NOTHING`;
    const taken = await this.prisma.$executeRaw`
      UPDATE system_settings
      SET value = jsonb_build_object('until', ${now.getTime() + LEASE_MS}::bigint, 'by', ${token}::text), "updatedAt" = now()
      WHERE key = ${LEASE_KEY} AND COALESCE((value->>'until')::bigint, 0) < ${now.getTime()}::bigint`;
    return taken > 0 ? token : null;
  }

  private async releaseLease(token: string) {
    await this.prisma.$executeRaw`
      UPDATE system_settings SET value = '{"until":0}'::jsonb, "updatedAt" = now()
      WHERE key = ${LEASE_KEY} AND value->>'by' = ${token}`.catch(() => undefined);
  }
}
