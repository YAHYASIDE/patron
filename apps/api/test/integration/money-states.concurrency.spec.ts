import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { OutboxService } from '../../src/common/outbox/outbox.service';
import { AuditService } from '../../src/common/audit/audit.service';
import { ReferenceService } from '../../src/common/reference/reference.service';
import { OrdersService } from '../../src/modules/orders/orders.service';
import { PaymentsService } from '../../src/modules/payments/payments.service';
import { RefundsService } from '../../src/modules/refunds/refunds.service';
import { WalletService } from '../../src/modules/wallet/wallet.service';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { MAX_PROOFS_PER_PAYMENT, UploadsService } from '../../src/modules/uploads/uploads.service';

/**
 * حالات المال على Postgres حقيقي: الأقفال والفهارس الجزئية والتراجع عن المعاملة
 * هي حيث تعيش هذه الأخطاء، ولا يكشفها اختبار بمحاكاة Prisma.
 */
describe('Money states: payments, refunds, cancels and coupons on a real database', () => {
  let prisma: PrismaService;
  let wallet: WalletService;
  let payments: PaymentsService;
  let refunds: RefundsService;
  let orders: OrdersService;
  let crypto: CryptoService;
  let userId: string;
  let adminId: string;
  let productId: string;
  let seq = 0;

  // رمز الخطأ إن وُجد (COUPON_EXHAUSTED…)، وإلا نص الرسالة
  const err = (r: PromiseSettledResult<unknown>) => {
    if (r.status !== 'rejected') return null;
    const code = (r.reason as { response?: { error?: string } }).response?.error;
    return code && /^[A-Z_]+$/.test(code) ? code : String(r.reason);
  };

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    wallet = new WalletService(prisma);
    crypto = new CryptoService({ getOrThrow: () => 'a'.repeat(64) } as any);
    const metrics = { paymentsTotal: { inc: jest.fn() }, orderValue: { inc: jest.fn() }, webhooksTotal: { inc: jest.fn() } };
    payments = new PaymentsService(
      prisma, {} as any, new OutboxService(prisma), metrics as any, { record: jest.fn() } as any, {} as any, {} as any, wallet,
    );
    refunds = new RefundsService(prisma, wallet, {} as any, new OutboxService(prisma));
    orders = new OrdersService(prisma, crypto, new OutboxService(prisma), new AuditService(prisma), new ReferenceService(prisma));
  });

  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    await prisma.currency.upsert({
      where: { code: 'USD' }, update: {},
      create: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true },
    });
    await prisma.currency.upsert({
      where: { code: 'MRU' }, update: {},
      create: { code: 'MRU', nameAr: 'أوقية', nameEn: 'Ouguiya', symbol: 'MRU', decimals: 0 },
    });
    const category = await prisma.category.create({ data: { slug: `ms-${Date.now()}-${seq++}`, nameAr: 'فئة', nameEn: 'Cat' } });
    const product = await prisma.product.create({
      data: {
        sku: `MS-${Date.now()}-${seq++}`, type: 'GIFT_CARD', delivery: 'CODE_POOL',
        nameAr: 'منتج', nameEn: 'Product', costPrice: 8, sellPrice: 10, currency: 'USD', categoryId: category.id,
      },
    });
    productId = product.id;
    userId = (await newUser('buyer')).id;
    adminId = (await newUser('admin')).id;
    await prisma.$transaction((tx) => wallet.credit({ userId, currency: 'MRU', amount: 1000, type: 'ADMIN_ADJUSTMENT' }, tx));
  });

  function newUser(tag: string) {
    return prisma.user.create({
      data: { email: `${tag}-${Date.now()}-${seq++}@test.local`, fullName: tag, passwordHash: 'x' },
    });
  }

  async function newOrder(status: 'PENDING_PAYMENT' | 'PAID' | 'PROCESSING' = 'PENDING_PAYMENT', itemStatus: 'PENDING' | 'PROCESSING' | 'DELIVERED' = 'PENDING') {
    return prisma.order.create({
      data: {
        orderNumber: `PTN-MS-${Date.now()}-${seq++}`, userId, status,
        subtotal: 40, total: 40, currency: 'MRU', baseCurrency: 'USD', fxRate: 39.8, totalBase: 1.01,
        ...(status !== 'PENDING_PAYMENT' && { paidAt: new Date() }),
        items: {
          create: {
            productId, productNameAr: 'منتج', productNameEn: 'Product', quantity: 1,
            unitPrice: 40, unitCost: 0.8, lineTotal: 40, status: itemStatus,
            ...(itemStatus === 'DELIVERED' && { deliveredAt: new Date() }),
          },
        },
      },
      include: { items: true },
    });
  }

  function newPayment(orderId: string, gateway: 'MANUAL' | 'WALLET', status: 'INITIATED' | 'AUTHORIZED' | 'CAPTURED') {
    return prisma.payment.create({
      data: {
        orderId, userId, gateway, status, amount: 40, currency: 'MRU', baseCurrency: 'USD', fxRate: 39.8, amountBase: 1.01,
        ...(status === 'CAPTURED' && { capturedAt: new Date(), gatewayRef: `wallet_${Date.now()}_${seq++}` }),
      },
    });
  }

  // ───────────── 1) دفعة ثانية لطلب مدفوع ─────────────
  describe('a manual transfer for an order already paid', () => {
    it('is set aside as a duplicate for a refund instead of hitting the unique index and staying AUTHORIZED', async () => {
      const order = await newOrder('PAID');
      await newPayment(order.id, 'WALLET', 'CAPTURED');
      const transfer = await newPayment(order.id, 'MANUAL', 'AUTHORIZED');

      // قبل الإصلاح: P2002 من payments_one_settled_per_order والتحويل يبقى AUTHORIZED للأبد
      await expect(payments.approveManual(transfer.id, adminId)).resolves.toEqual({ status: 'FAILED', error: 'DUPLICATE_PAYMENT' });

      const after = await prisma.payment.findUniqueOrThrow({ where: { id: transfer.id } });
      expect(after.status).toBe('FAILED');
      expect(after.failureCode).toBe('duplicate_payment');
      expect(await prisma.payment.count({ where: { orderId: order.id, status: 'CAPTURED' } })).toBe(1);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PAID');
      // ويظهر للمالك في قائمة الدفعات المكررة ليعيد المال
      const attention = await orders.attention();
      expect(attention.duplicatePayments.items.map((p) => p.paymentId)).toContain(transfer.id);
      // ولا يُعاد تنحيته مرتين
      await expect(payments.markCaptured(transfer.id, `manual_${transfer.id}`)).resolves.toEqual({ alreadyCaptured: true });
    });

    it('stops a wallet payment while a transfer for the same order is under review', async () => {
      const order = await newOrder();
      await newPayment(order.id, 'MANUAL', 'AUTHORIZED');

      await expect(payments.initiate(order.id, userId, 'WALLET' as any)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'PAYMENT_UNDER_REVIEW' }),
      });
      expect(await prisma.walletTransaction.count({ where: { userId, type: 'ORDER_PAYMENT' } })).toBe(0);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING_PAYMENT');
    });

    it('pays the order once when a wallet payment races the approval of a transfer still INITIATED', async () => {
      const order = await newOrder();
      const transfer = await newPayment(order.id, 'MANUAL', 'INITIATED');

      const results = await Promise.allSettled([
        payments.initiate(order.id, userId, 'WALLET' as any),
        payments.markCaptured(transfer.id, `manual_${transfer.id}`),
      ]);
      expect(results.filter((r) => r.status === 'rejected').map(err).filter((e) => !/not awaiting payment/.test(String(e)))).toEqual([]);
      expect(await prisma.payment.count({ where: { orderId: order.id, status: 'CAPTURED' } })).toBe(1);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PAID');
      expect(await prisma.payment.count({ where: { orderId: order.id, status: { in: ['INITIATED', 'AUTHORIZED'] } } })).toBe(0);
    });
  });

  // ───────────── 2) استرجاع وبند عند المورّد ─────────────
  describe('a full refund while an item is with the supplier', () => {
    it('is refused at request time and at processing time; nothing is credited', async () => {
      const order = await newOrder('PROCESSING', 'PROCESSING');
      await newPayment(order.id, 'WALLET', 'CAPTURED');

      await expect(refunds.request(order.id, undefined, 'all', adminId)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ITEM_IN_FLIGHT' }),
      });
      expect(await prisma.refund.count({ where: { orderId: order.id } })).toBe(0);

      // طُلب الاسترجاع قبل أن يخرج البند للمورّد، ثم خرج قبل التنفيذ
      await prisma.orderItem.update({ where: { id: order.items[0].id }, data: { status: 'PENDING' } });
      const refund = await refunds.request(order.id, undefined, 'all', adminId);
      await prisma.orderItem.update({ where: { id: order.items[0].id }, data: { status: 'PROCESSING' } });

      await expect(refunds.process(refund.id, adminId)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ITEM_IN_FLIGHT' }),
      });
      expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe('REQUESTED');
      expect(await prisma.walletTransaction.count({ where: { userId, type: 'REFUND' } })).toBe(0);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PROCESSING');
    });

    it('refunds an order waiting on a manual delivery (PROCESSING → REFUNDED) once nothing is in flight', async () => {
      const order = await newOrder('PROCESSING', 'PENDING');
      await newPayment(order.id, 'WALLET', 'CAPTURED');

      const refund = await refunds.request(order.id, undefined, 'cannot deliver', adminId);
      await refunds.process(refund.id, adminId);

      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('REFUNDED');
      expect(await wallet.findDrift()).toHaveLength(0);
    });

    it('does not attach supplier codes to an order refunded while the supplier was working', async () => {
      const provider = await prisma.provider.create({ data: { code: `p-${seq++}`, name: 'P', baseUrl: 'https://provider.test', apiKeyEnc: 'x' } });
      const order = await newOrder('PAID', 'PENDING');
      const itemId = order.items[0].id;
      const adapter = {
        fulfil: jest.fn(async () => {
          // استرجاع يسبق ردّ المورّد (كما لو نُفّذ قبل هذا الإصلاح)
          await prisma.order.update({ where: { id: order.id }, data: { status: 'REFUNDED' } });
          return { status: 'DELIVERED' as const, providerRef: 'ext-1', results: [{ resultType: 'code', value: 'SECRET-CODE' }], raw: {} };
        }),
      };
      const registry = {
        candidatesFor: jest.fn().mockResolvedValue([{ providerId: provider.id, providerSku: 'SKU', providerCost: '0.8' }]),
        credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {}, code: 'p' }),
      };
      const metrics = {
        providerCalls: { inc: jest.fn() }, providerDuration: { startTimer: jest.fn(() => jest.fn()) },
        providerFailovers: { inc: jest.fn() }, fulfilmentAttempts: { inc: jest.fn() },
      };
      const tracing = { withSpan: (_n: string, _a: unknown, fn: (s: any) => Promise<unknown>) => fn({ setAttribute: jest.fn() }) };
      const engine = new ProviderEngine(prisma, registry as any, crypto, metrics as any, tracing as any);

      await engine.fulfilItem(itemId);

      expect(await prisma.orderResult.count({ where: { orderItemId: itemId } })).toBe(0);
      const item = await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } });
      expect(item.status).toBe('FAILED');
      expect(item.lastError).toMatch(/order_refunded/);
    });

    it('hands out no stock code to an order refunded meanwhile', async () => {
      const order = await newOrder('PAID', 'PENDING');
      await prisma.productCode.create({ data: { productId, codeEnc: crypto.encrypt('STOCK-1') } });
      await prisma.order.update({ where: { id: order.id }, data: { status: 'REFUNDED' } });

      await expect(orders.deliverFromStock(order.id)).resolves.toBe(0);
      expect(await prisma.productCode.count({ where: { isUsed: true } })).toBe(0);
    });
  });

  // ───────────── 3) الإلغاء من الموظف ─────────────
  describe('staff cancel', () => {
    it('refuses a paid order and an order whose transfer is under review', async () => {
      const paid = await newOrder('PAID');
      await expect(orders.cancelUnpaid(paid.id, 'x', adminId)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ORDER_NOT_CANCELLABLE' }),
      });
      expect((await prisma.order.findUniqueOrThrow({ where: { id: paid.id } })).status).toBe('PAID');

      const reviewed = await newOrder();
      await newPayment(reviewed.id, 'MANUAL', 'AUTHORIZED');
      await expect(orders.cancelUnpaid(reviewed.id, 'x', adminId)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'PAYMENT_UNDER_REVIEW' }),
      });
      expect((await prisma.order.findUniqueOrThrow({ where: { id: reviewed.id } })).status).toBe('PENDING_PAYMENT');
    });

    it('cancels an unpaid order and tells the customer through the outbox', async () => {
      const order = await newOrder();
      await orders.cancelUnpaid(order.id, 'customer asked', adminId);

      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CANCELLED');
      expect(await prisma.outboxEvent.count({ where: { aggregateId: order.id, eventType: 'order.cancelled' } })).toBe(1);
    });

    it('never ends paid and cancelled when a wallet payment races the cancel', async () => {
      for (let i = 0; i < 5; i++) {
        const order = await newOrder();
        const results = await Promise.allSettled([
          payments.initiate(order.id, userId, 'WALLET' as any),
          orders.cancelUnpaid(order.id, 'race', adminId),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const final = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
        const captured = await prisma.payment.count({ where: { orderId: order.id, status: 'CAPTURED' } });
        if (final.status === 'CANCELLED') expect(captured).toBe(0);
        else expect(final.status).toBe('PAID');
      }
      expect(await wallet.findDrift()).toHaveLength(0);
    });
  });

  // ───────────── 4) حدود الكوبون ─────────────
  describe('coupon limits under concurrent checkouts', () => {
    async function quoteWith(couponId: string, owner: string) {
      return prisma.checkoutQuote.create({
        data: {
          quoteNumber: `QT-MS-${Date.now()}-${seq++}`, userId: owner, couponId,
          subtotal: 10, discount: 1, total: 9, currency: 'USD', baseCurrency: 'USD', fxRate: 1, totalBase: 9, totalCostBase: 8,
          expiresAt: new Date(Date.now() + 900_000),
          items: {
            create: { productId, productNameAr: 'منتج', productNameEn: 'Product', quantity: 1, unitPrice: 10, unitPriceBase: 10, unitCostBase: 8, lineTotal: 10 },
          },
        },
      });
    }

    it('a coupon with one use left is redeemed once, however many customers check out at once', async () => {
      const coupon = await prisma.coupon.create({ data: { code: `ONE${seq++}`, discountType: 'FIXED', discountValue: 1, maxUses: 1, maxUsesPerUser: null } });
      const buyers = await Promise.all([1, 2, 3, 4].map((i) => newUser(`c${i}`)));
      const quotes = await Promise.all(buyers.map((b) => quoteWith(coupon.id, b.id)));

      const results = await Promise.allSettled(quotes.map((q, i) => orders.createFromQuote(buyers[i].id, q.id, {})));

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected').map(err)).toEqual(['COUPON_EXHAUSTED', 'COUPON_EXHAUSTED', 'COUPON_EXHAUSTED']);
      expect(await prisma.order.count({ where: { couponId: coupon.id } })).toBe(1);
      expect((await prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } })).usedCount).toBe(1);
      // الطلب المرفوض لا يستهلك عرض السعر: يعيد الزبون التسعير بلا الكوبون
      expect(await prisma.checkoutQuote.count({ where: { couponId: coupon.id, status: 'ACTIVE' } })).toBe(3);
    });

    it('one customer cannot use a once-per-customer coupon twice by checking out two quotes at once', async () => {
      const coupon = await prisma.coupon.create({ data: { code: `PER${seq++}`, discountType: 'FIXED', discountValue: 1, maxUses: null, maxUsesPerUser: 1 } });
      const quotes = await Promise.all([1, 2, 3].map(() => quoteWith(coupon.id, userId)));

      const results = await Promise.allSettled(quotes.map((q) => orders.createFromQuote(userId, q.id, {})));

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected').map(err)).toEqual(['COUPON_ALREADY_USED', 'COUPON_ALREADY_USED']);
      expect(await prisma.order.count({ where: { couponId: coupon.id, userId } })).toBe(1);
      expect((await prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } })).usedCount).toBe(1);
    });
  });

  // ───────────── 5) رفض استرجاع ─────────────
  describe('rejecting a refund', () => {
    it('cannot turn a processed refund into a rejected one', async () => {
      const order = await newOrder('PAID', 'DELIVERED');
      await newPayment(order.id, 'WALLET', 'CAPTURED');
      const refund = await refunds.request(order.id, 10, 'part', adminId);
      await refunds.process(refund.id, adminId);

      await expect(refunds.reject(refund.id, adminId, 'too late')).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'REFUND_ALREADY_CLOSED' }),
      });
      expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe('PROCESSED');
    });

    it('a reject racing the processing: exactly one wins, and the ledger agrees with the result', async () => {
      for (let i = 0; i < 4; i++) {
        const order = await newOrder('PAID', 'DELIVERED');
        await newPayment(order.id, 'WALLET', 'CAPTURED');
        const refund = await refunds.request(order.id, 10, 'part', adminId);

        const results = await Promise.allSettled([refunds.process(refund.id, adminId), refunds.reject(refund.id, adminId, 'no')]);

        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const final = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
        const credited = await prisma.walletTransaction.count({ where: { referenceId: refund.id, type: 'REFUND' } });
        expect(credited).toBe(final.status === 'PROCESSED' ? 1 : 0);
      }
      expect(await wallet.findDrift()).toHaveLength(0);
    });
  });

  // ───────────── 6) تحويل بإيصال لا يُلغى تلقائيًا ─────────────
  describe('the unpaid-order sweeper', () => {
    async function staleManualOrder(withProof: boolean) {
      const order = await newOrder();
      const payment = await newPayment(order.id, 'MANUAL', 'INITIATED');
      if (withProof) {
        await prisma.upload.create({
          data: { kind: 'payment_proof', mime: 'image/jpeg', size: 3, data: new Uint8Array([0xff, 0xd8, 0xff]), userId, paymentId: payment.id },
        });
      }
      // أُنشئ قبل ساعتين ولم يتحرّك منذ ساعة
      await prisma.$executeRaw`UPDATE "orders" SET "createdAt" = NOW() - INTERVAL '2 hours' WHERE "id" = ${order.id}::uuid`;
      await prisma.$executeRaw`UPDATE "payments" SET "updatedAt" = NOW() - INTERVAL '1 hour' WHERE "id" = ${payment.id}::uuid`;
      return order;
    }

    it('keeps an order whose customer attached a receipt, and cancels one without', async () => {
      const kept = await staleManualOrder(true);
      const dropped = await staleManualOrder(false);

      await expect(orders.expireUnpaid(30)).resolves.toBe(1);

      expect((await prisma.order.findUniqueOrThrow({ where: { id: kept.id } })).status).toBe('PENDING_PAYMENT');
      expect((await prisma.order.findUniqueOrThrow({ where: { id: dropped.id } })).status).toBe('CANCELLED');
    });
  });

  // ───────────── 7) شراء معلّق عند المورّد ─────────────
  describe('a supplier purchase left unconfirmed', () => {
    function engineWith(adapter: Record<string, unknown>, providerId: string) {
      const registry = {
        candidatesFor: jest.fn().mockResolvedValue([{ providerId, providerSku: 'SKU', providerCost: '0.8' }]),
        credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {}, code: 'p' }),
      };
      const metrics = {
        providerCalls: { inc: jest.fn() }, providerDuration: { startTimer: jest.fn(() => jest.fn()) },
        providerFailovers: { inc: jest.fn() }, fulfilmentAttempts: { inc: jest.fn() },
      };
      const tracing = { withSpan: (_n: string, _a: unknown, fn: (s: any) => Promise<unknown>) => fn({ setAttribute: jest.fn() }) };
      return new ProviderEngine(prisma, registry as any, crypto, metrics as any, tracing as any);
    }

    async function stuckOrder() {
      const provider = await prisma.provider.create({ data: { code: `p-${seq++}`, name: 'P', baseUrl: 'https://provider.test', apiKeyEnc: 'x' } });
      const order = await newOrder('PROCESSING', 'PROCESSING');
      const itemId = order.items[0].id;
      await newPayment(order.id, 'WALLET', 'CAPTURED');
      await prisma.orderItem.update({ where: { id: itemId }, data: { fulfilledByProviderId: provider.id } });
      // مهلة عند المورّد: طلب أُرسل ولم يُعرف مصيره
      const key = `K-${Date.now()}-${seq++}`;
      await prisma.providerCall.create({
        data: {
          providerId: provider.id, orderItemId: itemId, endpoint: 'fulfil', idempotencyKey: key,
          requestBody: { sku: 'SKU', quantity: 1, idempotencyKey: key }, responseBody: { order_id: `unconfirmed:${key}` }, success: true,
        },
      });
      // منذ ساعتين، وتوقف عنه الاستعلام الدوري
      await prisma.$executeRaw`UPDATE "order_items" SET "updatedAt" = NOW() - INTERVAL '2 hours' WHERE "id" = ${itemId}::uuid`;
      return { order, itemId, provider };
    }

    it('shows in the attention list, refuses a silent retry, and after the staff close a full refund goes through', async () => {
      const { order, itemId, provider } = await stuckOrder();
      const adapter = { fulfil: jest.fn() };
      const engine = engineWith(adapter, provider.id);

      // 1) يظهر للمالك
      const attention = await orders.attention();
      expect(attention.stuckSupplier.items.map((i) => i.itemId)).toContain(itemId);
      expect(attention.stuckSupplier.items.find((i) => i.itemId === itemId)).toMatchObject({ unconfirmed: true, order: { id: order.id } });

      // 2) «إعادة المحاولة» لا تعود بصمت «قيد المعالجة»
      await expect(engine.retry(itemId)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ error: 'ITEM_IN_FLIGHT' }) });
      expect(adapter.fulfil).not.toHaveBeenCalled();

      // 3) الاسترجاع الكامل مرفوض ما دام البند معلّقًا
      await expect(refunds.request(order.id, undefined, 'all', adminId)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ITEM_IN_FLIGHT' }),
      });

      // 4) الموظف يغلق الشراء بعد تأكيد المورّد
      await orders.closeSupplierOrder(order.id, itemId, adminId, 'المورّد أكّد عدم التنفيذ');
      const item = await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } });
      expect(item.status).toBe('FAILED');
      expect(item.lastError).toMatch(/^supplier_closed_by_staff/);
      const last = await prisma.providerCall.findFirstOrThrow({ where: { orderItemId: itemId }, orderBy: { createdAt: 'desc' } });
      expect(last).toMatchObject({ endpoint: 'status', success: false, errorCode: 'supplier_closed_by_staff', providerId: provider.id });
      expect(await prisma.auditLog.count({ where: { action: 'orders.close_supplier_order', entityId: itemId } })).toBe(1);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('FAILED');
      expect((await orders.attention()).stuckSupplier.items.map((i) => i.itemId)).not.toContain(itemId);
      // لا يُغلق مرتين
      await expect(orders.closeSupplierOrder(order.id, itemId, adminId)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ITEM_NOT_IN_FLIGHT' }),
      });

      // 5) الاسترجاع الكامل ينجح
      const refund = await refunds.request(order.id, undefined, 'supplier never delivered', adminId);
      await refunds.process(refund.id, adminId);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('REFUNDED');
      expect(await prisma.walletTransaction.count({ where: { referenceId: refund.id, type: 'REFUND' } })).toBe(1);
      expect(await wallet.findDrift()).toHaveLength(0);
    });

    it('after the staff close a new purchase is allowed, with a fresh key at the same supplier', async () => {
      const { order, itemId, provider } = await stuckOrder();
      await orders.closeSupplierOrder(order.id, itemId, adminId);
      const adapter = {
        fulfil: jest.fn(() => Promise.resolve({ status: 'DELIVERED' as const, providerRef: 'ext-2', results: [{ resultType: 'code' as const, value: 'C-2' }], raw: {} })),
      };
      const engine = engineWith(adapter, provider.id);

      await expect(engine.retry(itemId)).resolves.toMatchObject({ status: 'DELIVERED' });
      const first = await prisma.providerCall.findFirstOrThrow({ where: { orderItemId: itemId, endpoint: 'fulfil' }, orderBy: { createdAt: 'asc' } });
      expect((adapter.fulfil.mock.calls[0] as any[])[0].idempotencyKey).not.toBe(first.idempotencyKey);
    });

    it('a worker that crashed between the claim and the supplier call leaves an item staff can close', async () => {
      const order = await newOrder('PROCESSING', 'PROCESSING');
      const itemId = order.items[0].id;
      await prisma.$executeRaw`UPDATE "order_items" SET "updatedAt" = NOW() - INTERVAL '2 hours' WHERE "id" = ${itemId}::uuid`;

      expect((await orders.attention()).stuckSupplier.items.find((i) => i.itemId === itemId)).toMatchObject({ unconfirmed: false });
      await orders.closeSupplierOrder(order.id, itemId, adminId);
      expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } })).status).toBe('FAILED');
      expect(await prisma.providerCall.count({ where: { orderItemId: itemId } })).toBe(0);
    });

    it('a full refund racing a supplier purchase never leaves a refunded order with a purchase made after it', async () => {
      const provider = await prisma.provider.create({ data: { code: `p-${seq++}`, name: 'P', baseUrl: 'https://provider.test', apiKeyEnc: 'x' } });
      for (let i = 0; i < 4; i++) {
        const order = await newOrder('PAID', 'PENDING');
        await newPayment(order.id, 'WALLET', 'CAPTURED');
        const refund = await refunds.request(order.id, undefined, 'race', adminId);
        const adapter = { fulfil: jest.fn(() => Promise.resolve({ status: 'PENDING' as const, providerRef: 'ext-r', raw: { order_id: 'ext-r' } })) };
        const engine = engineWith(adapter, provider.id);

        await Promise.allSettled([refunds.process(refund.id, adminId), engine.fulfilItem(order.items[0].id)]);

        const final = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true } });
        if (final.status === 'REFUNDED') {
          expect(adapter.fulfil).not.toHaveBeenCalled();
          expect(final.items[0].status).not.toBe('PROCESSING');
        } else {
          expect(final.items[0].status).toBe('PROCESSING');
          expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe('REQUESTED');
        }
      }
      expect(await wallet.findDrift()).toHaveLength(0);
    });
  });

  // ───────────── 8) تحويل يدوي بإيصال لم يُرسل مرجعه ─────────────
  describe('a manual transfer still INITIATED but with its receipt uploaded', () => {
    async function withProof() {
      const order = await newOrder();
      const payment = await newPayment(order.id, 'MANUAL', 'INITIATED');
      await prisma.upload.create({
        data: { kind: 'payment_proof', mime: 'image/jpeg', size: 3, data: new Uint8Array([0xff, 0xd8, 0xff]), userId, paymentId: payment.id },
      });
      return order;
    }

    it('blocks a wallet payment for the same order', async () => {
      const order = await withProof();
      await expect(payments.initiate(order.id, userId, 'WALLET' as any)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'PAYMENT_UNDER_REVIEW' }),
      });
      expect(await prisma.walletTransaction.count({ where: { userId, type: 'ORDER_PAYMENT' } })).toBe(0);
    });

    it('blocks a staff cancel', async () => {
      const order = await withProof();
      await expect(orders.cancelUnpaid(order.id, 'x', adminId)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'PAYMENT_UNDER_REVIEW' }),
      });
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING_PAYMENT');
    });

    it('an INITIATED transfer without a receipt does not block either', async () => {
      const order = await newOrder();
      await newPayment(order.id, 'MANUAL', 'INITIATED');
      await expect(payments.initiate(order.id, userId, 'WALLET' as any)).resolves.toMatchObject({ status: 'CAPTURED' });
    });
  });
  // ───────────── 9) متابعات المال: الإيصال بعد الدفع، والإيصال دون مرجع، والاسترجاع بعد البوابة ─────────────
  describe('money follow-ups', () => {
    const JPEG = { buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]), size: 6 };
    let withUploads: PaymentsService;

    beforeAll(() => {
      const metrics = { paymentsTotal: { inc: jest.fn() }, orderValue: { inc: jest.fn() }, webhooksTotal: { inc: jest.fn() } };
      withUploads = new PaymentsService(
        prisma, {} as any, new OutboxService(prisma), metrics as any, { record: jest.fn() } as any, {} as any, new UploadsService(prisma), wallet,
      );
    });

    it('refuses a receipt for a transfer once the order was paid from the wallet, and stores nothing', async () => {
      const order = await newOrder();
      const transfer = await newPayment(order.id, 'MANUAL', 'INITIATED');
      await expect(withUploads.initiate(order.id, userId, 'WALLET' as any)).resolves.toMatchObject({ status: 'CAPTURED' });

      await expect(withUploads.attachProof(transfer.id, userId, JPEG)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ORDER_NOT_AWAITING_PAYMENT' }),
      });
      expect(await prisma.upload.count({ where: { paymentId: transfer.id } })).toBe(0);
    });

    it('a receipt racing a wallet payment: either the receipt blocks the wallet, or the wallet wins and no receipt is stored', async () => {
      for (let i = 0; i < 4; i++) {
        const order = await newOrder();
        const transfer = await newPayment(order.id, 'MANUAL', 'INITIATED');
        const [proof, paid] = await Promise.allSettled([
          withUploads.attachProof(transfer.id, userId, JPEG),
          withUploads.initiate(order.id, userId, 'WALLET' as any),
        ]);
        const final = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
        const stored = await prisma.upload.count({ where: { paymentId: transfer.id } });
        if (final.status === 'PAID') {
          expect(err(proof)).toBe('ORDER_NOT_AWAITING_PAYMENT');
          expect(stored).toBe(0);
        } else {
          expect(proof.status).toBe('fulfilled');
          expect(err(paid)).toBe('PAYMENT_UNDER_REVIEW');
          expect(stored).toBe(1);
        }
      }
    });

    it('a second receipt never deletes the first: both are kept, the newest is the current one', async () => {
      const order = await newOrder();
      const transfer = await newPayment(order.id, 'MANUAL', 'INITIATED');
      const PNG = { buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), size: 10 };
      const first = await withUploads.attachProof(transfer.id, userId, JPEG);
      const second = await withUploads.attachProof(transfer.id, userId, PNG);

      // الإيصالان محفوظان في قاعدة البيانات
      const kept = await prisma.upload.findMany({ where: { paymentId: transfer.id, kind: 'payment_proof' }, select: { id: true } });
      expect(kept.map((u) => u.id).sort()).toEqual([first.proofId, second.proofId].sort());
      // الحالي هو الأحدث، والسابق يُفتح برقمه لهذه الدفعة فقط
      await expect(withUploads.proof(transfer.id)).resolves.toMatchObject({ mime: 'image/png' });
      await expect(withUploads.proof(transfer.id, first.proofId)).resolves.toMatchObject({ mime: 'image/jpeg' });
      const other = await newPayment((await newOrder()).id, 'MANUAL', 'INITIATED');
      await expect(withUploads.proof(other.id, first.proofId)).rejects.toThrow('No receipt');
    });

    it('receipts racing at the cap never exceed 10 and every earlier one is kept', async () => {
      const order = await newOrder();
      const transfer = await newPayment(order.id, 'MANUAL', 'INITIATED');
      const earlier: string[] = [];
      for (let i = 0; i < MAX_PROOFS_PER_PAYMENT - 1; i++) earlier.push((await withUploads.attachProof(transfer.id, userId, JPEG)).proofId);

      // خمس رفعات متزامنة والمتبقي مكان واحد: يُقبل واحد بالضبط تحت قفل الطلب
      const results = await Promise.allSettled(Array.from({ length: 5 }, () => withUploads.attachProof(transfer.id, userId, JPEG)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results) if (r.status === 'rejected') expect(err(r)).toBe('PROOF_LIMIT_REACHED');

      const kept = await prisma.upload.findMany({ where: { paymentId: transfer.id, kind: 'payment_proof' }, select: { id: true } });
      expect(kept).toHaveLength(MAX_PROOFS_PER_PAYMENT);
      expect(kept.map((u) => u.id)).toEqual(expect.arrayContaining(earlier));
    });

    it('an INITIATED transfer with a receipt reaches the owner (queue and attention list) and can be approved', async () => {
      const order = await newOrder();
      const transfer = await newPayment(order.id, 'MANUAL', 'INITIATED');
      await withUploads.attachProof(transfer.id, userId, JPEG);
      const bare = await newPayment((await newOrder()).id, 'MANUAL', 'INITIATED');

      const queue = await withUploads.listManualPending();
      expect(queue.find((p) => p.id === transfer.id)).toMatchObject({ awaitingReference: true });
      expect(queue.map((p) => p.id)).not.toContain(bare.id);

      // بعد مهلة التأخير يظهر في قائمة «يحتاج انتباهك» موسومًا بأنه بلا مرجع
      await prisma.$executeRaw`UPDATE "payments" SET "updatedAt" = NOW() - INTERVAL '1 hour' WHERE "id" IN (${transfer.id}::uuid, ${bare.id}::uuid)`;
      const attention = await orders.attention(15);
      expect(attention.waitingTransfers.items.find((p) => p.paymentId === transfer.id)).toMatchObject({ awaitingReference: true });
      expect(attention.waitingTransfers.items.map((p) => p.paymentId)).not.toContain(bare.id);
      expect((await orders.findOneAdmin(order.id)).payments.find((p) => p.id === transfer.id)).toMatchObject({ hasProof: true });

      await expect(withUploads.approveManual(transfer.id, adminId)).resolves.toEqual({ status: 'CAPTURED' });
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PAID');
      await expect(withUploads.approveManual(bare.id, adminId)).rejects.toThrow('submitted its reference');
    });

    it('a card refund already sent by the gateway settles even if an item left for the supplier meanwhile, and warns the owner', async () => {
      const order = await newOrder('PAID', 'PENDING');
      const card = await prisma.payment.create({
        data: {
          orderId: order.id, userId, gateway: 'STRIPE', status: 'CAPTURED', amount: 40, currency: 'MRU', baseCurrency: 'USD',
          fxRate: 39.8, amountBase: 1.01, capturedAt: new Date(), gatewayRef: `pi_${Date.now()}_${seq++}`,
        },
      });
      const staffEvents = { refundRequested: jest.fn(), refundClosed: jest.fn(), refundedWithItemInFlight: jest.fn() };
      // المورّد يستلم البند بين الفحص المبكر ونداء البوابة
      const gateway = {
        refund: jest.fn(async () => {
          await prisma.orderItem.update({ where: { id: order.items[0].id }, data: { status: 'PROCESSING' } });
          await prisma.order.update({ where: { id: order.id }, data: { status: 'PROCESSING' } });
          return { gatewayRef: 're_1' };
        }),
      };
      const viaCard = new RefundsService(prisma, wallet, { get: () => gateway } as any, new OutboxService(prisma), staffEvents as any);

      const refund = await viaCard.request(order.id, undefined, 'customer asked', adminId);
      await expect(viaCard.process(refund.id, adminId)).resolves.toMatchObject({ status: 'PROCESSED', gatewayRef: 're_1' });

      expect(gateway.refund).toHaveBeenCalledTimes(1);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('REFUNDED');
      expect((await prisma.payment.findUniqueOrThrow({ where: { id: card.id } })).status).toBe('REFUNDED');
      expect(staffEvents.refundedWithItemInFlight).toHaveBeenCalledWith({ refundId: refund.id, orderId: order.id, orderNumber: order.orderNumber });
      // لا شيء في المحفظة: المال عاد إلى البطاقة
      expect(await prisma.walletTransaction.count({ where: { referenceId: refund.id } })).toBe(0);

      // البند لا يُنسى: يظهر في «معلّق عند المورّد» بعد المهلة، ويغلقه المالك على الطلب المسترجَع
      const itemId = order.items[0].id;
      await prisma.$executeRaw`UPDATE "order_items" SET "updatedAt" = NOW() - INTERVAL '2 hours' WHERE "id" = ${itemId}::uuid`;
      expect((await orders.attention()).stuckSupplier.items.find((i) => i.itemId === itemId)).toMatchObject({ order: { id: order.id, status: 'REFUNDED' } });
      await orders.closeSupplierOrder(order.id, itemId, adminId);
      expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } })).status).toBe('FAILED');
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('REFUNDED');
      expect((await orders.attention()).stuckSupplier.items.map((i) => i.itemId)).not.toContain(itemId);
    });

    it('a transfer report racing the approval of an INITIATED transfer with a receipt: captured once, order paid, nothing undone', async () => {
      const manual = {
        accounts: jest.fn().mockResolvedValue([
          { id: 'acc1', method: 'Bankily', countries: ['MR'], accountName: 'P', accountNumber: '1', kind: 'mobile', enabled: true },
        ]),
      };
      const metrics = { paymentsTotal: { inc: jest.fn() }, orderValue: { inc: jest.fn() }, webhooksTotal: { inc: jest.fn() } };
      const svc = new PaymentsService(
        prisma, {} as any, new OutboxService(prisma), metrics as any, new AuditService(prisma), manual as any, new UploadsService(prisma), wallet,
      );
      for (let i = 0; i < 4; i++) {
        const order = await newOrder();
        const transfer = await newPayment(order.id, 'MANUAL', 'INITIATED');
        await svc.attachProof(transfer.id, userId, JPEG);

        const [reported, approved] = await Promise.allSettled([
          svc.submitTransfer(transfer.id, userId, { accountId: 'acc1', payerPhone: '22244455', reference: `TX-${i}` }),
          svc.approveManual(transfer.id, adminId),
        ]);
        expect(approved).toMatchObject({ status: 'fulfilled', value: { status: 'CAPTURED' } });

        const after = await prisma.payment.findUniqueOrThrow({ where: { id: transfer.id } });
        expect(after.status).toBe('CAPTURED');
        expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PAID');
        const raw = after.rawResponse as { review?: { decision?: string }; transfer?: { reference?: string } };
        expect(raw.review?.decision).toBe('approved');
        if (reported.status === 'fulfilled') {
          // الإبلاغ سبق: بياناته محفوظة بجانب الموافقة
          expect(raw.transfer?.reference).toBe(`TX-${i}`);
        } else {
          expect(['ORDER_NOT_AWAITING_PAYMENT', 'PAYMENT_ALREADY_REVIEWED']).toContain(err(reported));
        }
        // موافقة ثانية لا تُنحّي الدفعة الوحيدة الحقيقية
        await expect(svc.approveManual(transfer.id, adminId)).resolves.toEqual({ status: 'CAPTURED' });
        expect((await prisma.payment.findUniqueOrThrow({ where: { id: transfer.id } })).status).toBe('CAPTURED');
        expect(await prisma.payment.count({ where: { orderId: order.id, failureCode: 'duplicate_payment' } })).toBe(0);
        expect(await prisma.auditLog.count({ where: { action: 'payments.manual.approve', entityId: transfer.id } })).toBe(1);
      }
    });

    it('approving a rejected transfer is refused with its real state, and nothing is audited', async () => {
      const order = await newOrder();
      const transfer = await newPayment(order.id, 'MANUAL', 'AUTHORIZED');
      const metrics = { paymentsTotal: { inc: jest.fn() }, orderValue: { inc: jest.fn() }, webhooksTotal: { inc: jest.fn() } };
      const svc = new PaymentsService(
        prisma, {} as any, new OutboxService(prisma), metrics as any, new AuditService(prisma), {} as any, new UploadsService(prisma), wallet,
      );
      await svc.rejectManual(transfer.id, 'لم يصل', adminId);
      await expect(svc.approveManual(transfer.id, adminId)).rejects.toMatchObject({
        status: 409, response: expect.objectContaining({ error: 'PAYMENT_ALREADY_REJECTED' }),
      });
      expect((await prisma.payment.findUniqueOrThrow({ where: { id: transfer.id } })).status).toBe('FAILED');
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING_PAYMENT');
      expect(await prisma.auditLog.count({ where: { action: 'payments.manual.approve', entityId: transfer.id } })).toBe(0);
    });

    it('a wallet refund still waits for the item with the supplier (nothing has left yet)', async () => {
      const order = await newOrder('PAID', 'PENDING');
      await newPayment(order.id, 'WALLET', 'CAPTURED');
      const refund = await refunds.request(order.id, undefined, 'x', adminId);
      await prisma.orderItem.update({ where: { id: order.items[0].id }, data: { status: 'PROCESSING' } });
      await expect(refunds.process(refund.id, adminId)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ITEM_IN_FLIGHT' }) });
      expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe('REQUESTED');
    });

    it('refuses to close a supplier purchase sent less than 10 minutes ago (409 ITEM_TOO_RECENT)', async () => {
      const order = await newOrder('PROCESSING', 'PROCESSING');
      const itemId = order.items[0].id;
      await expect(orders.closeSupplierOrder(order.id, itemId, adminId)).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ error: 'ITEM_TOO_RECENT' }),
      });
      expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } })).status).toBe('PROCESSING');

      await prisma.$executeRaw`UPDATE "order_items" SET "updatedAt" = NOW() - INTERVAL '11 minutes' WHERE "id" = ${itemId}::uuid`;
      await orders.closeSupplierOrder(order.id, itemId, adminId);
      expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId } })).status).toBe('FAILED');
    });
  });
});
