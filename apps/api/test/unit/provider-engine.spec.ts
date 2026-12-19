import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { FulfilOutcome } from '../../src/modules/providers/adapters/provider-adapter.interface';

const delivered = (ref = 'ext-1'): FulfilOutcome => ({
  status: 'DELIVERED', providerRef: ref, results: [{ resultType: 'code', value: 'ABC-123' }], raw: {},
});
const retryable = (): FulfilOutcome => ({
  status: 'FAILED', errorCode: 'temporary_failure', errorMessage: 'busy', retryable: true, raw: {},
});
const permanent = (): FulfilOutcome => ({
  status: 'FAILED', errorCode: 'invalid_player_id', errorMessage: 'no such player', retryable: false, raw: {},
});

describe('ProviderEngine', () => {
  let prisma: any;
  let registry: any;
  let crypto: any;
  let metrics: any;
  let tracing: any;
  let engine: ProviderEngine;
  let primary: any;
  let secondary: any;

  beforeEach(() => {
    primary = { code: 'fazercards', fulfil: jest.fn() };
    secondary = { code: 'foxreload', fulfil: jest.fn() };

    prisma = {
      orderItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [],
          // دفع الزبون 10 بعملة الأساس للقطعة
          unitPrice: '10.0000', order: { fxRate: '1' },
        }),
        update: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn().mockResolvedValue({ orderId: 'o-1' }),
        findFirst: jest.fn().mockResolvedValue({ orderId: 'o-1', status: 'FAILED' }),
        count: jest.fn().mockResolvedValue(1),
      },
      providerCall: {
        create: jest.fn().mockResolvedValue({}),
        // لا طلب مفتوح عند أي مورّد، ولا رفض سابق
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
      },
      provider: { update: jest.fn().mockResolvedValue({}) },
      productProvider: { findMany: jest.fn(), findFirst: jest.fn() },
      orderResult: { createMany: jest.fn().mockResolvedValue({}) },
      // التسليم يقفل الطلب ويعيد قراءة حالته
      order: { findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'PROCESSING' }) },
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn((fn: (client: unknown) => unknown) => fn(prisma)),
    };

    registry = {
      candidatesFor: jest.fn().mockResolvedValue([
        { providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8', priority: 0 },
        { providerId: 'prov-2', providerSku: 'sku-a', providerCost: '8.2', priority: 1 },
      ]),
      credentialsFor: jest.fn((id: string) =>
        Promise.resolve(
          id === 'prov-1'
            ? { adapter: primary, creds: {}, code: 'fazercards' }
            : { adapter: secondary, creds: {}, code: 'foxreload' },
        ),
      ),
    };
    crypto = { sha256: (v: string) => `h(${v})`, encrypt: (v: string) => `enc(${v})`, decrypt: (v: string) => v };
    metrics = {
      providerCalls: { inc: jest.fn() },
      providerDuration: { startTimer: jest.fn(() => jest.fn()) },
      providerFailovers: { inc: jest.fn() },
      fulfilmentAttempts: { inc: jest.fn() },
    };

    // TracingService is stubbed rather than real: the unit tier must not
    // depend on an OTel SDK being initialised.
    tracing = {
      withSpan: (_n: string, _a: unknown, fn: (span: any) => Promise<unknown>) =>
        fn({ setAttribute: jest.fn(), recordException: jest.fn(), setStatus: jest.fn() }),
      traceId: () => undefined,
    };

    engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing);
  });

  it('delivers via the primary and never touches the secondary', async () => {
    primary.fulfil.mockResolvedValue(delivered());

    const result = await engine.fulfilItem('item-1');

    expect(result.status).toBe('DELIVERED');
    expect(secondary.fulfil).not.toHaveBeenCalled();
    expect(metrics.providerFailovers.inc).not.toHaveBeenCalled();
  });

  describe('login top-ups (customer email/password)', () => {
    const loginItem = (password: string) => ({
      id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 1, attemptCount: 1, unitPrice: '10.0000', order: { fxRate: '1' },
      inputs: [
        { fieldKey: 'email', value: 'enc(me@example.com)', isSensitive: true },
        { fieldKey: 'password', value: password, isSensitive: true },
        { fieldKey: 'login_consent', value: 'yes', isSensitive: false },
      ],
    });

    it('decrypts only at purchase, sends to the supplier, and never stores the secret in provider_calls', async () => {
      crypto.decrypt = (v: string) => v.replace(/^enc\((.*)\)$/, '$1');
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(loginItem('enc(S3cret!pw)'));
      primary.fulfil.mockResolvedValue({
        status: 'FAILED', errorCode: 'bad_login', errorMessage: 'login S3cret!pw refused for me@example.com', retryable: false,
        raw: { echo: { password: 'S3cret!pw' } },
      });
      await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0].inputs).toEqual({ email: 'me@example.com', password: 'S3cret!pw', login_consent: 'yes' });
      const stored = JSON.stringify(prisma.providerCall.create.mock.calls);
      expect(stored).not.toContain('S3cret!pw');
      expect(stored).not.toContain('me@example.com');
      expect(stored).toContain('***');
    });

    it('a purged secret is never decrypted nor sent', async () => {
      crypto.decrypt = jest.fn((v: string) => v.replace(/^enc\((.*)\)$/, '$1'));
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(loginItem('[purged]'));
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0].inputs).toEqual({ email: 'me@example.com', login_consent: 'yes' });
      expect(crypto.decrypt).not.toHaveBeenCalledWith('[purged]');
    });

    it('purges the secrets as soon as the item is delivered', async () => {
      const sensitive = { purgeItem: jest.fn().mockResolvedValue(2) };
      engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, undefined, sensitive as any);
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(loginItem('enc(S3cret!pw)'));
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');
      expect(sensitive.purgeItem).toHaveBeenCalledWith('item-1');
    });
  });

  describe('supplier balance (always, owner 19 Dec 2026)', () => {
    const now = () => new Date();
    it('skips a supplier whose known balance does not cover the cost and buys from the funded one', async () => {
      registry.candidatesFor.mockResolvedValue([
        { providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8', priority: 0, provider: { code: 'bulkepin', balance: 2, balanceCurrency: 'USD', balanceAt: now() } },
        { providerId: 'prov-2', providerSku: 'sku-a', providerCost: '8.2', priority: 1, provider: { code: 'fazercards', balance: 100, balanceCurrency: 'USD', balanceAt: now() } },
      ]);
      secondary.fulfil.mockResolvedValue(delivered('ext-2'));
      const result = await engine.fulfilItem('item-1');
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(result).toMatchObject({ status: 'DELIVERED', providerId: 'prov-2' });
    });

    it('an unknown balance at a supplier that reports it counts as insufficient; nobody funded → fails without buying', async () => {
      registry.candidatesFor.mockResolvedValue([
        { providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8', priority: 0, provider: { code: 'reloadly', balance: 0, balanceCurrency: null, balanceAt: null } },
        { providerId: 'prov-2', providerSku: 'sku-a', providerCost: '8.2', priority: 1, provider: { code: 'fazercards', balance: 100, balanceCurrency: 'USD', balanceAt: new Date(Date.now() - 3600_000) } },
      ]);
      await engine.fulfilItem('item-1');
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(secondary.fulfil).not.toHaveBeenCalled();
      expect(JSON.stringify(prisma.orderItem.updateMany.mock.calls)).toContain('balance_short');
    });

    it('needs the balance for the whole quantity', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
        id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 3, attemptCount: 1, inputs: [], unitPrice: '10.0000', order: { fxRate: '1' },
      });
      registry.candidatesFor.mockResolvedValue([
        { providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8', priority: 0, provider: { code: 'bulkepin', balance: 20, balanceCurrency: 'USD', balanceAt: now() } },
      ]);
      await engine.fulfilItem('item-1');
      expect(primary.fulfil).not.toHaveBeenCalled();
    });
  });

  it('fails over to the secondary on a retryable error', async () => {
    primary.fulfil.mockResolvedValue(retryable());
    secondary.fulfil.mockResolvedValue(delivered('ext-2'));

    const result = await engine.fulfilItem('item-1');

    expect(result.status).toBe('DELIVERED');
    expect(result.providerId).toBe('prov-2');
    expect(metrics.providerFailovers.inc).toHaveBeenCalledWith({
      from_provider: 'fazercards', to_provider: 'foxreload',
    });
  });

  it('stops on a non-retryable error instead of paying a second provider', async () => {
    primary.fulfil.mockResolvedValue(permanent());

    const result = await engine.fulfilItem('item-1');

    expect(result.status).toBe('FAILED');
    // The critical assertion: a bad player ID must not trigger a second purchase.
    expect(secondary.fulfil).not.toHaveBeenCalled();
  });

  it('claims only items whose order is paid, so nothing is bought for an unpaid order', async () => {
    primary.fulfil.mockResolvedValue(delivered());
    await engine.fulfilItem('item-1');
    const claim = prisma.orderItem.updateMany.mock.calls[0][0];
    expect(claim.where.order.is.paidAt).toEqual({ not: null });
    for (const s of ['PENDING_PAYMENT', 'COMPLETED', 'CANCELLED', 'REFUNDED']) expect(claim.where.order.is.status.in).not.toContain(s);
  });

  it('claims under the order lock and re-reads the order first, so a refund cannot slip between', async () => {
    primary.fulfil.mockResolvedValue(delivered());
    await engine.fulfilItem('item-1');
    const lock = prisma.$queryRawUnsafe.mock.invocationCallOrder[0];
    const reread = prisma.order.findUniqueOrThrow.mock.invocationCallOrder[0];
    const claim = prisma.orderItem.updateMany.mock.invocationCallOrder[0];
    expect(prisma.$queryRawUnsafe.mock.calls[0]).toEqual([expect.stringContaining('"orders"'), 'o-1']);
    expect(lock).toBeLessThan(reread);
    expect(reread).toBeLessThan(claim);
  });

  it('claims nothing when the order was refunded while waiting for the lock', async () => {
    prisma.order.findUniqueOrThrow.mockResolvedValue({ status: 'REFUNDED' });
    const result = await engine.fulfilItem('item-1');
    expect(result.status).toBe('PROCESSING');
    expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
    expect(primary.fulfil).not.toHaveBeenCalled();
  });

  it('operator retry on an item still with the supplier is a clear 409, not a silent "processing"', async () => {
    prisma.orderItem.findFirst.mockResolvedValue({ orderId: 'o-1', status: 'PROCESSING' });
    await expect(engine.retry('item-1')).rejects.toMatchObject({ status: 409, response: { error: 'ITEM_IN_FLIGHT' } });
    expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
    expect(primary.fulfil).not.toHaveBeenCalled();
  });

  it('operator retry on an item already delivered is refused', async () => {
    prisma.orderItem.findFirst.mockResolvedValue({ orderId: 'o-1', status: 'DELIVERED' });
    await expect(engine.retry('item-1')).rejects.toMatchObject({ response: { error: 'ITEM_NOT_RETRYABLE' } });
    expect(primary.fulfil).not.toHaveBeenCalled();
  });

  it('operator retry on an unpaid or settled order is refused before any supplier call', async () => {
    prisma.orderItem.findFirst.mockResolvedValue(null);
    await expect(engine.retry('item-1')).rejects.toMatchObject({ response: { error: 'ORDER_NOT_RETRYABLE' } });
    expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
    expect(primary.fulfil).not.toHaveBeenCalled();
  });

  it('operator retry on an unknown item is a 404', async () => {
    prisma.orderItem.findFirst.mockResolvedValue(null);
    prisma.orderItem.count.mockResolvedValue(0);
    await expect(engine.retry('nope')).rejects.toMatchObject({ status: 404 });
  });

  it('operator retry on a paid order goes through to fulfilment and reports the order', async () => {
    primary.fulfil.mockResolvedValue(delivered());
    const result = await engine.retry('item-1');
    expect(primary.fulfil).toHaveBeenCalledTimes(1);
    expect(result.orderId).toBe('o-1');
  });

  it('refuses to start when another worker already claimed the item', async () => {
    prisma.orderItem.updateMany.mockResolvedValue({ count: 0 });

    const result = await engine.fulfilItem('item-1');

    expect(result.status).toBe('PROCESSING');
    expect(primary.fulfil).not.toHaveBeenCalled();
  });

  it('sends a stable idempotency key so a retried call is not a second purchase', async () => {
    primary.fulfil.mockResolvedValue(delivered());
    await engine.fulfilItem('item-1');
    const firstKey = primary.fulfil.mock.calls[0][0].idempotencyKey;

    // المحاولة التالية (attemptCount يزيد عند كل حجز) تُرسل المفتاح نفسه
    const item = await prisma.orderItem.findUniqueOrThrow();
    prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ ...item, attemptCount: 2 });
    primary.fulfil.mockClear();
    await engine.fulfilItem('item-1');
    const secondKey = primary.fulfil.mock.calls[0][0].idempotencyKey;

    expect(firstKey).toBe(secondKey);
    expect(firstKey).toBe('h(item-1:prov-1)'); // البند والمورّد فقط
  });

  it('renews the key only after the supplier explicitly refused this item', async () => {
    prisma.providerCall.count.mockResolvedValue(1);
    primary.fulfil.mockResolvedValue(delivered());
    await engine.fulfilItem('item-1');
    // رفض صريح من المورّد، أو إغلاق الموظف بعد تأكيد المورّد عدم التنفيذ
    expect(prisma.providerCall.count).toHaveBeenCalledWith({
      where: {
        orderItemId: 'item-1', providerId: 'prov-1',
        OR: [{ endpoint: 'fulfil', success: false }, { endpoint: 'status', errorCode: 'supplier_closed_by_staff' }],
      },
    });
    expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('h(item-1:prov-1:r1)');
  });

  it('records every attempt, including failures', async () => {
    primary.fulfil.mockResolvedValue(retryable());
    secondary.fulfil.mockResolvedValue(retryable());

    await engine.fulfilItem('item-1');

    expect(prisma.providerCall.create).toHaveBeenCalledTimes(2);
  });

  it('an adapter that throws leaves the order unconfirmed at that supplier: no second purchase elsewhere', async () => {
    primary.fulfil.mockRejectedValue(new Error('socket hang up'));
    secondary.fulfil.mockResolvedValue(delivered());

    const result = await engine.fulfilItem('item-1');

    expect(result).toMatchObject({ status: 'PROCESSING', providerId: 'prov-1', providerRef: 'unconfirmed:h(item-1:prov-1)' });
    expect(secondary.fulfil).not.toHaveBeenCalled();
    // شرطي: لا يُقلب بند سلّمه موظف يدويًا أثناء ذلك إلى «قيد المعالجة»
    expect(prisma.orderItem.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'item-1', status: 'PROCESSING' }, data: { fulfilledByProviderId: 'prov-1' },
    });
    expect(prisma.orderItem.update).not.toHaveBeenCalled();
    // المرجع غير المؤكد محفوظ ليحلّه الاستعلام الدوري
    expect(prisma.providerCall.create.mock.calls[0][0].data).toMatchObject({
      success: true, responseBody: { order_id: 'unconfirmed:h(item-1:prov-1)' },
    });
  });

  it('a timeout reported by the adapter (unconfirmed) is pending, not a failover, and the supplier is marked unhealthy', async () => {
    primary.fulfil.mockResolvedValue({ status: 'PENDING', providerRef: 'unconfirmed:k', raw: { order_id: 'unconfirmed:k' } });
    secondary.fulfil.mockResolvedValue(delivered());

    const result = await engine.fulfilItem('item-1');

    expect(result.status).toBe('PROCESSING');
    expect(secondary.fulfil).not.toHaveBeenCalled();
    expect(metrics.providerFailovers.inc).not.toHaveBeenCalled();
    expect(prisma.provider.update).toHaveBeenCalledWith({ where: { id: 'prov-1' }, data: { isHealthy: false } });
  });

  it('stores a repeated key without breaking the unique column (key kept in the request body)', async () => {
    prisma.providerCall.create
      .mockRejectedValueOnce(Object.assign(new Error('Unique constraint'), { code: 'P2002' }))
      .mockResolvedValueOnce({});
    primary.fulfil.mockResolvedValue(delivered());

    expect((await engine.fulfilItem('item-1')).status).toBe('DELIVERED');
    const [first, second] = prisma.providerCall.create.mock.calls.map((c: any[]) => c[0].data);
    expect(first.idempotencyKey).toBe('h(item-1:prov-1)');
    expect(second.idempotencyKey).toBeNull();
    expect(second.requestBody.idempotencyKey).toBe('h(item-1:prov-1)');
  });

  it('a non-unique database error while recording still surfaces', async () => {
    prisma.providerCall.create.mockRejectedValue(new Error('db down'));
    primary.fulfil.mockResolvedValue(delivered());
    await expect(engine.fulfilItem('item-1')).rejects.toThrow('db down');
  });

  describe('an order a supplier accepted but never resolved', () => {
    const open = { providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'K-old', requestBody: {} };

    it('manual retry may not force another supplier', async () => {
      prisma.providerCall.findFirst.mockResolvedValue(open);
      await expect(engine.retry('item-1', 'prov-2')).rejects.toMatchObject({ response: { error: 'SUPPLIER_ORDER_OPEN' } });
      expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
      expect(secondary.fulfil).not.toHaveBeenCalled();
    });

    it('a retry asks only the same supplier again, with the key it was sent', async () => {
      prisma.providerCall.findFirst.mockResolvedValue(open);
      prisma.productProvider.findMany.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8' }]);
      primary.fulfil.mockResolvedValue(delivered());

      const result = await engine.retry('item-1');

      expect(result.status).toBe('DELIVERED');
      expect(prisma.productProvider.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { productId: 'p1', providerId: 'prov-1' } }));
      expect(registry.candidatesFor).not.toHaveBeenCalled();
      expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('K-old');
    });

    it('falls back to the key recorded in the request body', async () => {
      prisma.providerCall.findFirst.mockResolvedValue({ ...open, idempotencyKey: null, requestBody: { idempotencyKey: 'K-body' } });
      prisma.productProvider.findMany.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8' }]);
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('K-body');
    });

    it('an unconfirmed order keeps the first-send time the adapter stored, so the re-send window is not reset', async () => {
      prisma.providerCall.findFirst.mockResolvedValue({ ...open, responseBody: { order_id: 'unconfirmed:K-old~t1765000000000' } });
      prisma.productProvider.findMany.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8' }]);
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('K-old~t1765000000000');
    });

    it('an unconfirmed reference that does not belong to the sent key is ignored', async () => {
      prisma.providerCall.findFirst.mockResolvedValue({ ...open, responseBody: { order_id: 'unconfirmed:OTHER~t1765000000000' } });
      prisma.productProvider.findMany.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8' }]);
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('K-old');
    });

    it('a resolved order (explicit failure or a status row last) does not block a new purchase', async () => {
      prisma.providerCall.findFirst.mockResolvedValue({ ...open, endpoint: 'status', success: false });
      primary.fulfil.mockResolvedValue(delivered());
      await engine.retry('item-1', 'prov-2').catch(() => undefined);
      expect(prisma.productProvider.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { productId: 'p1', providerId: 'prov-2' } }));
    });
  });

  it('fails cleanly when no healthy provider is configured', async () => {
    registry.candidatesFor.mockResolvedValue([]);

    const result = await engine.fulfilItem('item-1');
    expect(result.status).toBe('FAILED');
    expect(result.error).toMatch(/No healthy provider/);
  });

  it('encrypts delivered codes before they touch the database', async () => {
    primary.fulfil.mockResolvedValue(delivered());
    await engine.fulfilItem('item-1');

    const [{ data }] = prisma.orderResult.createMany.mock.calls[0];
    expect(data[0].valueEnc).toBe('enc(ABC-123)');
    expect(JSON.stringify(data)).not.toContain('"ABC-123"');
  });

  it('does not attach a second set of codes when staff delivered the item while the supplier was working', async () => {
    primary.fulfil.mockResolvedValue(delivered());
    // الحجز ينجح، ثم يجد التسليم أن البند لم يعد «قيد المعالجة»
    prisma.orderItem.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    await engine.fulfilItem('item-1');
    expect(prisma.orderResult.createMany).not.toHaveBeenCalled();
    expect(prisma.orderItem.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 'item-1', status: 'PROCESSING' } }));
  });

  it('attaches no code when the order was refunded while the supplier was working', async () => {
    primary.fulfil.mockResolvedValue(delivered());
    // مدفوع عند الحجز، ثم استُرجع قبل ردّ المورّد
    prisma.order.findUniqueOrThrow.mockResolvedValueOnce({ status: 'PAID' }).mockResolvedValue({ status: 'REFUNDED' });

    await engine.fulfilItem('item-1');

    expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('"orders"'), 'o-1');
    expect(prisma.orderResult.createMany).not.toHaveBeenCalled();
    // البند لا يُعلَّم «مسلَّمًا»، بل فاشلًا مع السبب
    expect(prisma.orderItem.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { id: 'item-1', status: 'PROCESSING' },
      data: expect.objectContaining({ status: 'FAILED', lastError: expect.stringContaining('order_refunded') }),
    }));
  });

  describe('owner limits', () => {
    /** الزبون دفع هذا السعر للقطعة بعملة الأساس. */
    const paid = (unitPrice: string) => prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
      id: 'item-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice, order: { fxRate: '1' },
    });

    it('passes the agreed cost to the adapter as the most it may pay', async () => {
      registry.candidatesFor.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '0.9900', priority: 0 }]);
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0]).toMatchObject({ providerSku: 'SKU_A', maxUnitCost: 0.99 });
      // recorded with the call, so today's spend never depends on a cost changed later
      expect(prisma.providerCall.create.mock.calls[0][0].data.requestBody).toMatchObject({ quantity: 1, maxUnitCost: 0.99 });
    });

    it('skips a supplier whose daily limit would be passed, and uses the next one', async () => {
      paid('50');
      registry.candidatesFor.mockResolvedValue([
        { providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '30', priority: 0 },
        { providerId: 'prov-2', providerSku: 'sku-a', providerCost: '31', priority: 1 },
      ]);
      registry.credentialsFor.mockImplementation((id: string) =>
        Promise.resolve(
          id === 'prov-1'
            ? { adapter: primary, creds: { config: { dailyLimit: 100 } }, code: 'gamesdrop' }
            : { adapter: secondary, creds: {}, code: 'foxreload' },
        ),
      );
      prisma.$queryRaw = jest.fn().mockResolvedValue([{ spent: '80' }]); // 80 + 30 > 100
      secondary.fulfil.mockResolvedValue(delivered('fox-1'));

      const result = await engine.fulfilItem('item-1');

      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(result).toMatchObject({ status: 'DELIVERED', providerId: 'prov-2' });
    });

    it('with no other supplier, the item fails for manual handling and nothing is bought', async () => {
      paid('50');
      registry.candidatesFor.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '30', priority: 0 }]);
      registry.credentialsFor.mockResolvedValue({ adapter: primary, creds: { config: { dailyLimit: 50 } }, code: 'gamesdrop' });
      prisma.$queryRaw = jest.fn().mockResolvedValue([{ spent: '25' }]);

      const result = await engine.fulfilItem('item-1');

      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(result.status).toBe('FAILED');
      expect(prisma.orderItem.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
        // شرطي: لا يُقلب بند سلّمه موظف
        where: { id: 'item-1', status: { in: ['PENDING', 'PROCESSING'] } },
        data: expect.objectContaining({ status: 'FAILED', lastError: expect.stringContaining('daily_limit') }),
      }));
    });

    it('caps the cost at what this order\'s customer paid (converted to base currency) minus a cent', async () => {
      // رفع المالك التكلفة إلى 6 والسعر معها، لكن هذا الطلب دُفع بالسعر القديم: 240 بعملة سعرها 40 للأساس = 6
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
        id: 'item-1', productId: 'p1', quantity: 2, attemptCount: 1, inputs: [], unitPrice: '240', order: { fxRate: '40' },
      });
      registry.candidatesFor.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '6.5', priority: 0 }]);
      primary.quotesLivePrice = true;
      primary.fulfil.mockResolvedValue(delivered());

      await engine.fulfilItem('item-1');

      expect(primary.fulfil.mock.calls[0][0]).toMatchObject({ maxUnitCost: 5.99, saleCeiling: 5.99 });
      expect(prisma.providerCall.create.mock.calls[0][0].data.requestBody).toMatchObject({ maxUnitCost: 5.99, quantity: 2 });
    });

    it('keeps the agreed cost when it is already below what the customer paid', async () => {
      registry.candidatesFor.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '4', priority: 0 }]);
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0]).toMatchObject({ maxUnitCost: 4, saleCeiling: 9.99 });
    });

    it('a fixed-price supplier above what the customer paid is skipped with below_sale_price, nothing bought', async () => {
      registry.candidatesFor.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '10', priority: 0 }]);

      const result = await engine.fulfilItem('item-1');

      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(result.status).toBe('FAILED');
      expect(prisma.orderItem.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', lastError: expect.stringContaining('below_sale_price') }),
      }));
    });

    it('below_sale_price at one supplier still lets a cheaper one deliver', async () => {
      registry.candidatesFor.mockResolvedValue([
        { providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '12', priority: 0 },
        { providerId: 'prov-2', providerSku: 'sku-a', providerCost: '9', priority: 1 },
      ]);
      secondary.fulfil.mockResolvedValue(delivered('fox-1'));
      const result = await engine.fulfilItem('item-1');
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(result).toMatchObject({ status: 'DELIVERED', providerId: 'prov-2' });
    });

    it('a live-priced supplier gets the call and refuses by itself above the ceiling', async () => {
      registry.candidatesFor.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '12', priority: 0 }]);
      primary.quotesLivePrice = true;
      primary.fulfil.mockResolvedValue({ status: 'FAILED', errorCode: 'below_sale_price', errorMessage: 'too dear', retryable: true, raw: null });
      const result = await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0]).toMatchObject({ maxUnitCost: 9.99, saleCeiling: 9.99 });
      expect(result.status).toBe('FAILED');
    });

    it('under the limit it buys as usual', async () => {
      paid('50');
      registry.candidatesFor.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '30', priority: 0 }]);
      registry.credentialsFor.mockResolvedValue({ adapter: primary, creds: { config: { dailyLimit: 100 } }, code: 'gamesdrop' });
      prisma.$queryRaw = jest.fn().mockResolvedValue([{ spent: '10' }]);
      primary.fulfil.mockResolvedValue(delivered());
      expect((await engine.fulfilItem('item-1')).status).toBe('DELIVERED');
    });
  });

  describe('pollItem', () => {
    const pending = (ref: string, status = 'PROCESSING') => ({
      id: 'item-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice: '10', order: { fxRate: '1' },
      status, fulfilledByProviderId: 'prov-1', providerCalls: [{ responseBody: { order_id: ref } }],
    });

    beforeEach(() => {
      primary.checkStatus = jest.fn();
      prisma.productProvider.findFirst.mockResolvedValue({ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8' });
    });

    describe('login secrets never reach provider_calls, lastError or notices on any path', () => {
      const SECRET = 'S3cret!pw';
      const withLogin = (ref: string) => ({
        ...pending(ref),
        inputs: [{ fieldKey: 'password', value: `enc(${SECRET})`, isSensitive: true }, { fieldKey: 'email', value: 'enc(me@example.com)', isSensitive: true }],
      });
      const leaky = { status: 'FAILED' as const, errorCode: 'supplier_failed', errorMessage: `wrong password ${SECRET} for me@example.com`, retryable: false, raw: { error: SECRET } };
      const stored = () => JSON.stringify([prisma.providerCall.create.mock.calls, prisma.orderItem.updateMany.mock.calls, prisma.orderItem.update.mock.calls]);

      beforeEach(() => {
        crypto.decrypt = (v: string) => v.replace(/^enc\((.*)\)$/, '$1');
      });

      it('poll (checkStatus) scrubs the supplier text and purges on delivery', async () => {
        const sensitive = { purgeItem: jest.fn().mockResolvedValue(2) };
        engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, undefined, sensitive as any);
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue(withLogin('ord-1'));
        primary.checkStatus.mockResolvedValue(leaky);
        await engine.pollItem('item-1');
        expect(stored()).not.toContain(SECRET);
        expect(stored()).not.toContain('me@example.com');
        primary.checkStatus.mockResolvedValue(delivered('ord-1'));
        await engine.pollItem('item-1');
        expect(sensitive.purgeItem).toHaveBeenCalledWith('item-1');
      });

      it('replay by key (lookupByKey) scrubs the supplier text', async () => {
        primary.lookupByKey = jest.fn().mockResolvedValue(leaky);
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue(withLogin('unconfirmed:K1'));
        await engine.pollItem('item-1');
        expect(prisma.providerCall.create).toHaveBeenCalled();
        expect(stored()).not.toContain(SECRET);
      });

      it('replay by re-sending (submit) scrubs the supplier text', async () => {
        primary.fulfil.mockResolvedValue(leaky);
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue(withLogin('unconfirmed:K1'));
        await engine.pollItem('item-1');
        expect(primary.fulfil.mock.calls[0][0].inputs.password).toBe(SECRET);
        expect(stored()).not.toContain(SECRET);
      });
    });

    it('re-sends an unconfirmed order to the same supplier with the same key, never another', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
      primary.fulfil.mockResolvedValue(delivered('ext-9'));

      const result = await engine.pollItem('item-1');

      expect(result.status).toBe('DELIVERED');
      expect(primary.fulfil.mock.calls[0][0]).toMatchObject({ idempotencyKey: 'K1', providerSku: 'SKU_A' });
      expect(primary.checkStatus).not.toHaveBeenCalled();
      expect(secondary.fulfil).not.toHaveBeenCalled();
      expect(prisma.providerCall.create).toHaveBeenCalledTimes(1);
    });

    it('a transport error while re-asking keeps it pending, with no new log row', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
      primary.fulfil.mockResolvedValue({ status: 'FAILED', errorCode: 'transport_error', errorMessage: 'ECONNREFUSED', retryable: true, raw: null });

      expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
      expect(prisma.providerCall.create).not.toHaveBeenCalled();
      expect(prisma.orderItem.updateMany).not.toHaveBeenCalled(); // لا «فشل»
    });

    it('a retryable failure on re-ask (out of stock, price moved) proves nothing about the first order: still unconfirmed', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
      primary.fulfil.mockResolvedValue(retryable());

      expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
      expect(prisma.providerCall.create).not.toHaveBeenCalled();
      expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
    });

    describe('a supplier that can look an order up by our key (GamesDrop)', () => {
      beforeEach(() => {
        primary.lookupByKey = jest.fn();
      });

      it('asks by the key and never places the order again', async () => {
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
        primary.lookupByKey.mockResolvedValue(delivered('gd-1'));

        expect((await engine.pollItem('item-1')).status).toBe('DELIVERED');
        expect(primary.lookupByKey).toHaveBeenCalledWith('K1', {});
        expect(primary.fulfil).not.toHaveBeenCalled();
        expect(prisma.providerCall.create).toHaveBeenCalledTimes(1);
      });

      it('"not found" (retryable) keeps it unconfirmed for staff, with no new log row', async () => {
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
        primary.lookupByKey.mockResolvedValue({ status: 'FAILED', errorCode: 'order_not_found', errorMessage: 'none', retryable: true, raw: {} });

        expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
        expect(primary.fulfil).not.toHaveBeenCalled();
        expect(prisma.providerCall.create).not.toHaveBeenCalled();
        expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
      });

      it('a lookup that learns nothing new (same key back, or it throws) writes nothing', async () => {
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
        primary.lookupByKey.mockResolvedValueOnce({ status: 'PENDING', providerRef: 'tx:K1', raw: { order_id: 'tx:K1' } });
        expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
        primary.lookupByKey.mockRejectedValueOnce(new Error('socket hang up'));
        expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
        expect(prisma.providerCall.create).not.toHaveBeenCalled();
        expect(primary.fulfil).not.toHaveBeenCalled();
      });

      it('a supplier order found and still running is recorded with its real reference', async () => {
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
        primary.lookupByKey.mockResolvedValue({ status: 'PENDING', providerRef: '777', raw: { order_id: '777' } });
        expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
        expect(prisma.providerCall.create.mock.calls[0][0].data).toMatchObject({ endpoint: 'fulfil', success: true, responseBody: { order_id: '777' } });
      });
    });

    it('an explicit refusal on re-ask fails the item and is recorded', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
      primary.fulfil.mockResolvedValue(permanent());

      expect((await engine.pollItem('item-1')).status).toBe('FAILED');
      expect(prisma.providerCall.create.mock.calls[0][0].data).toMatchObject({ endpoint: 'fulfil', success: false, idempotencyKey: 'K1' });
    });

    it('a re-ask that is accepted but still running stays processing', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
      primary.fulfil.mockResolvedValue({ status: 'PENDING', providerRef: 'ext-5', raw: { order_id: 'ext-5' } });
      expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
      expect(prisma.providerCall.create).toHaveBeenCalledTimes(1);
    });

    it('leaves it for staff when the product is no longer linked to that supplier', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
      prisma.productProvider.findFirst.mockResolvedValue(null);
      expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
      expect(primary.fulfil).not.toHaveBeenCalled();
    });

    it('a known reference is looked up; a definitive failure is recorded as a status row', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('ext-1'));
      primary.checkStatus.mockResolvedValue(permanent());

      expect((await engine.pollItem('item-1')).status).toBe('FAILED');
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(prisma.providerCall.create.mock.calls[0][0].data).toMatchObject({ endpoint: 'status', success: false, idempotencyKey: null });
    });

    it('delivers when the lookup says so', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('ext-1'));
      primary.checkStatus.mockResolvedValue(delivered('ext-1'));
      expect(await engine.pollItem('item-1')).toEqual({ status: 'DELIVERED', providerId: 'prov-1' });
    });

    it('never touches the supplier for an item that is no longer processing', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1', 'DELIVERED'));
      expect((await engine.pollItem('item-1')).status).toBe('DELIVERED');
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(registry.credentialsFor).not.toHaveBeenCalled();
    });
  });
});
