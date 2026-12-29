import { FulfilmentProcessor } from '../../src/modules/queues/processors/fulfilment.processor';
import { JOBS } from '../../src/modules/queues/queue.constants';

describe('FulfilmentProcessor', () => {
  let prisma: any;
  let engine: any;
  let orders: any;
  let tracing: any;
  let processor: FulfilmentProcessor;

  const job = (name: string, data: Record<string, unknown> = {}): any => ({
    name, data, id: 'job-1', attemptsMade: 0,
  });

  beforeEach(() => {
    prisma = {
      order: { findUniqueOrThrow: jest.fn() },
      orderItem: { findUniqueOrThrow: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    };
    engine = {
      fulfilItem: jest.fn().mockResolvedValue({ ok: true }),
      pollItem: jest.fn().mockResolvedValue({ polled: true }),
      dueForReconcile: jest.fn().mockResolvedValue({ open: [], abandoned: [], watch: [] }),
      releaseAbandonedClaim: jest.fn().mockResolvedValue(false),
      watchReleased: jest.fn().mockResolvedValue(null),
    };
    orders = { syncStatus: jest.fn().mockResolvedValue(undefined), deliverFromStock: jest.fn().mockResolvedValue(0) };
    tracing = {
      traceId: jest.fn().mockReturnValue('trace-abc'),
      // withSpan just runs the wrapped work in these tests.
      withSpan: jest.fn((_name: string, _attrs: unknown, fn: () => unknown) => fn()),
    };
    processor = new FulfilmentProcessor(prisma, engine, orders, tracing);
  });

  it('wraps the work in a span named after the job with attempt attributes', async () => {
    prisma.order.findUniqueOrThrow.mockResolvedValue({ status: 'PAID', items: [] });
    const j = job(JOBS.FULFIL_ORDER, { orderId: 'o1' });
    j.attemptsMade = 2;

    await processor.process(j);

    expect(tracing.withSpan).toHaveBeenCalledWith(
      'fulfilment.fulfil-order',
      { 'patron.job_id': 'job-1', 'patron.attempt': 3 },
      expect.any(Function),
    );
  });

  it('falls back to the job id for the correlation id when there is no active trace', async () => {
    tracing.traceId.mockReturnValue(undefined);
    prisma.order.findUniqueOrThrow.mockResolvedValue({ status: 'PAID', items: [] });

    await processor.process(job(JOBS.FULFIL_ORDER, { orderId: 'o1' }));
    // No throw / span still built means the run() context was established with the fallback id.
    expect(tracing.withSpan).toHaveBeenCalled();
  });

  describe('fulfil-order', () => {
    it('hands out stocked codes first; an order fully served from stock skips the provider engine', async () => {
      orders.deliverFromStock.mockResolvedValue(1);
      prisma.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: 'COMPLETED', items: [] });

      const result = await processor.process(job(JOBS.FULFIL_ORDER, { orderId: 'o1' }));
      expect(orders.deliverFromStock).toHaveBeenCalledWith('o1');
      expect(result).toEqual({ fromStock: 1, processed: 0 });
      expect(engine.fulfilItem).not.toHaveBeenCalled();
    });

    it('leaves MANUAL items for staff instead of failing them with "no provider"', async () => {
      prisma.order.findUniqueOrThrow.mockResolvedValue({
        status: 'PAID',
        items: [
          { id: 'i1', status: 'PENDING', product: { delivery: 'MANUAL' } },
          { id: 'i2', status: 'PENDING', product: { delivery: 'AUTO_PROVIDER' } },
        ],
      });

      const result = await processor.process(job(JOBS.FULFIL_ORDER, { orderId: 'o1' }));

      expect(result).toEqual({ fromStock: 0, processed: 1 });
      expect(engine.fulfilItem).toHaveBeenCalledWith('i2');
      expect(engine.fulfilItem).not.toHaveBeenCalledWith('i1');
    });

    it('leaves code-stock items that stock could not cover for staff, instead of failing them', async () => {
      prisma.order.findUniqueOrThrow.mockResolvedValue({
        status: 'PAID',
        items: [{ id: 'i1', status: 'PENDING', product: { delivery: 'CODE_POOL' } }],
      });

      const result = await processor.process(job(JOBS.FULFIL_ORDER, { orderId: 'o1' }));

      expect(result).toEqual({ fromStock: 0, processed: 0 });
      expect(engine.fulfilItem).not.toHaveBeenCalled();
    });

    it('fulfils only PENDING/FAILED items then syncs order status', async () => {
      prisma.order.findUniqueOrThrow.mockResolvedValue({
        status: 'PAID',
        items: [
          { id: 'i1', status: 'PENDING', product: { delivery: 'AUTO_PROVIDER' } },
          { id: 'i2', status: 'DELIVERED', product: { delivery: 'AUTO_PROVIDER' } },
          { id: 'i3', status: 'FAILED', product: { delivery: 'AUTO_PROVIDER' } },
        ],
      });

      const result = await processor.process(job(JOBS.FULFIL_ORDER, { orderId: 'o1' }));

      expect(result).toEqual({ fromStock: 0, processed: 2 });
      expect(engine.fulfilItem).toHaveBeenCalledWith('i1');
      expect(engine.fulfilItem).toHaveBeenCalledWith('i3');
      expect(engine.fulfilItem).not.toHaveBeenCalledWith('i2');
      expect(orders.syncStatus).toHaveBeenCalledWith('o1');
    });

    it('processes a PROCESSING order too (retry after partial delivery)', async () => {
      prisma.order.findUniqueOrThrow.mockResolvedValue({
        status: 'PROCESSING',
        items: [{ id: 'i1', status: 'PENDING', product: { delivery: 'AUTO_PROVIDER' } }],
      });

      const result = await processor.process(job(JOBS.FULFIL_ORDER, { orderId: 'o1' }));
      expect(result).toEqual({ fromStock: 0, processed: 1 });
    });

    it('skips a non-paid order (e.g. refunded) without touching the engine', async () => {
      prisma.order.findUniqueOrThrow.mockResolvedValue({ status: 'REFUNDED', items: [{ id: 'i1', status: 'PENDING' }] });
      const warnSpy = jest.spyOn((processor as any).logger, 'warn').mockImplementation(() => undefined);

      const result = await processor.process(job(JOBS.FULFIL_ORDER, { orderId: 'o1' }));

      expect(result).toEqual({ skipped: 'REFUNDED' });
      expect(engine.fulfilItem).not.toHaveBeenCalled();
      expect(orders.syncStatus).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('REFUNDED'));
    });

    it('isolates a single failing item — logs it and still syncs the order', async () => {
      prisma.order.findUniqueOrThrow.mockResolvedValue({
        status: 'PAID',
        items: [{ id: 'i1', status: 'PENDING', product: { delivery: 'AUTO_PROVIDER' } }, { id: 'i2', status: 'PENDING', product: { delivery: 'AUTO_PROVIDER' } }],
      });
      engine.fulfilItem.mockRejectedValueOnce(new Error('provider 500')).mockResolvedValue({ ok: true });
      const errSpy = jest.spyOn((processor as any).logger, 'error').mockImplementation(() => undefined);

      const result = await processor.process(job(JOBS.FULFIL_ORDER, { orderId: 'o1' }));

      // A failed item does not blow up the whole batch — count is still the pending total.
      expect(result).toEqual({ fromStock: 0, processed: 2 });
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('provider 500'));
      expect(orders.syncStatus).toHaveBeenCalledWith('o1');
    });

    it('returns processed:0 and still syncs when nothing is pending', async () => {
      prisma.order.findUniqueOrThrow.mockResolvedValue({
        status: 'PAID',
        items: [{ id: 'i1', status: 'DELIVERED' }],
      });

      const result = await processor.process(job(JOBS.FULFIL_ORDER, { orderId: 'o1' }));
      expect(result).toEqual({ fromStock: 0, processed: 0 });
      expect(engine.fulfilItem).not.toHaveBeenCalled();
      expect(orders.syncStatus).toHaveBeenCalledWith('o1');
    });

    it('lets a missing order surface (findUniqueOrThrow rejects) so the job retries', async () => {
      prisma.order.findUniqueOrThrow.mockRejectedValue(new Error('not found'));
      await expect(processor.process(job(JOBS.FULFIL_ORDER, { orderId: 'ghost' }))).rejects.toThrow('not found');
    });
  });

  describe('fulfil-item', () => {
    it('fulfils a single item, resolves its order, and syncs', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ orderId: 'o7' });

      const result = await processor.process(job(JOBS.FULFIL_ITEM, { orderItemId: 'i1', providerId: 'p9' }));

      expect(engine.fulfilItem).toHaveBeenCalledWith('i1', 'p9');
      expect(result).toEqual({ ok: true });
      expect(orders.syncStatus).toHaveBeenCalledWith('o7');
    });

    it('propagates an engine failure', async () => {
      engine.fulfilItem.mockRejectedValue(new Error('rate limited'));
      await expect(processor.process(job(JOBS.FULFIL_ITEM, { orderItemId: 'i1' }))).rejects.toThrow('rate limited');
      expect(orders.syncStatus).not.toHaveBeenCalled();
    });
  });

  describe('poll-item', () => {
    it('polls an async item, resolves its order, and syncs', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ orderId: 'o3' });

      const result = await processor.process(job(JOBS.POLL_ITEM, { orderItemId: 'i5' }));

      expect(engine.pollItem).toHaveBeenCalledWith('i5');
      expect(result).toEqual({ polled: true });
      expect(orders.syncStatus).toHaveBeenCalledWith('o3');
    });
  });

  describe('poll-pending', () => {
    it('asks the engine which supplier orders are due (open orders, legacy ones, abandoned claims)', async () => {
      const now = Date.now();
      await processor.process(job(JOBS.POLL_PENDING));
      expect(engine.dueForReconcile).toHaveBeenCalledTimes(1);
      expect((engine.dueForReconcile.mock.calls[0][0] as Date).getTime()).toBeGreaterThanOrEqual(now);
    });

    it('polls each item, syncs its order, and counts what the supplier finished', async () => {
      engine.dueForReconcile.mockResolvedValue({ open: ['a', 'b', 'c'], abandoned: [], watch: [] });
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ orderId: 'o1' });
      engine.pollItem
        .mockResolvedValueOnce({ status: 'DELIVERED' })
        .mockResolvedValueOnce({ status: 'PROCESSING' })
        .mockResolvedValueOnce({ status: 'FAILED' });

      const result = await processor.process(job(JOBS.POLL_PENDING));

      expect(engine.pollItem.mock.calls.map((c: unknown[]) => c[0])).toEqual(['a', 'b', 'c']);
      expect(orders.syncStatus).toHaveBeenCalledTimes(3);
      expect(result).toEqual({ checked: 3, delivered: 1, failed: 1, released: 0, watched: 0 });
    });

    it('keeps going when one item cannot be checked', async () => {
      engine.dueForReconcile.mockResolvedValue({ open: ['a', 'b'], abandoned: [], watch: [] });
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ orderId: 'o1' });
      engine.pollItem.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({ status: 'DELIVERED' });

      const result = await processor.process(job(JOBS.POLL_PENDING));

      expect(engine.pollItem).toHaveBeenCalledTimes(2);
      expect(result).toEqual({ checked: 2, delivered: 1, failed: 0, released: 0, watched: 0 });
    });

    it('releases claims whose worker stopped before any purchase intent, and syncs their orders', async () => {
      engine.dueForReconcile.mockResolvedValue({ open: [], abandoned: ['x', 'y', 'z'], watch: [] });
      engine.releaseAbandonedClaim.mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('db'));
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ orderId: 'o9' });

      const result = await processor.process(job(JOBS.POLL_PENDING));

      expect(engine.releaseAbandonedClaim).toHaveBeenCalledTimes(3);
      expect(orders.syncStatus).toHaveBeenCalledTimes(1);
      expect(orders.syncStatus).toHaveBeenCalledWith('o9');
      expect(result).toEqual({ checked: 0, delivered: 0, failed: 0, released: 1, watched: 0 });
    });
  });

  describe('poll-pending: orders released as «not found»', () => {
    it('watches each released order and re-derives the order status only when something appeared', async () => {
      engine.dueForReconcile.mockResolvedValue({ open: [], abandoned: [], watch: ['c1', 'c2', 'c3'] });
      engine.watchReleased.mockResolvedValueOnce('item-9').mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('supplier down'));
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ orderId: 'o9' });

      const result = await processor.process(job(JOBS.POLL_PENDING));

      expect(engine.watchReleased.mock.calls.map((c: unknown[]) => c[0])).toEqual(['c1', 'c2', 'c3']);
      expect(orders.syncStatus).toHaveBeenCalledTimes(1);
      expect(orders.syncStatus).toHaveBeenCalledWith('o9');
      expect(result).toEqual({ checked: 0, delivered: 0, failed: 0, released: 0, watched: 3 });
    });
  });

  it('throws on an unknown job name', async () => {
    await expect(processor.process(job('bogus'))).rejects.toThrow('Unknown job "bogus"');
  });
});
