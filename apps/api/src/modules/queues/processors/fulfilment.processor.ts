import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { ProviderEngine } from '../../providers/provider-engine.service';
import { OrdersService } from '../../orders/orders.service';
import { JOBS, QUEUES } from '../queue.constants';
import { TracingService } from '../../../common/tracing/tracing.service';
import { RequestContextStore } from '../../../common/context/request-context';

/**
 * Every handler here is idempotent. BullMQ guarantees at-least-once delivery,
 * so a retry after a worker timeout will re-run work that may already have
 * succeeded — the engine's conditional claim makes that harmless.
 *
 * Concurrency is deliberately modest: each job may spend real money, and
 * providers rate-limit.
 */
/** ننتظر 20 ثانية بعد قبول المورّد قبل أول سؤال، ونتوقف بعد 3 أيام، و50 بندًا في كل دورة. */
const POLL_AFTER_MS = 20_000;
const POLL_FOR_MS = 3 * 24 * 3_600_000;
const POLL_BATCH = 50;

@Processor(QUEUES.FULFILMENT, { concurrency: 5 })
export class FulfilmentProcessor extends WorkerHost {
  private readonly logger = new Logger(FulfilmentProcessor.name);

  constructor(
    private prisma: PrismaService,
    private engine: ProviderEngine,
    private orders: OrdersService,
    private tracing: TracingService,
  ) {
    super();
  }

  async process(job: Job) {
    // Establish request context inside the worker so log lines from this job
    // carry the same correlation id as the HTTP request that caused it.
    return RequestContextStore.run(
      { correlationId: this.tracing.traceId() ?? String(job.id), jobId: String(job.id) },
      () =>
        this.tracing.withSpan(
          `fulfilment.${job.name}`,
          { 'patron.job_id': String(job.id), 'patron.attempt': job.attemptsMade + 1 },
          async () => {
            switch (job.name) {
              case JOBS.FULFIL_ORDER:
                return this.fulfilOrder(job.data.orderId);
              case JOBS.FULFIL_ITEM:
                return this.fulfilItem(job.data.orderItemId, job.data.providerId);
              case JOBS.POLL_ITEM:
                return this.pollItem(job.data.orderItemId);
              case JOBS.POLL_PENDING:
                return this.pollPending();
              default:
                throw new Error(`Unknown job "${job.name}"`);
            }
          },
        ),
    );
  }

  private async fulfilOrder(orderId: string) {
    // Codes the owner stocked in advance go out first, the moment the order is paid.
    const fromStock = await this.orders.deliverFromStock(orderId);

    const order = await this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: { select: { id: true, status: true, product: { select: { delivery: true } } } } },
    });

    // Only fulfil paid orders. A refunded or cancelled order that had a job
    // queued before the state changed must not be delivered.
    if (fromStock > 0 && order.status === 'COMPLETED') return { fromStock, processed: 0 }; // all from stock
    if (!['PAID', 'PROCESSING'].includes(order.status)) {
      this.logger.warn(`Skipping fulfilment for order ${orderId} in status ${order.status}`);
      return { skipped: order.status };
    }

    // MANUAL and code-stock items that stock could not cover wait for staff
    // (OrdersService.deliverManually, or "deliver from stock" once codes are
    // added); a provider attempt would only mark them FAILED with "no provider".
    const pending = order.items.filter(
      (i) => ['PENDING', 'FAILED'].includes(i.status) && i.product?.delivery === 'AUTO_PROVIDER',
    );
    for (const item of pending) {
      await this.engine.fulfilItem(item.id).catch((err) =>
        this.logger.error(`Item ${item.id} failed: ${(err as Error).message}`),
      );
    }

    await this.orders.syncStatus(orderId);
    return { fromStock, processed: pending.length };
  }

  private async fulfilItem(orderItemId: string, providerId?: string) {
    const result = await this.engine.fulfilItem(orderItemId, providerId);
    const item = await this.prisma.orderItem.findUniqueOrThrow({
      where: { id: orderItemId },
      select: { orderId: true },
    });
    await this.orders.syncStatus(item.orderId);
    return result;
  }

  /**
   * طلبات المورّد غير الفورية (مثل نجوم تيليجرام) يقبلها ثم يسلّمها بعد دقائق.
   * بدون هذا المسح كان البند يبقى «قيد المعالجة» إلى الأبد. السؤال قراءة فقط
   * عند المورّد، والتسليم شرطي (البند ما زال PROCESSING) فلا يُسلَّم مرتين.
   */
  private async pollPending(now = new Date()) {
    const items = await this.prisma.orderItem.findMany({
      where: {
        status: 'PROCESSING',
        fulfilledByProviderId: { not: null },
        // مهلة قصيرة بعد القبول، ولا نسأل إلى الأبد عن بند قديم جدًا
        updatedAt: { lt: new Date(now.getTime() - POLL_AFTER_MS), gt: new Date(now.getTime() - POLL_FOR_MS) },
        order: { is: { status: { in: ['PAID', 'PROCESSING', 'PARTIALLY_COMPLETED', 'FAILED'] } } },
      },
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take: POLL_BATCH,
    });

    const counts = { checked: items.length, delivered: 0, failed: 0 };
    for (const { id } of items) {
      try {
        const result = await this.pollItem(id);
        if (result.status === 'DELIVERED') counts.delivered++;
        if (result.status === 'FAILED') counts.failed++;
      } catch (err) {
        // بند واحد متعثّر لا يوقف الباقي
        this.logger.error(`Polling item ${id} failed: ${(err as Error).message}`);
      }
    }
    return counts;
  }

  private async pollItem(orderItemId: string) {
    const result = await this.engine.pollItem(orderItemId);
    const item = await this.prisma.orderItem.findUniqueOrThrow({
      where: { id: orderItemId },
      select: { orderId: true },
    });
    await this.orders.syncStatus(item.orderId);
    return result;
  }
}
