import { NotFoundException } from '@nestjs/common';
import { Prisma, RefundStatus, WalletTxnType } from '@prisma/client';
import { RefundsService } from '../../src/modules/refunds/refunds.service';

describe('RefundsService', () => {
  let prisma: any;
  let wallet: any;
  let gateways: any;
  let gateway: any;
  let outbox: any;
  let service: RefundsService;
  let tx: any;

  const order = {
    id: 'ord1',
    userId: 'usr1',
    orderNumber: 'ORD-1000',
    total: new Prisma.Decimal('100'),
    currency: 'USD',
    fxRate: new Prisma.Decimal('2'),
    payments: [{ id: 'pay1', gateway: 'STRIPE', gatewayRef: 'pi_1' }],
    refunds: [],
    items: [{ status: 'DELIVERED' }],
  };

  beforeEach(() => {
    tx = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      refund: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: new Prisma.Decimal('100') } }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'ref1', status: 'PROCESSED' }),
      },
      payment: {
        update: jest.fn().mockResolvedValue({}),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ amount: new Prisma.Decimal('100'), refundedAmount: new Prisma.Decimal('0') }),
      },
      order: {
        update: jest.fn().mockResolvedValue({}),
        // حالة الطلب تحت القفل عند التنفيذ
        findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'COMPLETED', items: [{ status: 'DELIVERED' }] }),
      },
      orderItem: { updateMany: jest.fn().mockResolvedValue({}) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma = {
      order: { findUnique: jest.fn().mockResolvedValue(order) },
      refund: {
        create: jest.fn().mockResolvedValue({ id: 'ref1' }),
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({ id: 'ref1', status: 'REJECTED' }),
        findMany: jest.fn().mockResolvedValue([]),
        // ما نُفّذ قبل هذا الاسترجاع (الفحص المبكر قبل البوابة)
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
      },
      orderItem: { findMany: jest.fn().mockResolvedValue([{ status: 'DELIVERED' }]) },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    // طلب الاسترجاع يقرأ الطلب وينشئ الاسترجاع داخل معاملة بعد قفل الطلب
    tx.order.findUnique = (...a: unknown[]) => prisma.order.findUnique(...a);
    tx.refund.create = (...a: unknown[]) => prisma.refund.create(...a);
    // الفحص المبكر قبل البوابة يجري تحت قفل الطلب أيضًا
    tx.orderItem.findMany = (...a: unknown[]) => prisma.orderItem.findMany(...a);
    wallet = {
      lockWallet: jest.fn().mockResolvedValue(undefined),
      credit: jest.fn().mockResolvedValue(undefined),
    };
    gateway = { refund: jest.fn().mockResolvedValue({ gatewayRef: 're_1' }) };
    gateways = { get: jest.fn(() => gateway) };
    outbox = { emit: jest.fn().mockResolvedValue(undefined) };
    service = new RefundsService(prisma, wallet, gateways, outbox);
  });

  describe('request', () => {
    it('locks the order before counting what was already refunded (no concurrent over-refund)', async () => {
      await service.request('ord1', 10, 'r', 'admin');
      expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('FROM "orders"'), 'ord1');
      expect(tx.$queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(prisma.order.findUnique.mock.invocationCallOrder[0]);
    });

    it('throws NotFound when the order is missing', async () => {
      prisma.order.findUnique.mockResolvedValue(null);
      await expect(service.request('ord1', undefined, 'x', 'admin')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects an order with no captured payment', async () => {
      prisma.order.findUnique.mockResolvedValue({ ...order, payments: [] });
      await expect(service.request('ord1', undefined, 'x', 'admin')).rejects.toThrow('no captured payment');
    });

    it('creates a full refund for the outstanding balance when no amount is given', async () => {
      await service.request('ord1', undefined, 'defective', 'admin', true);

      const data = prisma.refund.create.mock.calls[0][0].data;
      expect(data.amount.toString()).toBe('100');
      // amountBase = amount / fxRate, 4 dp
      expect(data.amountBase.toString()).toBe('50');
      expect(data).toMatchObject({ orderId: 'ord1', paymentId: 'pay1', toWallet: true, requestedById: 'admin' });
      expect(data.fxRate).toBe(order.fxRate);
    });

    it('استرجاع آلي (بلا موظف) لطلب دُفع ببطاقة: مرفوض، فلا يتحوّل مال البطاقة رصيدًا', async () => {
      await expect(service.request('ord1', 10, 'auto', null, true)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'AUTOMATIC_REFUND_NOT_ALLOWED' }),
      });
      expect(prisma.refund.create).not.toHaveBeenCalled();
    });

    it('استرجاع آلي لطلب دُفع من المحفظة أو بالتحويل: إلى المحفظة، ومعلَّم آليًا', async () => {
      for (const gateway of ['WALLET', 'MANUAL']) {
        prisma.refund.create.mockClear();
        prisma.order.findUnique.mockResolvedValue({ ...order, payments: [{ id: 'pay1', gateway, gatewayRef: null }] });
        await service.request('ord1', 10, 'auto', null, true);
        expect(prisma.refund.create.mock.calls[0][0].data).toMatchObject({ automatic: true, toWallet: true, requestedById: null });
      }
      // ولا آلي إلى غير المحفظة حتى للتحويل
      prisma.order.findUnique.mockResolvedValue({ ...order, payments: [{ id: 'pay1', gateway: 'MANUAL', gatewayRef: null }] });
      await expect(service.request('ord1', 10, 'auto', null, false)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'AUTOMATIC_REFUND_NOT_ALLOWED' }),
      });
    });

    it('creates a partial refund for an explicit amount', async () => {
      await service.request('ord1', 30, 'partial', 'admin');
      const data = prisma.refund.create.mock.calls[0][0].data;
      expect(data.amount.toString()).toBe('30');
      expect(data.toWallet).toBe(false);
    });

    it('rejects a non-positive computed refund (already fully refunded)', async () => {
      prisma.order.findUnique.mockResolvedValue({
        ...order,
        refunds: [{ status: RefundStatus.PROCESSED, amount: new Prisma.Decimal('100') }],
      });
      await expect(service.request('ord1', undefined, 'x', 'admin')).rejects.toThrow('must be positive');
    });

    it('counts refunds still waiting, so two requests cannot add up past the total', async () => {
      prisma.order.findUnique.mockResolvedValue({
        ...order,
        refunds: [{ status: RefundStatus.REQUESTED, amount: new Prisma.Decimal('70') }, { status: RefundStatus.REJECTED, amount: new Prisma.Decimal('90') }],
      });
      await expect(service.request('ord1', 40, 'again', 'admin')).rejects.toThrow('exceeds order total');
      await expect(service.request('ord1', 30, 'rest', 'admin')).resolves.toBeDefined();
    });

    it('refunds a wallet payment to the wallet, whatever was asked', async () => {
      prisma.order.findUnique.mockResolvedValue({ ...order, payments: [{ id: 'pay1', gateway: 'WALLET', gatewayRef: 'wallet_pay1' }] });
      await service.request('ord1', 10, 'duplicate', 'admin', false);
      expect(prisma.refund.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ toWallet: true }) }));
    });

    it('refuses a full refund while a supplier order of a FAILED item is still open (unsettled purchase)', async () => {
      prisma.order.findUnique.mockResolvedValue({ ...order, items: [{ status: 'DELIVERED' }, { status: 'FAILED', providerCalls: [{ id: 'call-1' }] }] });
      await expect(service.request('ord1', undefined, 'all', 'admin')).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ITEM_IN_FLIGHT' }),
      });
      expect(prisma.order.findUnique.mock.calls[0][0].include.items).toEqual({
        select: { status: true, providerCalls: { where: { openOrder: true }, select: { id: true }, take: 1 } },
      });
      expect(prisma.refund.create).not.toHaveBeenCalled();
    });

    it('looks for a payment that is captured or already partly refunded', async () => {
      await service.request('ord1', 10, 'part', 'admin');
      expect(prisma.order.findUnique.mock.calls[0][0].include.payments).toEqual({ where: { status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } } });
    });

    it('refuses a full refund while an item is with the supplier, but allows a partial one', async () => {
      prisma.order.findUnique.mockResolvedValue({ ...order, items: [{ status: 'DELIVERED' }, { status: 'PROCESSING' }] });
      await expect(service.request('ord1', undefined, 'all', 'admin')).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ITEM_IN_FLIGHT' }),
      });
      expect(prisma.refund.create).not.toHaveBeenCalled();
      await expect(service.request('ord1', 30, 'part', 'admin')).resolves.toBeDefined();
    });

    it('rejects a refund that would exceed the order total', async () => {
      prisma.order.findUnique.mockResolvedValue({
        ...order,
        refunds: [{ status: RefundStatus.PROCESSED, amount: new Prisma.Decimal('80') }],
      });
      await expect(service.request('ord1', 30, 'x', 'admin')).rejects.toThrow('exceeds order total');
    });
  });

  describe('process', () => {
    const cardRefund = {
      id: 'ref1',
      status: RefundStatus.REQUESTED,
      toWallet: false,
      orderId: 'ord1',
      paymentId: 'pay1',
      amount: new Prisma.Decimal('100'),
      currency: 'USD',
      reason: 'defective',
      order: { userId: 'usr1', orderNumber: 'ORD-1000', total: new Prisma.Decimal('100') },
      payment: { gateway: 'STRIPE', gatewayRef: 'pi_1' },
    };

    it('throws NotFound for a missing refund', async () => {
      prisma.refund.findUnique.mockResolvedValue(null);
      await expect(service.process('ref1', 'admin')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('is idempotent when the refund is already processed', async () => {
      const done = { ...cardRefund, status: RefundStatus.PROCESSED };
      prisma.refund.findUnique.mockResolvedValue(done);
      await expect(service.process('ref1', 'admin')).resolves.toBe(done);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('refuses to process a rejected refund', async () => {
      prisma.refund.findUnique.mockResolvedValue({ ...cardRefund, status: RefundStatus.REJECTED });
      await expect(service.process('ref1', 'admin')).rejects.toThrow('was rejected');
    });

    it('calls the gateway for a card refund, then settles the transaction fully', async () => {
      prisma.refund.findUnique.mockResolvedValue(cardRefund);

      const res = await service.process('ref1', 'admin');

      expect(gateways.get).toHaveBeenCalledWith('STRIPE');
      expect(gateway.refund).toHaveBeenCalledWith(
        // مفتاح عدم التكرار عند البوابة: إعادة التنفيذ بعد انقطاع لا تُعيد المال مرتين
        expect.objectContaining({ gatewayRef: 'pi_1', amount: cardRefund.amount, currency: 'USD', idempotencyKey: 'ref1' }),
      );
      // wallet lock is taken unconditionally even for a card refund
      expect(wallet.lockWallet).toHaveBeenCalledWith('usr1', 'USD', tx);
      expect(wallet.credit).not.toHaveBeenCalled();
      expect(tx.refund.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: RefundStatus.PROCESSED, gatewayRef: 're_1' }) }),
      );
      // full refund flips payment to REFUNDED and the order to REFUNDED
      expect(tx.payment.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'REFUNDED' }) }),
      );
      expect(tx.order.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'REFUNDED' }) }),
      );
      expect(tx.orderItem.updateMany).toHaveBeenCalled();
      expect(outbox.emit).toHaveBeenCalledWith(tx, expect.objectContaining({ eventType: 'refund.processed' }));
      expect(tx.auditLog.create).toHaveBeenCalled();
      expect(res).toEqual({ id: 'ref1', status: 'PROCESSED' });
    });

    it('credits the wallet and skips the gateway for a wallet refund', async () => {
      prisma.refund.findUnique.mockResolvedValue({
        ...cardRefund, toWallet: true,
      });

      await service.process('ref1', 'admin');

      expect(gateway.refund).not.toHaveBeenCalled();
      expect(wallet.credit).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'usr1', currency: 'USD', type: WalletTxnType.REFUND, createdById: 'admin' }),
        tx,
      );
    });

    it('does not call the gateway when a card refund has no gatewayRef', async () => {
      prisma.refund.findUnique.mockResolvedValue({
        ...cardRefund, payment: { gateway: 'STRIPE', gatewayRef: null },
      });
      await service.process('ref1', 'admin');
      expect(gateway.refund).not.toHaveBeenCalled();
    });

    it('leaves the order open and marks the payment PARTIALLY_REFUNDED on a partial refund', async () => {
      prisma.refund.findUnique.mockResolvedValue({ ...cardRefund, amount: new Prisma.Decimal('40') });
      tx.refund.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal('40') } });

      await service.process('ref1', 'admin');

      expect(tx.payment.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'PARTIALLY_REFUNDED' }) }),
      );
      expect(tx.order.update).not.toHaveBeenCalled();
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });

    it('marks a payment fully refunded when this refund completes earlier partial ones', async () => {
      prisma.refund.findUnique.mockResolvedValue({ ...cardRefund, amount: new Prisma.Decimal('60') });
      tx.payment.findUniqueOrThrow.mockResolvedValue({ amount: new Prisma.Decimal('100'), refundedAmount: new Prisma.Decimal('40') });

      await service.process('ref1', 'admin');

      expect(tx.payment.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'REFUNDED', refundedAmount: new Prisma.Decimal('100') }) }),
      );
    });

    describe('back to a manual transfer', () => {
      const manualRefund = { ...cardRefund, payment: { gateway: 'MANUAL', gatewayRef: 'manual_pay1' } };

      it('is not marked done until the owner gives the transfer number of the money sent back', async () => {
        prisma.refund.findUnique.mockResolvedValue(manualRefund);

        await expect(service.process('ref1', 'admin')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'REFUND_REFERENCE_REQUIRED' }) });
        await expect(service.process('ref1', 'admin', '   ')).rejects.toThrow('enter the transfer number');
        expect(tx.refund.updateMany).not.toHaveBeenCalled();
        expect(outbox.emit).not.toHaveBeenCalled();
      });

      it('records the transfer number, calls no gateway and tells the customer how much went where', async () => {
        prisma.refund.findUnique.mockResolvedValue(manualRefund);

        await service.process('ref1', 'admin', ' BK-7781 ');

        expect(gateway.refund).not.toHaveBeenCalled();
        expect(tx.refund.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ status: RefundStatus.PROCESSED, gatewayRef: 'manual:BK-7781' }) }),
        );
        expect(outbox.emit).toHaveBeenCalledWith(tx, expect.objectContaining({
          eventType: 'refund.processed',
          payload: expect.objectContaining({ amount: '100', currency: 'USD', destination: 'transfer' }),
        }));
      });
    });

    it('refuses to complete a refund while an item is with the supplier, before calling the gateway', async () => {
      prisma.refund.findUnique.mockResolvedValue(cardRefund);
      prisma.orderItem.findMany.mockResolvedValue([{ status: 'PROCESSING' }]);

      await expect(service.process('ref1', 'admin')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ITEM_IN_FLIGHT' }) });
      expect(gateway.refund).not.toHaveBeenCalled();
      expect(tx.refund.updateMany).not.toHaveBeenCalled();
    });

    it('checks for an item with the supplier under the order lock before calling the gateway', async () => {
      prisma.refund.findUnique.mockResolvedValue(cardRefund);
      await service.process('ref1', 'admin');
      const lock = tx.$queryRawUnsafe.mock.invocationCallOrder[0];
      expect(tx.$queryRawUnsafe.mock.calls[0]).toEqual([expect.stringContaining('"orders"'), 'ord1']);
      expect(lock).toBeLessThan(prisma.orderItem.findMany.mock.invocationCallOrder[0]);
      expect(prisma.orderItem.findMany.mock.invocationCallOrder[0]).toBeLessThan(gateway.refund.mock.invocationCallOrder[0]);
    });

    it('re-checks under the order lock: an item that left for the supplier meanwhile rolls the refund back', async () => {
      prisma.refund.findUnique.mockResolvedValue({ ...cardRefund, toWallet: true });
      tx.order.findUniqueOrThrow.mockResolvedValue({ status: 'PROCESSING', items: [{ status: 'PROCESSING' }] });

      await expect(service.process('ref1', 'admin')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ITEM_IN_FLIGHT' }) });
      expect(tx.order.update).not.toHaveBeenCalled();
    });

    it('once the card gateway has refunded, an item that left for the supplier meanwhile does not roll back: it settles and warns the owner', async () => {
      const staffEvents = { refundedWithItemInFlight: jest.fn().mockResolvedValue(undefined), refundRequested: jest.fn(), refundClosed: jest.fn() };
      const withStaff = new RefundsService(prisma, wallet, gateways, outbox, staffEvents as any);
      prisma.refund.findUnique.mockResolvedValue(cardRefund);
      // الفحص المبكر نظيف، ثم صار البند عند المورّد بين نداء البوابة والتسوية
      tx.order.findUniqueOrThrow.mockResolvedValue({ status: 'PROCESSING', items: [{ status: 'PROCESSING' }] });

      await expect(withStaff.process('ref1', 'admin')).resolves.toEqual(expect.objectContaining({ id: 'ref1' }));
      expect(gateway.refund).toHaveBeenCalledTimes(1);
      expect(tx.refund.updateMany).toHaveBeenCalled();
      expect(tx.order.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'REFUNDED' }) }));
      expect(staffEvents.refundedWithItemInFlight).toHaveBeenCalledWith({ refundId: 'ref1', orderId: 'ord1', orderNumber: 'ORD-1000' });
    });

    it('warns the owner after a card refund when a FAILED item still has an open supplier order', async () => {
      const staffEvents = { refundedWithItemInFlight: jest.fn().mockResolvedValue(undefined), refundRequested: jest.fn(), refundClosed: jest.fn() };
      const withStaff = new RefundsService(prisma, wallet, gateways, outbox, staffEvents as any);
      prisma.refund.findUnique.mockResolvedValue(cardRefund);
      tx.order.findUniqueOrThrow.mockResolvedValue({ status: 'FAILED', items: [{ status: 'FAILED', providerCalls: [{ id: 'call-1' }] }] });

      await withStaff.process('ref1', 'admin');
      expect(staffEvents.refundedWithItemInFlight).toHaveBeenCalledWith({ refundId: 'ref1', orderId: 'ord1', orderNumber: 'ORD-1000' });
    });

    it('raises no in-flight warning for a card refund when nothing was with the supplier', async () => {
      const staffEvents = { refundedWithItemInFlight: jest.fn(), refundRequested: jest.fn(), refundClosed: jest.fn() };
      const withStaff = new RefundsService(prisma, wallet, gateways, outbox, staffEvents as any);
      prisma.refund.findUnique.mockResolvedValue(cardRefund);
      await withStaff.process('ref1', 'admin');
      expect(staffEvents.refundedWithItemInFlight).not.toHaveBeenCalled();
    });

    it('moves the order to REFUNDED only through the state machine', async () => {
      prisma.refund.findUnique.mockResolvedValue({ ...cardRefund, toWallet: true });
      tx.order.findUniqueOrThrow.mockResolvedValue({ status: 'CANCELLED', items: [] });

      await expect(service.process('ref1', 'admin')).rejects.toThrow('Illegal order transition CANCELLED → REFUNDED');
      expect(tx.order.update).not.toHaveBeenCalled();
    });

    it('rejects a concurrent claim when the conditional update matches nothing', async () => {
      prisma.refund.findUnique.mockResolvedValue(cardRefund);
      tx.refund.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.process('ref1', 'admin')).rejects.toThrow('already being processed');
    });

    it('handles a refund with no linked payment', async () => {
      prisma.refund.findUnique.mockResolvedValue({
        ...cardRefund, toWallet: true, paymentId: null, payment: null,
      });
      await service.process('ref1', 'admin');
      expect(tx.payment.update).not.toHaveBeenCalled();
    });
  });

  describe('reject', () => {
    beforeEach(() => {
      prisma.refund.findUnique.mockResolvedValue({ orderId: 'ord1' });
      tx.refund.findUniqueOrThrow.mockResolvedValue({ id: 'ref1', status: 'REJECTED' });
    });

    it('marks the refund rejected and truncates the reason to 500 chars', async () => {
      const longReason = 'x'.repeat(600);
      await service.reject('ref1', 'admin', longReason);
      const call = tx.refund.updateMany.mock.calls[0][0];
      // شرطي: لا يُرفض إلا ما لم يُنفّذ بعد، وتحت قفل الطلب
      expect(call.where).toEqual({ id: 'ref1', status: { in: [RefundStatus.REQUESTED, RefundStatus.APPROVED] } });
      expect(call.data.status).toBe(RefundStatus.REJECTED);
      expect(call.data.processedById).toBe('admin');
      expect(call.data.reason).toHaveLength(500);
      expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('FROM "orders"'), 'ord1');
    });

    it('refuses to reject a refund already processed (the money already went out)', async () => {
      tx.refund.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.reject('ref1', 'admin', 'no')).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'REFUND_ALREADY_CLOSED' }),
      });
    });

    it('throws NotFound for a missing refund', async () => {
      prisma.refund.findUnique.mockResolvedValue(null);
      await expect(service.reject('ref1', 'admin', 'no')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('لا يُرفض استرجاع آلي (التسليم المؤجَّل)', async () => {
      prisma.refund.findUnique.mockResolvedValue({ orderId: 'ord1', automatic: true });
      await expect(service.reject('ref1', 'admin', 'no')).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'AUTOMATIC_REFUND_NOT_REJECTABLE' }),
      });
      expect(tx.refund.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("the owner's refund.pending notice", () => {
    it('is raised when a refund is requested and closed when it is rejected', async () => {
      const staffEvents = { refundRequested: jest.fn(), refundClosed: jest.fn() };
      const withStaff = new RefundsService(prisma, wallet, gateways, outbox, staffEvents as any);
      prisma.refund.create.mockResolvedValueOnce({ id: 'ref9', amount: new Prisma.Decimal('30'), currency: 'USD' });
      await expect(withStaff.request('ord1', 30, 'partial', 'admin')).resolves.toMatchObject({ id: 'ref9' });
      expect(staffEvents.refundRequested).toHaveBeenCalledWith({ refundId: 'ref9', orderId: 'ord1', orderNumber: 'ORD-1000', amount: '30', currency: 'USD' });

      prisma.refund.findUnique.mockResolvedValue({ orderId: 'ord1' });
      tx.refund.findUniqueOrThrow.mockResolvedValue({ id: 'ref9', status: 'REJECTED' });
      await expect(withStaff.reject('ref9', 'admin', 'no')).resolves.toMatchObject({ status: 'REJECTED' });
      expect(staffEvents.refundClosed).toHaveBeenCalledWith('ref9');
    });
  });

  describe('findAll', () => {
    it('filters by status when provided', async () => {
      await service.findAll(RefundStatus.REQUESTED);
      expect(prisma.refund.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { status: RefundStatus.REQUESTED }, take: 100 }),
      );
    });

    it('returns all refunds when no status is provided', async () => {
      await service.findAll();
      expect(prisma.refund.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: undefined }),
      );
    });
  });
});
