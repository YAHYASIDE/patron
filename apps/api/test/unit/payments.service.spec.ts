import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PaymentsService } from '../../src/modules/payments/payments.service';
import { MAX_PROOFS_PER_PAYMENT } from '../../src/modules/uploads/uploads.service';

describe('PaymentsService', () => {
  let audit: any;
  let manual: any;
  let uploads: any;
  let wallet: any;
  let prisma: any;
  let gateways: any;
  let gateway: any;
  let outbox: any;
  let metrics: any;
  let service: PaymentsService;
  let tx: any;

  const order = {
    id: 'ord1',
    userId: 'usr1',
    status: 'PENDING_PAYMENT',
    total: new Prisma.Decimal('100'),
    totalBase: new Prisma.Decimal('50'),
    currency: 'USD',
    baseCurrency: 'USD',
    fxRate: new Prisma.Decimal('2'),
    fxRateId: 'fx1',
    orderNumber: 'ORD-1000',
  };

  beforeEach(() => {
    tx = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      // تحويل يدوي قيد المراجعة (transferUnderReview)
      $queryRaw: jest.fn().mockResolvedValue([]),
      payment: {
        findUniqueOrThrow: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
      order: { update: jest.fn().mockResolvedValue({}) },
      notification: { create: jest.fn().mockResolvedValue({ id: 'n1' }), findFirst: jest.fn().mockResolvedValue(null) },
    };
    prisma = {
      order: { findUnique: jest.fn().mockResolvedValue(order) },
      // لا بند مؤجَّل: كل وسائل الدفع كما قبل
      orderItem: { count: jest.fn().mockResolvedValue(0) },
      // لا دولة مفعّلة: كل عملة مقبولة كما قبل
      marketCountry: { findMany: jest.fn().mockResolvedValue([]) },
      payment: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'pay1' }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
      },
      inboundWebhook: {
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    gateway = {
      initiate: jest.fn(),
      verify: jest.fn(),
      verifyWebhookSignature: jest.fn().mockReturnValue(true),
      parseWebhook: jest.fn(),
    };
    gateways = {
      get: jest.fn(() => gateway),
      listCodes: jest.fn().mockReturnValue(['WALLET', 'STRIPE']),
      listEnabledCodes: jest.fn().mockResolvedValue(['WALLET', 'MANUAL']),
    };
    outbox = { emit: jest.fn().mockResolvedValue(undefined) };
    metrics = {
      paymentsTotal: { inc: jest.fn() },
      orderValue: { inc: jest.fn() },
      webhooksTotal: { inc: jest.fn() },
    };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    manual = {
      accounts: jest.fn().mockResolvedValue([
        { id: 'acc1', method: 'Bankily', countries: ['MR'], accountName: 'Patron', accountNumber: '22233344', kind: 'mobile', enabled: true },
        { id: 'off1', method: 'Moov Money', countries: ['ML'], accountName: '', accountNumber: '', kind: 'mobile', enabled: false },
      ]),
    };
    uploads = {
      hasProof: jest.fn().mockResolvedValue(true),
      saveProof: jest.fn().mockResolvedValue({ proofId: 'up1' }),
      getProof: jest.fn().mockResolvedValue({ mime: 'image/jpeg', data: Buffer.from('x') }),
    };
    wallet = {
      lockWallet: jest.fn().mockResolvedValue({ id: 'w1' }),
      debit: jest.fn().mockResolvedValue({ balanceAfter: new Prisma.Decimal('0') }),
    };
    service = new PaymentsService(prisma, gateways, outbox, metrics, audit, manual, uploads, wallet);
  });

  describe('initiate', () => {
    it('refuses to pay an order priced in a currency no enabled country uses', async () => {
      prisma.marketCountry.findMany.mockResolvedValue([{ code: 'MR', currency: 'MRU', currencies: ['MRU'] }]);
      await expect(service.initiate('ord1', 'usr1', 'MANUAL' as any)).rejects.toMatchObject({
        response: { error: 'CURRENCY_NOT_OFFERED' },
      });
      expect(prisma.payment.create).not.toHaveBeenCalled();
      expect(gateway.initiate).not.toHaveBeenCalled();
    });

    it.each(['MANUAL', 'STRIPE'])('refuses %s on a wholesale order: wallet only', async (gw) => {
      prisma.order.findUnique.mockResolvedValue({ ...order, priceTier: 'WHOLESALE' });
      await expect(service.initiate('ord1', 'usr1', gw as any)).rejects.toMatchObject({
        response: { error: 'WHOLESALE_WALLET_ONLY' },
      });
      expect(prisma.payment.create).not.toHaveBeenCalled();
      expect(gateway.initiate).not.toHaveBeenCalled();
    });

    it('التسليم المؤجَّل: بند مؤجَّل في الطلب = لا بطاقة، برسالة عربية', async () => {
      prisma.orderItem.count.mockResolvedValue(1);
      await expect(service.initiate('ord1', 'usr1', 'STRIPE' as any)).rejects.toMatchObject({
        response: { error: 'DEFERRED_WALLET_OR_TRANSFER', message: 'في طلبك منتج يُجهَّز بعد الدفع؛ ادفعه من المحفظة أو بالتحويل اليدوي' },
      });
      expect(prisma.orderItem.count).toHaveBeenCalledWith({ where: { orderId: 'ord1', deferred: true } });
      expect(prisma.payment.create).not.toHaveBeenCalled();
      expect(gateway.initiate).not.toHaveBeenCalled();
    });

    it('التسليم المؤجَّل: التحويل اليدوي مسموح (والمحفظة لا تُفحص أصلًا)', async () => {
      prisma.orderItem.count.mockResolvedValue(1);
      gateway.initiate.mockResolvedValue({ status: 'PENDING', gatewayRef: 'm1' });
      await service.initiate('ord1', 'usr1', 'MANUAL' as any).catch(() => undefined);
      expect(prisma.payment.create).toHaveBeenCalled();
    });

    it('التسليم المؤجَّل مع الجملة: تبقى المحفظة وحدها', async () => {
      prisma.orderItem.count.mockResolvedValue(1);
      prisma.order.findUnique.mockResolvedValue({ ...order, priceTier: 'WHOLESALE' });
      await expect(service.initiate('ord1', 'usr1', 'MANUAL' as any)).rejects.toMatchObject({ response: { error: 'WHOLESALE_WALLET_ONLY' } });
    });

    it('throws NotFound when the order does not exist', async () => {
      prisma.order.findUnique.mockResolvedValue(null);
      await expect(service.initiate('ord1', 'usr1', 'STRIPE' as any)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects an order owned by another account', async () => {
      prisma.order.findUnique.mockResolvedValue({ ...order, userId: 'other' });
      await expect(service.initiate('ord1', 'usr1', 'STRIPE' as any)).rejects.toThrow('another account');
    });

    it('rejects an order that is not awaiting payment', async () => {
      prisma.order.findUnique.mockResolvedValue({ ...order, status: 'PAID' });
      await expect(service.initiate('ord1', 'usr1', 'STRIPE' as any)).rejects.toThrow('not awaiting payment');
    });

    it('reuses an in-flight attempt on the same gateway when it is still pending', async () => {
      prisma.payment.findFirst.mockResolvedValue({
        id: 'pay0',
        status: 'AUTHORIZED',
        gateway: 'STRIPE',
        gatewayRef: 'pi_0',
      });
      gateway.verify.mockResolvedValue({ status: 'PENDING' });

      const res = await service.initiate('ord1', 'usr1', 'STRIPE' as any);

      expect(res).toEqual({ paymentId: 'pay0', status: 'AUTHORIZED', gatewayRef: 'pi_0', redirectUrl: undefined });
      expect(gateway.verify).toHaveBeenCalledWith('pi_0');
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });

    it('sends the customer back to a card page that is still open', async () => {
      prisma.payment.findFirst.mockResolvedValue({ id: 'pay0', status: 'AUTHORIZED', gateway: 'STRIPE', gatewayRef: 'cs_0' });
      gateway.verify.mockResolvedValue({ status: 'PENDING' });
      gateway.resumeUrl = jest.fn().mockResolvedValue('https://checkout/cs_0');

      const res = await service.initiate('ord1', 'usr1', 'STRIPE' as any);

      expect(res).toEqual({ paymentId: 'pay0', status: 'AUTHORIZED', gatewayRef: 'cs_0', redirectUrl: 'https://checkout/cs_0' });
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });

    it('opens a new card page when the old one can no longer be used', async () => {
      prisma.payment.findFirst.mockResolvedValue({ id: 'pay0', status: 'AUTHORIZED', gateway: 'STRIPE', gatewayRef: 'cs_0' });
      gateway.verify.mockResolvedValue({ status: 'PENDING' });
      gateway.resumeUrl = jest.fn().mockResolvedValue(undefined);
      gateway.initiate.mockResolvedValue({ status: 'REQUIRES_ACTION', gatewayRef: 'cs_1', redirectUrl: 'https://checkout/cs_1' });

      const res = await service.initiate('ord1', 'usr1', 'STRIPE' as any);

      expect(prisma.payment.create).toHaveBeenCalled();
      expect(res).toMatchObject({ status: 'REQUIRES_ACTION', redirectUrl: 'https://checkout/cs_1' });
    });

    it('creates a new payment when the in-flight attempt is no longer pending', async () => {
      prisma.payment.findFirst.mockResolvedValue({
        id: 'pay0', status: 'AUTHORIZED', gateway: 'STRIPE', gatewayRef: 'pi_0',
      });
      gateway.verify.mockResolvedValue({ status: 'FAILED' });
      gateway.initiate.mockResolvedValue({ status: 'REQUIRES_ACTION', gatewayRef: 'pi_1' });

      const res = await service.initiate('ord1', 'usr1', 'STRIPE' as any);

      expect(prisma.payment.create).toHaveBeenCalled();
      expect(res).toMatchObject({ status: 'REQUIRES_ACTION' });
    });

    it('creates a payment and returns REQUIRES_ACTION for a redirect gateway', async () => {
      gateway.initiate.mockResolvedValue({
        status: 'REQUIRES_ACTION', gatewayRef: 'pi_1', redirectUrl: 'https://r', clientSecret: 'cs',
      });

      const res = await service.initiate('ord1', 'usr1', 'STRIPE' as any, 'https://return');

      expect(prisma.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            orderId: 'ord1', userId: 'usr1', gateway: 'STRIPE',
            amount: order.total, status: 'INITIATED',
          }),
        }),
      );
      // amount is taken from the order, and the returnUrl is forwarded to the gateway
      expect(gateway.initiate).toHaveBeenCalledWith(
        expect.objectContaining({ paymentId: 'pay1', amount: order.total, returnUrl: 'https://return' }),
      );
      expect(prisma.payment.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'AUTHORIZED', gatewayRef: 'pi_1' }) }),
      );
      expect(res).toEqual({
        paymentId: 'pay1', status: 'REQUIRES_ACTION', gatewayRef: 'pi_1',
        redirectUrl: 'https://r', clientSecret: 'cs',
      });
    });

    it('marks the payment FAILED and throws when the gateway declines', async () => {
      gateway.initiate.mockResolvedValue({
        status: 'FAILED', failureCode: 'insufficient_funds', failureReason: 'No balance',
      });

      await expect(service.initiate('ord1', 'usr1', 'STRIPE' as any)).rejects.toThrow('No balance');
      expect(prisma.payment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'FAILED', failureCode: 'insufficient_funds' }),
        }),
      );
    });

    describe('from the wallet', () => {
      beforeEach(() => {
        tx.order.findUniqueOrThrow = jest.fn()
          .mockResolvedValueOnce({ currency: 'USD' })
          .mockResolvedValueOnce(order)
          .mockResolvedValueOnce(order); // capture() يعيد قراءة الطلب تحت القفل
        tx.payment.create = jest.fn().mockResolvedValue({ id: 'pay1' });
        tx.payment.update = jest.fn().mockResolvedValue({});
        tx.payment.findUniqueOrThrow
          .mockResolvedValueOnce({ orderId: 'ord1' })
          .mockResolvedValueOnce({
            orderId: 'ord1', userId: 'usr1', gateway: 'WALLET', currency: 'USD',
            amountBase: new Prisma.Decimal('50'), order: { status: 'PENDING_PAYMENT', orderNumber: 'ORD-1000' },
          });
      });

      it('a wholesale order is paid from the wallet as usual', async () => {
        prisma.order.findUnique.mockResolvedValue({ ...order, priceTier: 'WHOLESALE' });
        const res = await service.initiate('ord1', 'usr1', 'WALLET' as any);
        expect(res).toEqual({ paymentId: 'pay1', status: 'CAPTURED', gatewayRef: 'wallet_pay1' });
      });

      it('checks the order, debits and captures in one transaction, under the wallet then the order lock', async () => {
        const res = await service.initiate('ord1', 'usr1', 'WALLET' as any);

        expect(res).toEqual({ paymentId: 'pay1', status: 'CAPTURED', gatewayRef: 'wallet_pay1' });
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(wallet.lockWallet).toHaveBeenCalledWith('usr1', 'USD', tx);
        const lockOrder = wallet.lockWallet.mock.invocationCallOrder[0];
        const orderLock = tx.$queryRawUnsafe.mock.invocationCallOrder[0];
        expect(lockOrder).toBeLessThan(orderLock);
        expect(wallet.debit).toHaveBeenCalledWith(
          expect.objectContaining({ userId: 'usr1', currency: 'USD', amount: order.total, referenceId: 'ord1' }),
          tx,
        );
        expect(tx.order.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PAID' }) }));
        expect(gateway.initiate).not.toHaveBeenCalled();
      });

      it('charges nothing when another request paid the order while this one waited for the lock', async () => {
        tx.order.findUniqueOrThrow = jest.fn()
          .mockResolvedValueOnce({ currency: 'USD' })
          .mockResolvedValueOnce({ ...order, status: 'PAID' });

        await expect(service.initiate('ord1', 'usr1', 'WALLET' as any)).rejects.toThrow('This order is not awaiting payment');
        expect(wallet.debit).not.toHaveBeenCalled();
        expect(tx.payment.create).not.toHaveBeenCalled();
      });

      it('refuses while a manual transfer for the order is under review (reported, or receipt uploaded)', async () => {
        tx.$queryRaw.mockResolvedValue([{ id: 'pay-manual' }]);

        await expect(service.initiate('ord1', 'usr1', 'WALLET' as any)).rejects.toMatchObject({
          response: expect.objectContaining({ error: 'PAYMENT_UNDER_REVIEW' }),
        });
        // قالب SQL الموسوم: يُعاد تركيبه لقراءة النص والقيم
        const [strings, ...params] = tx.$queryRaw.mock.calls[0];
        const sql = Prisma.sql(strings, ...params);
        expect(sql.values).toContain('ord1');
        expect(sql.sql).toContain("'payment_proof'");
        expect(sql.sql).toContain("'INITIATED'");
        expect(wallet.debit).not.toHaveBeenCalled();
        expect(tx.payment.create).not.toHaveBeenCalled();
      });

      it('lets an insufficient balance roll the whole payment back', async () => {
        wallet.debit.mockRejectedValue(new BadRequestException('Insufficient wallet balance: 0 USD available'));

        await expect(service.initiate('ord1', 'usr1', 'WALLET' as any)).rejects.toThrow('Insufficient wallet balance');
        expect(tx.order.update).not.toHaveBeenCalled();
        expect(outbox.emit).not.toHaveBeenCalled();
      });
    });
  });

  describe('confirm', () => {
    it("hides another customer's payment", async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue({ status: 'INITIATED', userId: 'someone-else', gatewayRef: 'x' });
      await expect(service.confirm('pay1', 'usr1')).rejects.toBeInstanceOf(NotFoundException);
      expect(gateway.verify).not.toHaveBeenCalled();
    });

    it('short-circuits when the payment is already captured', async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue({ status: 'CAPTURED' });
      await expect(service.confirm('pay1')).resolves.toEqual({ status: 'CAPTURED' });
      expect(gateway.verify).not.toHaveBeenCalled();
    });

    it('rejects a payment never submitted to a gateway', async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue({ status: 'INITIATED', gatewayRef: null });
      await expect(service.confirm('pay1')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('captures when the gateway reports success', async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue({ id: 'pay1', status: 'AUTHORIZED', gateway: 'STRIPE', gatewayRef: 'pi_1' });
      gateway.verify.mockResolvedValue({ status: 'CAPTURED', raw: { r: 1 } });
      const spy = jest.spyOn(service, 'markCaptured').mockResolvedValue({ alreadyCaptured: false } as any);

      await expect(service.confirm('pay1')).resolves.toEqual({ status: 'CAPTURED' });
      expect(spy).toHaveBeenCalledWith('pay1', 'pi_1', { r: 1 });
    });

    it('marks FAILED when the gateway reports failure', async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue({ id: 'pay1', status: 'AUTHORIZED', gateway: 'STRIPE', gatewayRef: 'pi_1' });
      gateway.verify.mockResolvedValue({ status: 'FAILED', raw: { r: 0 } });

      await expect(service.confirm('pay1')).resolves.toEqual({ status: 'FAILED' });
      expect(prisma.payment.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
      );
    });

    it('returns PENDING when the gateway is undecided', async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue({ id: 'pay1', status: 'AUTHORIZED', gateway: 'STRIPE', gatewayRef: 'pi_1' });
      gateway.verify.mockResolvedValue({ status: 'PENDING' });
      await expect(service.confirm('pay1')).resolves.toEqual({ status: 'PENDING' });
    });
  });

  describe('markCaptured', () => {
    beforeEach(() => {
      tx.order.findUniqueOrThrow = jest.fn().mockResolvedValue({ status: 'PENDING_PAYMENT', orderNumber: 'ORD-1000' });
      tx.payment.findUniqueOrThrow
        .mockResolvedValueOnce({ orderId: 'ord1' })
        .mockResolvedValueOnce({
          orderId: 'ord1', userId: 'usr1', gateway: 'STRIPE',
          currency: 'USD', amountBase: new Prisma.Decimal('50'),
          order: { status: 'PENDING_PAYMENT' },
        });
    });

    it('captures, moves the order to PAID, emits an outbox event and records metrics', async () => {
      const res = await service.markCaptured('pay1', 'pi_1', { raw: 1 });

      expect(res).toEqual({ alreadyCaptured: false });
      expect(tx.payment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'pay1' }),
          data: expect.objectContaining({ status: 'CAPTURED', gatewayRef: 'pi_1' }),
        }),
      );
      expect(tx.order.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'PAID' }) }),
      );
      expect(outbox.emit).toHaveBeenCalledWith(tx, expect.objectContaining({ eventType: 'order.paid' }));
      expect(metrics.paymentsTotal.inc).toHaveBeenCalledWith({ gateway: 'STRIPE', status: 'captured' });
      expect(metrics.orderValue.inc).toHaveBeenCalledWith({ currency: 'USD' }, 50);
    });

    it('sets aside a second payment for an order that is already paid, without ever marking it CAPTURED', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({ status: 'PAID', orderNumber: 'ORD-1000' });

      const res = await service.markCaptured('pay2', 'pi_2');

      expect(res).toEqual({ alreadyCaptured: true, duplicate: true });
      // خطوة واحدة INITIATED/AUTHORIZED → FAILED: لا يصطدم بفهرس «دفعة مسوّاة واحدة لكل طلب»
      expect(tx.payment.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.payment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'pay2', status: { in: ['INITIATED', 'AUTHORIZED'] } },
        data: expect.objectContaining({ status: 'FAILED', failureCode: 'duplicate_payment', gatewayRef: 'pi_2' }),
      }));
      expect(tx.order.update).not.toHaveBeenCalled();
      expect(outbox.emit).not.toHaveBeenCalled();
    });

    it('is a no-op when a replayed capture finds the payment already settled on a paid order', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({ status: 'PAID', orderNumber: 'ORD-1000' });
      tx.payment.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.markCaptured('pay1', 'pi_1')).resolves.toEqual({ alreadyCaptured: true });
      expect(tx.order.update).not.toHaveBeenCalled();
    });

    it('is a no-op when a replayed capture claims nothing', async () => {
      tx.payment.updateMany.mockResolvedValue({ count: 0 });

      const res = await service.markCaptured('pay1', 'pi_1');

      expect(res).toEqual({ alreadyCaptured: true });
      expect(tx.order.update).not.toHaveBeenCalled();
      expect(outbox.emit).not.toHaveBeenCalled();
    });
  });

  describe('handleWebhook', () => {
    const parsed = { eventId: 'evt_1', gatewayRef: 'pi_1', status: 'CAPTURED' as const };

    beforeEach(() => {
      gateway.parseWebhook.mockReturnValue(parsed);
      prisma.payment.findUnique.mockResolvedValue({ id: 'pay1' });
    });

    it('refuses webhooks from a gateway that cannot verify signatures', async () => {
      delete gateway.verifyWebhookSignature;
      await expect(service.handleWebhook('stripe', '{}', {}, {})).rejects.toThrow('cannot verify');
      expect(prisma.inboundWebhook.create).not.toHaveBeenCalled();
    });

    it('rejects an invalid signature before any processing', async () => {
      gateway.verifyWebhookSignature.mockReturnValue(false);
      await expect(service.handleWebhook('stripe', 'raw', {}, {})).rejects.toBeInstanceOf(BadRequestException);
      expect(gateways.get).toHaveBeenCalledWith('STRIPE');
    });

    it('ignores an event the gateway cannot parse', async () => {
      gateway.parseWebhook.mockReturnValue(null);
      await expect(service.handleWebhook('stripe', 'raw', {}, {})).resolves.toEqual({ ignored: true });
    });

    it('detects a duplicate via the unique constraint', async () => {
      const dup = new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '5.0.0' } as any);
      prisma.inboundWebhook.create.mockRejectedValue(dup);

      await expect(service.handleWebhook('stripe', 'raw', {}, {})).resolves.toEqual({ duplicate: true });
      expect(metrics.webhooksTotal.inc).toHaveBeenCalledWith({ source: 'stripe', result: 'duplicate' });
    });

    it('rethrows non-duplicate persistence errors', async () => {
      prisma.inboundWebhook.create.mockRejectedValue(new Error('db down'));
      await expect(service.handleWebhook('stripe', 'raw', {}, {})).rejects.toThrow('db down');
    });

    it('returns unmatched when no payment maps to the gatewayRef', async () => {
      prisma.payment.findUnique.mockResolvedValue(null);
      await expect(service.handleWebhook('stripe', 'raw', {}, {})).resolves.toEqual({ unmatched: true });
    });

    it('captures on a success webhook and marks it processed', async () => {
      const spy = jest.spyOn(service, 'markCaptured').mockResolvedValue({ alreadyCaptured: false } as any);
      const payload = { some: 'payload' };

      const res = await service.handleWebhook('stripe', 'raw', {}, payload);

      expect(spy).toHaveBeenCalledWith('pay1', 'pi_1', payload);
      expect(prisma.inboundWebhook.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'PROCESSED' }) }),
      );
      expect(res).toEqual({ processed: true });
    });

    it('fails the payment on a non-capture webhook', async () => {
      gateway.parseWebhook.mockReturnValue({ ...parsed, status: 'FAILED' });

      const res = await service.handleWebhook('stripe', 'raw', {}, { p: 1 });

      expect(prisma.payment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
      );
      expect(res).toEqual({ processed: true });
    });
  });

  describe('availableMethods', () => {
    it('lists only the gateways that are enabled right now', async () => {
      await expect(service.availableMethods()).resolves.toEqual(['WALLET', 'MANUAL']);
      expect(gateways.listEnabledCodes).toHaveBeenCalled();
    });
  });

  describe('manual transfer', () => {
    const manualPayment = (over: Partial<any> = {}) => ({
      id: 'pay1', userId: 'u1', gateway: 'MANUAL', status: 'INITIATED', gatewayRef: 'manual_pay1',
      rawResponse: null, order: { status: 'PENDING_PAYMENT' }, ...over,
    });

    it('keeps a manual payment INITIATED until the customer submits a reference', async () => {
      gateway.awaitsCustomerProof = true;
      gateway.initiate.mockResolvedValue({ status: 'REQUIRES_ACTION', gatewayRef: 'manual_pay1' });

      const res = await service.initiate('ord1', 'usr1', 'MANUAL' as any);

      expect(res.status).toBe('REQUIRES_ACTION');
      expect(prisma.payment.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'INITIATED', gatewayRef: 'manual_pay1' }) }),
      );
    });

    // قراءة الطلب والدفعة تحت القفل داخل معاملة الإبلاغ
    const underLock = (order: any = { status: 'PENDING_PAYMENT' }, current: any = { rawResponse: null }) => {
      tx.order.findUnique = jest.fn().mockResolvedValue(order);
      tx.payment.findUnique = jest.fn().mockResolvedValue(current);
    };

    it('records the reported transfer and moves the payment to AUTHORIZED, conditionally and under the order lock', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ orderId: 'ord1' }));
      underLock();
      const res = await service.submitTransfer('pay1', 'u1', { accountId: 'acc1', reference: ' TX-998 ', payerPhone: '22244455' });

      expect(res).toEqual({ paymentId: 'pay1', status: 'AUTHORIZED' });
      expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('"orders"'), 'ord1');
      expect(tx.$queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(tx.order.findUnique.mock.invocationCallOrder[0]);
      const call = tx.payment.updateMany.mock.calls[0][0];
      expect(call.where).toEqual({ id: 'pay1', status: { in: ['INITIATED', 'AUTHORIZED'] } });
      expect(call.data.status).toBe('AUTHORIZED');
      expect(call.data.rawResponse.transfer).toEqual(expect.objectContaining({ method: 'Bankily', reference: 'TX-998', payerPhone: '22244455' }));
      expect(prisma.payment.update).not.toHaveBeenCalled();
    });

    it('merges the report into what the payment already holds instead of overwriting it', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ orderId: 'ord1' }));
      underLock(undefined, { rawResponse: { review: { decision: 'note' }, gateway: { x: 1 } } });
      await service.submitTransfer('pay1', 'u1', { accountId: 'acc1', payerPhone: '22244455' });
      const raw = tx.payment.updateMany.mock.calls[0][0].data.rawResponse;
      expect(raw).toEqual(expect.objectContaining({ review: { decision: 'note' }, gateway: { x: 1 }, transfer: expect.objectContaining({ method: 'Bankily' }) }));
    });

    it('refuses a report when, under the lock, the order is no longer awaiting payment or the payment was reviewed meanwhile', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ orderId: 'ord1' }));
      underLock({ status: 'PAID' });
      await expect(service.submitTransfer('pay1', 'u1', { accountId: 'acc1', payerPhone: '22244455' })).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ORDER_NOT_AWAITING_PAYMENT' }),
      });
      expect(tx.payment.updateMany).not.toHaveBeenCalled();

      underLock();
      tx.payment.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.submitTransfer('pay1', 'u1', { accountId: 'acc1', payerPhone: '22244455' })).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'PAYMENT_ALREADY_REVIEWED' }),
      });
    });

    it("refuses another customer's payment, a non-manual payment, a reviewed one and an unknown or switched-off account", async () => {
      const dto = (accountId = 'acc1') => ({ accountId, payerPhone: '22244455' });
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ userId: 'someone-else' }));
      await expect(service.submitTransfer('pay1', 'u1', dto())).rejects.toThrow('another account');

      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ gateway: 'STRIPE' }));
      await expect(service.submitTransfer('pay1', 'u1', dto())).rejects.toThrow('manual transfer');

      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ status: 'CAPTURED' }));
      await expect(service.submitTransfer('pay1', 'u1', dto())).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'PAYMENT_ALREADY_REVIEWED' }),
      });

      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment());
      await expect(service.submitTransfer('pay1', 'u1', dto('nope'))).rejects.toThrow('Unknown transfer account');

      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment());
      await expect(service.submitTransfer('pay1', 'u1', dto('off1'))).rejects.toThrow('Unknown transfer account');
      expect(tx.payment.updateMany).not.toHaveBeenCalled();
    });

    it('needs a screenshot of the transfer before it can be reported', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment());
      uploads.hasProof.mockResolvedValueOnce(false);
      await expect(service.submitTransfer('pay1', 'u1', { accountId: 'acc1', payerPhone: '22244455' })).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'PROOF_REQUIRED' }),
      });
      expect(tx.payment.updateMany).not.toHaveBeenCalled();
    });

    it('takes a receipt only from the payer, for an unreviewed manual payment', async () => {
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment());
      const file = { buffer: Buffer.from([0xff, 0xd8, 0xff]), size: 3 };
      await expect(service.attachProof('pay1', 'u1', file)).resolves.toEqual({ proofId: 'up1' });
      expect(uploads.saveProof).toHaveBeenCalledWith('pay1', file, 'u1', expect.any(Function));

      prisma.payment.findUnique.mockResolvedValueOnce(null);
      await expect(service.attachProof('pay1', 'u1', file)).rejects.toBeInstanceOf(NotFoundException);
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ userId: 'other' }));
      await expect(service.attachProof('pay1', 'u1', file)).rejects.toThrow('another account');
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ gateway: 'WALLET' }));
      await expect(service.attachProof('pay1', 'u1', file)).rejects.toThrow('receipt');
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ status: 'FAILED' }));
      await expect(service.attachProof('pay1', 'u1', file)).rejects.toThrow('already been reviewed');
      expect(uploads.saveProof).toHaveBeenCalledTimes(1);
    });

    it('refuses a receipt once the order is no longer awaiting payment (paid from the wallet, cancelled)', async () => {
      const file = { buffer: Buffer.from([0xff, 0xd8, 0xff]), size: 3 };
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ order: { status: 'PAID' } }));
      await expect(service.attachProof('pay1', 'u1', file)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ORDER_NOT_AWAITING_PAYMENT' }),
      });
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ order: { status: 'CANCELLED' } }));
      await expect(service.attachProof('pay1', 'u1', file)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ORDER_NOT_AWAITING_PAYMENT' }),
      });
      expect(uploads.saveProof).not.toHaveBeenCalled();
    });

    it('re-checks the order under its lock inside the save: a wallet payment that landed first wins', async () => {
      const file = { buffer: Buffer.from([0xff, 0xd8, 0xff]), size: 3 };
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ orderId: 'ord1' }));
      tx.order.findUnique = jest.fn().mockResolvedValue({ status: 'PAID' });
      tx.payment.findUnique = jest.fn().mockResolvedValue({ status: 'INITIATED' });
      uploads.saveProof.mockImplementationOnce(async (_id: string, _f: unknown, _u: string, guard: (t: unknown) => Promise<void>) => {
        await guard(tx);
        return { proofId: 'up1' };
      });

      await expect(service.attachProof('pay1', 'u1', file)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ORDER_NOT_AWAITING_PAYMENT' }),
      });
      expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('"orders"'), 'ord1');
      expect(tx.$queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(tx.order.findUnique.mock.invocationCallOrder[0]);

      // والدفعة التي رُوجعت أثناء ذلك لا تأخذ إيصالًا
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ orderId: 'ord1' }));
      tx.order.findUnique.mockResolvedValue({ status: 'PENDING_PAYMENT' });
      tx.payment.findUnique.mockResolvedValue({ status: 'FAILED' });
      uploads.saveProof.mockImplementationOnce(async (_id: string, _f: unknown, _u: string, guard: (t: unknown) => Promise<void>) => {
        await guard(tx);
        return { proofId: 'up1' };
      });
      await expect(service.attachProof('pay1', 'u1', file)).rejects.toThrow('already been reviewed');
    });

    it('caps receipts per transfer at 10 under the order lock, refusing the 11th and deleting none', async () => {
      const file = { buffer: Buffer.from([0xff, 0xd8, 0xff]), size: 3 };
      const guarded = () =>
        uploads.saveProof.mockImplementationOnce(async (_id: string, _f: unknown, _u: string, guard: (t: unknown) => Promise<void>) => {
          await guard(tx);
          return { proofId: 'up1' };
        });
      tx.order.findUnique = jest.fn().mockResolvedValue({ status: 'PENDING_PAYMENT' });
      tx.payment.findUnique = jest.fn().mockResolvedValue({ status: 'INITIATED' });
      tx.upload = { count: jest.fn().mockResolvedValue(MAX_PROOFS_PER_PAYMENT), deleteMany: jest.fn() };

      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ orderId: 'ord1' }));
      guarded();
      const refused = service.attachProof('pay1', 'u1', file);
      await expect(refused).rejects.toBeInstanceOf(ConflictException);
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ orderId: 'ord1' }));
      guarded();
      await expect(service.attachProof('pay1', 'u1', file)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'PROOF_LIMIT_REACHED', message: expect.stringContaining('الحد الأقصى') }),
      });
      // العدّ بعد قفل الطلب، ولا يُحذف إيصال قديم لإفساح المكان
      expect(tx.upload.count).toHaveBeenCalledWith({ where: { paymentId: 'pay1', kind: 'payment_proof' } });
      expect(tx.$queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(tx.upload.count.mock.invocationCallOrder[0]);
      expect(tx.upload.deleteMany).not.toHaveBeenCalled();

      // دون الحد يُقبل الإيصال
      tx.upload.count.mockResolvedValue(MAX_PROOFS_PER_PAYMENT - 1);
      prisma.payment.findUnique.mockResolvedValueOnce(manualPayment({ orderId: 'ord1' }));
      guarded();
      await expect(service.attachProof('pay1', 'u1', file)).resolves.toEqual({ proofId: 'up1' });
    });

    it('lets staff open the receipt', async () => {
      await expect(service.proof('pay1')).resolves.toEqual(expect.objectContaining({ mime: 'image/jpeg' }));
      expect(uploads.getProof).toHaveBeenCalledWith('pay1', undefined);
      await service.proof('pay1', 'old-1');
      expect(uploads.getProof).toHaveBeenLastCalledWith('pay1', 'old-1');
    });

    it('shows customers only usable accounts, and the dashboard all of them', async () => {
      prisma.systemSetting = { findUnique: jest.fn().mockResolvedValue(null) };
      expect((await service.manualInstructions()).accounts.map((a) => a.id)).toEqual(['acc1']);
      expect((await service.manualInstructions(true)).accounts.map((a) => a.id)).toEqual(['acc1', 'off1']);
    });

    it('hides from customers the accounts of countries that are frozen', async () => {
      prisma.systemSetting = { findUnique: jest.fn().mockResolvedValue(null) };
      manual.accounts.mockResolvedValue([
        { id: 'mr', method: 'Bankily', countries: ['MR'], accountName: '', accountNumber: '22233344', kind: 'mobile', enabled: true },
        { id: 'ml', method: 'Orange Money', countries: ['ML'], accountName: '', accountNumber: '70000000', kind: 'mobile', enabled: true },
        { id: 'any', method: 'USDT', countries: [], accountName: '', accountNumber: 'T123', kind: 'crypto', enabled: true },
      ]);
      prisma.marketCountry.findMany.mockResolvedValue([{ code: 'MR', currency: 'MRU', currencies: ['MRU'] }]);
      expect((await service.manualInstructions()).accounts.map((a) => a.id)).toEqual(['mr', 'any']);
      // لوحة الإدارة ترى كل الحسابات
      expect((await service.manualInstructions(true)).accounts.map((a) => a.id)).toEqual(['mr', 'ml', 'any']);
    });

    it('approving captures the payment exactly like a gateway capture, and is audited', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ status: 'AUTHORIZED', rawResponse: { transfer: { reference: 'TX1' } } }));
      const capture = jest.spyOn(service, 'markCaptured').mockResolvedValue({ alreadyCaptured: false });

      await expect(service.approveManual('pay1', 'admin1')).resolves.toEqual({ status: 'CAPTURED' });
      expect(capture).toHaveBeenCalledWith('pay1', 'manual_pay1', expect.any(Function));
      // سجل المراجعة يُبنى تحت القفل من الدفعة كما هي الآن: بيانات تحويل وصلت للتو لا تضيع
      const build = capture.mock.calls[0][2] as (current: unknown) => any;
      expect(build({ transfer: { reference: 'TX-NEW' } })).toEqual({
        transfer: { reference: 'TX-NEW' },
        review: expect.objectContaining({ decision: 'approved', by: 'admin1' }),
      });
      expect(build(null)).toEqual({ review: expect.objectContaining({ decision: 'approved' }) });
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'payments.manual.approve' }));
    });

    it('refuses (409 PAYMENT_ALREADY_REJECTED) to approve a transfer that was rejected, and audits nothing', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ status: 'FAILED', failureCode: 'rejected_by_staff' }));
      const capture = jest.spyOn(service, 'markCaptured');
      await expect(service.approveManual('pay1', 'admin1')).rejects.toMatchObject({
        status: 409, response: expect.objectContaining({ error: 'PAYMENT_ALREADY_REJECTED' }),
      });
      expect(capture).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('reports the real outcome when a rejection or another approval won the race under the lock', async () => {
      const capture = jest.spyOn(service, 'markCaptured').mockResolvedValue({ alreadyCaptured: true });

      // رُفض أثناء ذلك
      prisma.payment.findUnique
        .mockResolvedValueOnce(manualPayment({ status: 'AUTHORIZED' }))
        .mockResolvedValueOnce({ status: 'FAILED', failureCode: 'rejected_by_staff' });
      await expect(service.approveManual('pay1', 'admin1')).rejects.toMatchObject({
        status: 409, response: expect.objectContaining({ error: 'PAYMENT_ALREADY_REJECTED' }),
      });

      // موافقة أخرى سبقت: النتيجة صحيحة، ولا سجل تدقيق ثانٍ
      prisma.payment.findUnique
        .mockResolvedValueOnce(manualPayment({ status: 'AUTHORIZED' }))
        .mockResolvedValueOnce({ status: 'CAPTURED', failureCode: null });
      await expect(service.approveManual('pay1', 'admin1')).resolves.toEqual({ status: 'CAPTURED' });

      // نُحّي من قبل دفعةً مكررة
      prisma.payment.findUnique
        .mockResolvedValueOnce(manualPayment({ status: 'AUTHORIZED' }))
        .mockResolvedValueOnce({ status: 'FAILED', failureCode: 'duplicate_payment' });
      await expect(service.approveManual('pay1', 'admin1')).resolves.toEqual({ status: 'FAILED', error: 'DUPLICATE_PAYMENT' });

      expect(capture).toHaveBeenCalledTimes(3);
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('approving a transfer for an order paid meanwhile sets it aside for a refund and closes the review', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ status: 'AUTHORIZED', rawResponse: {} }));
      jest.spyOn(service, 'markCaptured').mockResolvedValue({ alreadyCaptured: true, duplicate: true });

      await expect(service.approveManual('pay1', 'admin1')).resolves.toEqual({ status: 'FAILED', error: 'DUPLICATE_PAYMENT' });
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'payments.manual.approve', after: { duplicate: true } }));
    });

    it('will not approve before the customer reported the transfer or attached its receipt', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ status: 'INITIATED' }));
      uploads.hasProof.mockResolvedValue(false);
      const capture = jest.spyOn(service, 'markCaptured');
      await expect(service.approveManual('pay1', 'admin1')).rejects.toThrow('submitted its reference');
      expect(capture).not.toHaveBeenCalled();
    });

    it('approves a transfer still INITIATED whose receipt is uploaded (no reference sent), through the same capture', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ status: 'INITIATED' }));
      uploads.hasProof.mockResolvedValue(true);
      const capture = jest.spyOn(service, 'markCaptured').mockResolvedValue({ alreadyCaptured: false });

      await expect(service.approveManual('pay1', 'admin1')).resolves.toEqual({ status: 'CAPTURED' });
      expect(uploads.hasProof).toHaveBeenCalledWith('pay1');
      const build = capture.mock.calls[0][2] as (current: unknown) => any;
      expect(build(null)).toEqual({ review: expect.objectContaining({ decision: 'approved', by: 'admin1', withoutReference: true }) });
    });

    it('lists for staff the reported transfers and the INITIATED ones with a receipt, oldest first', async () => {
      prisma.$queryRaw = jest.fn().mockResolvedValue([{ id: 'pay1' }, { id: 'pay2' }]);
      prisma.payment.findMany = jest.fn().mockResolvedValue([
        { id: 'pay1', status: 'AUTHORIZED' },
        { id: 'pay2', status: 'INITIATED' },
      ]);
      const rows = await service.listManualPending();
      expect(prisma.payment.findMany.mock.calls[0][0].where).toEqual({ id: { in: ['pay1', 'pay2'] } });
      expect(rows.map((r: any) => [r.id, r.awaitingReference])).toEqual([['pay1', false], ['pay2', true]]);
    });

    it('rejecting fails the payment with the reason, so the customer can pay again', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ status: 'AUTHORIZED' }));
      await expect(service.rejectManual('pay1', 'No transfer found', 'admin1')).resolves.toEqual({ status: 'FAILED' });
      const call = prisma.payment.updateMany.mock.calls[0][0];
      expect(call.where.status).toEqual({ in: ['INITIATED', 'AUTHORIZED'] });
      expect(call.data).toEqual(expect.objectContaining({ status: 'FAILED', failureCode: 'rejected_by_staff', failureReason: 'No transfer found' }));
    });

    it("raises the owner's payment.pending notice when a transfer is reported, and closes it on rejection", async () => {
      const staffEvents = { transferReported: jest.fn(), transferReviewed: jest.fn() };
      const withStaff = new PaymentsService(prisma, gateways, outbox, metrics, audit, manual, uploads, wallet, staffEvents as any);
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ orderId: 'ord1', amount: { toString: () => '1500' }, currency: 'MRU', order: { status: 'PENDING_PAYMENT', orderNumber: 'ORD-7' } }));
      underLock();
      await withStaff.submitTransfer('pay1', 'u1', { accountId: 'acc1', payerPhone: '22244455' });
      expect(staffEvents.transferReported).toHaveBeenCalledWith({
        paymentId: 'pay1', orderId: 'ord1', orderNumber: 'ORD-7', amount: '1500', currency: 'MRU', method: 'Bankily',
      });

      prisma.payment.findUnique.mockResolvedValue(manualPayment({ status: 'AUTHORIZED', orderId: 'ord1' }));
      await withStaff.rejectManual('pay1', 'No transfer found', 'admin1');
      expect(staffEvents.transferReviewed).toHaveBeenCalledWith('pay1');
    });

    it('rejecting tells the customer why, with a link back to the order', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ status: 'AUTHORIZED', orderId: 'ord1' }));
      await service.rejectManual('pay1', 'No transfer found', 'admin1');
      const { data } = tx.notification.create.mock.calls[0][0];
      expect(data).toEqual(expect.objectContaining({ userId: 'u1', channel: 'IN_APP' }));
      expect(data.bodyAr).toContain('ORD-1000');
      expect(data.bodyEn).toContain('No transfer found');
      expect(data.data).toEqual(expect.objectContaining({
        type: 'payment.rejected', orderId: 'ord1', link: '/orders/ord1', reason: 'No transfer found',
        fr: expect.objectContaining({ title: 'Virement non confirmé' }),
      }));
    });

    it('still notifies when the order number cannot be read', async () => {
      prisma.order.findUnique.mockResolvedValue(null);
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ status: 'AUTHORIZED', orderId: 'ord1' }));
      await service.rejectManual('pay1', 'No transfer found', 'admin1');
      expect(tx.notification.create).toHaveBeenCalledTimes(1);
    });

    it('a second review of the same payment is refused', async () => {
      prisma.payment.findUnique.mockResolvedValue(manualPayment({ status: 'CAPTURED' }));
      prisma.payment.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.rejectManual('pay1', 'late', 'admin1')).rejects.toThrow('already been reviewed');
    });

    it('saves the owner accounts with ids and returns what customers will see', async () => {
      tx.systemSetting = { upsert: jest.fn().mockResolvedValue({}) };
      prisma.systemSetting = { findUnique: jest.fn().mockResolvedValue({ value: 'Send the order number as the reason' }) };

      const res = await service.setManualInstructions(
        { accounts: [{ method: ' Masrvi ', country: 'mr', accountName: 'Patron', accountNumber: '4455' }], note: 'Send the order number as the reason' },
        'admin1',
      );
      const saved = tx.systemSetting.upsert.mock.calls[0][0].create.value;
      expect(saved[0]).toEqual(expect.objectContaining({ method: 'Masrvi', countries: ['MR'], accountNumber: '4455', kind: 'mobile', enabled: true }));
      expect(saved[0].id).toEqual(expect.any(String));
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'payments.manual_accounts.update' }));
      expect(res.note).toBe('Send the order number as the reason');
    });

    it('saves several countries, the kind and the logo, and keeps a numberless method switched off', async () => {
      tx.systemSetting = { upsert: jest.fn().mockResolvedValue({}) };
      prisma.systemSetting = { findUnique: jest.fn().mockResolvedValue(null) };
      await service.setManualInstructions(
        {
          accounts: [
            { method: 'Binance Pay', countries: ['mr', 'XX', 'MR'], accountNumber: ' 123456789 ', kind: 'crypto', logo: 'binance' },
            { method: 'Moov Money', countries: ['ML'], accountNumber: '', enabled: false },
          ],
        },
        'admin1',
      );
      const saved = tx.systemSetting.upsert.mock.calls[0][0].create.value;
      expect(saved[0]).toEqual(expect.objectContaining({ countries: ['MR', 'XX'], accountNumber: '123456789', kind: 'crypto', logo: 'binance', enabled: true }));
      expect(saved[1]).toEqual(expect.objectContaining({ enabled: false, accountNumber: '' }));
    });

    it('refuses a switched-on method without a number to pay to', async () => {
      await expect(
        service.setManualInstructions({ accounts: [{ method: 'Nita', countries: ['NE'], accountNumber: '' }] }, 'admin1'),
      ).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ACCOUNT_NUMBER_REQUIRED' }) });
    });
  });
});
