import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { FulfilOutcome } from '../../src/modules/providers/adapters/provider-adapter.interface';
import { callUpdates, supplierOrderMocks } from './support/supplier-order-mocks';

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

    supplierOrderMocks(prisma);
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
      // نية الشراء تُكتب قبل الإرسال (create)، ورد المورّد يُحفظ بإغلاقها (updateMany)
      const stored = JSON.stringify([prisma.providerCall.create.mock.calls, prisma.providerCall.updateMany.mock.calls]);
      expect(stored).not.toContain('S3cret!pw');
      expect(stored).not.toContain('me@example.com');
      expect(stored).toContain('***');
    });

    it('a PIN that falls inside the first-send mark, the key or the code: the open order keeps its exact ref, the code arrives intact', async () => {
      crypto.decrypt = (v: string) => v.replace(/^enc\((.*)\)$/, '$1');
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
        ...loginItem('enc(7976)'),
        inputs: [{ fieldKey: 'pin', value: 'enc(7976)', isSensitive: true }],
      });
      const ref = 'unconfirmed:h(item-1:prov-1)~t1797638412345';
      primary.fulfil.mockResolvedValueOnce({ status: 'PENDING', providerRef: ref, raw: { order_id: ref, note: 'timeout, pin 7976' } });
      await engine.fulfilItem('item-1');
      const saved = callUpdates(prisma).map((u) => u.data.responseBody).find(Boolean) as { order_id: string; note: string };
      expect(saved).toEqual({ order_id: ref, note: 'timeout, pin ***' });

      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
        ...loginItem('enc(7976)'), status: 'PENDING', inputs: [{ fieldKey: 'pin', value: 'enc(7976)', isSensitive: true }],
      });
      prisma.providerCall.findFirst.mockResolvedValue(null);
      primary.fulfil.mockResolvedValueOnce({
        status: 'DELIVERED', providerRef: 'ord-79761:gc:q1', results: [{ resultType: 'code', value: 'CODE-7976' }], raw: { order_id: 'ord-79761:gc:q1' },
      });
      expect(await engine.fulfilItem('item-1')).toMatchObject({ status: 'DELIVERED', providerRef: 'ord-79761:gc:q1' });
      expect(prisma.orderResult.createMany).toHaveBeenLastCalledWith({
        data: [expect.objectContaining({ valueEnc: 'enc(CODE-7976)', providerRef: 'ord-79761:gc:q1' })],
      });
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
    // نية الشراء كُتبت قبل الإرسال، ثم حُفظ فيها المرجع غير المؤكد ليحلّه المسوّي، والطلب يبقى مفتوحًا
    expect(prisma.providerCall.create.mock.calls[0][0].data).toMatchObject({ success: true, openOrder: true, endpoint: 'fulfil' });
    expect(callUpdates(prisma)).toContainEqual({
      where: { id: 'call-1', openOrder: true },
      data: expect.objectContaining({ responseBody: expect.objectContaining({ order_id: 'unconfirmed:h(item-1:prov-1)' }) }),
    });
  });

  it('writes the purchase intent (under the order lock, after re-reading the item) before calling the supplier', async () => {
    primary.fulfil.mockResolvedValue(delivered());
    await engine.fulfilItem('item-1');
    const intent = prisma.providerCall.create.mock.invocationCallOrder[0];
    const sent = primary.fulfil.mock.invocationCallOrder[0];
    expect(intent).toBeLessThan(sent);
    expect(prisma.providerCall.create.mock.calls[0][0].data).toMatchObject({
      openOrder: true, providerId: 'prov-1', orderItemId: 'item-1', idempotencyKey: 'h(item-1:prov-1)',
    });
    // يُغلق مع التسليم
    expect(callUpdates(prisma)).toContainEqual(expect.objectContaining({ where: { id: 'call-1' }, data: expect.objectContaining({ openOrder: false }) }));
  });

  it('buys nothing when the item was delivered by hand between the claim and the purchase intent', async () => {
    const reread = prisma.orderItem.findUnique.getMockImplementation();
    prisma.orderItem.findUnique.mockImplementation((args: any) =>
      Promise.resolve(args?.select?.attemptCount ? { status: 'DELIVERED', attemptCount: 1, order: { status: 'PROCESSING' } } : reread(args)));
    expect((await engine.fulfilItem('item-1')).status).toBe('PROCESSING');
    expect(primary.fulfil).not.toHaveBeenCalled();
    expect(prisma.providerCall.create).not.toHaveBeenCalled();
  });

  it('buys nothing when another claim took the item meanwhile (attempt count moved on)', async () => {
    const reread = prisma.orderItem.findUnique.getMockImplementation();
    prisma.orderItem.findUnique.mockImplementation((args: any) =>
      Promise.resolve(args?.select?.attemptCount ? { status: 'PROCESSING', attemptCount: 2, order: { status: 'PAID' } } : reread(args)));
    await engine.fulfilItem('item-1');
    expect(primary.fulfil).not.toHaveBeenCalled();
  });

  it('buys nothing when the database refuses a second open supplier order (unique index)', async () => {
    prisma.providerCall.create.mockRejectedValueOnce(Object.assign(new Error('Unique constraint'), { code: 'P2002' }));
    expect((await engine.fulfilItem('item-1')).status).toBe('PROCESSING');
    expect(primary.fulfil).not.toHaveBeenCalled();
    expect(secondary.fulfil).not.toHaveBeenCalled();
  });

  it('a definitive refusal closes the order as a refusal (renews the key, leaves today\'s spend)', async () => {
    primary.fulfil.mockResolvedValue(permanent());
    await engine.fulfilItem('item-1');
    expect(callUpdates(prisma)).toContainEqual(expect.objectContaining({
      where: { id: 'call-1' },
      data: expect.objectContaining({ openOrder: false, success: false, errorCode: 'invalid_player_id' }),
    }));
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
    // سطر سابق يحمل المفتاح نفسه في العمود الفريد
    prisma.providerCall.findUnique.mockResolvedValue({ id: 'older' });
    primary.fulfil.mockResolvedValue(delivered());

    expect((await engine.fulfilItem('item-1')).status).toBe('DELIVERED');
    const [intent] = prisma.providerCall.create.mock.calls.map((c: any[]) => c[0].data);
    expect(prisma.providerCall.findUnique).toHaveBeenCalledWith({ where: { idempotencyKey: 'h(item-1:prov-1)' }, select: { id: true } });
    expect(intent.idempotencyKey).toBeNull();
    expect(intent.requestBody.idempotencyKey).toBe('h(item-1:prov-1)');
    expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('h(item-1:prov-1)');
  });

  it('a non-unique database error while recording still surfaces', async () => {
    prisma.providerCall.create.mockRejectedValue(new Error('db down'));
    primary.fulfil.mockResolvedValue(delivered());
    await expect(engine.fulfilItem('item-1')).rejects.toThrow('db down');
  });

  describe('an order a supplier accepted but never resolved', () => {
    const open = {
      id: 'call-open', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'K-old', requestBody: {},
      createdAt: new Date(Date.now() - 30 * 60_000), checks: 0, notFoundCount: 0,
    };

    it('manual retry may not force another supplier', async () => {
      prisma.providerCall.findFirst.mockResolvedValue(open);
      await expect(engine.retry('item-1', 'prov-2')).rejects.toMatchObject({ response: { error: 'SUPPLIER_ORDER_OPEN' } });
      expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
      expect(secondary.fulfil).not.toHaveBeenCalled();
    });

    /** البند بعد الحجز «قيد المعالجة»، وربط المورّد صاحب الطلب المفتوح مفعّل. */
    const following = () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
        id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice: '10.0000', order: { fxRate: '1' }, status: 'PROCESSING',
      });
      prisma.productProvider.findFirst.mockResolvedValue({ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8', isActive: true, provider: { isActive: true } });
    };

    it('a retry is refused (409) whatever the item status: the reconciler settles it at the same supplier', async () => {
      prisma.providerCall.findFirst.mockResolvedValue(open);
      for (const status of ['FAILED', 'PENDING']) {
        prisma.orderItem.findFirst.mockResolvedValue({ orderId: 'o-1', status });
        await expect(engine.retry('item-1')).rejects.toMatchObject({ status: 409, response: { error: 'SUPPLIER_ORDER_OPEN' } });
      }
      expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(prisma.providerCall.create).not.toHaveBeenCalled();
    });

    it('a purchase that finds an open order never submits a new one: it follows the open order with its own key', async () => {
      prisma.providerCall.findFirst.mockResolvedValue(open);
      following();
      primary.fulfil.mockResolvedValue(delivered());

      const result = await engine.fulfilItem('item-1', 'prov-2');

      expect(result.status).toBe('DELIVERED');
      expect(registry.candidatesFor).not.toHaveBeenCalled();
      expect(prisma.productProvider.findMany).not.toHaveBeenCalled();
      expect(secondary.fulfil).not.toHaveBeenCalled();
      expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('K-old');
      // لا نية ثانية: الطلب المفتوح نفسه يُستأنف ويُغلق بنتيجته
      expect(prisma.providerCall.create.mock.calls.some((c: any[]) => c[0].data.openOrder)).toBe(false);
    });

    it('a refusal while following an open order is not final: no key rotation, no failure', async () => {
      prisma.providerCall.findFirst.mockResolvedValue(open);
      following();
      primary.fulfil.mockResolvedValue(permanent());

      expect((await engine.fulfilItem('item-1')).status).toBe('PROCESSING');
      expect(callUpdates(prisma).some((u: any) => u.data.openOrder === false || u.data.success === false)).toBe(false);
      expect(primary.fulfil).toHaveBeenCalledTimes(1);
    });

    it('a legacy open order (no openOrder mark) is adopted under the unique index before resuming', async () => {
      prisma.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(args?.where?.openOrder || args?.where?.errorCode ? null : open));
      following();
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1', 'prov-2');
      expect(callUpdates(prisma)[0]).toEqual({ where: { id: 'call-open', openOrder: false, tracked: false }, data: { openOrder: true, tracked: true } });
      expect(secondary.fulfil).not.toHaveBeenCalled();
      expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('K-old');
    });

    it('falls back to the key recorded in the request body', async () => {
      prisma.providerCall.findFirst.mockResolvedValue({ ...open, idempotencyKey: null, requestBody: { idempotencyKey: 'K-body' } });
      following();
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('K-body');
    });

    it('an unconfirmed order keeps the first-send time the adapter stored, so the re-send window is not reset', async () => {
      prisma.providerCall.findFirst.mockResolvedValue({ ...open, responseBody: { order_id: 'unconfirmed:K-old~t1765000000000' } });
      following();
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('K-old~t1765000000000');
    });

    it('an unconfirmed reference that does not belong to the sent key is ignored', async () => {
      prisma.providerCall.findFirst.mockResolvedValue({ ...open, responseBody: { order_id: 'unconfirmed:OTHER~t1765000000000' } });
      following();
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');
      expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe('K-old');
    });

    it('never re-sends to a supplier or link the owner disabled: urgent notice, once', async () => {
      const staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
      engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, staff as any);
      prisma.providerCall.findFirst.mockResolvedValue(open);
      following();
      prisma.productProvider.findFirst.mockResolvedValue({ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8', isActive: true, provider: { isActive: false } });
      prisma.orderItem.findUnique.mockResolvedValue({ productNameAr: 'بطاقة', quantity: 1, order: { id: 'o-1', orderNumber: 'PTN-1' } });
      prisma.provider.findUnique = jest.fn().mockResolvedValue({ name: 'FazerCards', code: 'fazercards' });

      expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
        type: 'supplier.no_resend', dedupeKey: 'supplier.no_resend:item-1:call-open:supplier_inactive',
      }));
      // تنبيه سبق رفعه (حتى لو حسمه المالك) لا يُعاد فتحه في الدورة التالية
      prisma.staffNotification.findUnique.mockResolvedValue({ id: 'n-1' });
      staff.notify.mockClear();
      await engine.pollItem('item-1');
      expect(staff.notify).not.toHaveBeenCalled();
    });

    it('a resolved order (explicit failure or a status row last) does not block a new purchase', async () => {
      prisma.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(args?.where?.openOrder || args?.where?.errorCode ? null : { ...open, endpoint: 'status', success: false }));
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

    it('a wholesale order: the first send never pays above the wholesale minimum margin', async () => {
      // سعر القطعة 10 بصرف 1 وهامش أدنى 25%: الحد 8 مهما كانت تكلفة الربط (9)
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
        id: 'item-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice: '10',
        order: { fxRate: '1', fxMarkup: '1', wholesaleMinMarginPercent: '25' },
      });
      registry.candidatesFor.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '9', priority: 0 }]);
      // مورّد بسعر ثابت تكلفته فوق الحد: لا شراء عنده أصلًا
      expect((await engine.fulfilItem('item-1')).status).toBe('FAILED');
      expect(primary.fulfil).not.toHaveBeenCalled();

      // مورّد يسعّر لحظيًا: يُرسل إليه الحد نفسه ليرفض ما فوقه
      primary.quotesLivePrice = true;
      primary.fulfil.mockResolvedValue(delivered());
      await engine.fulfilItem('item-1');

      expect(prisma.orderItem.findUniqueOrThrow.mock.calls[0][0].include.order.select)
        .toEqual({ fxRate: true, fxMarkup: true, wholesaleMinMarginPercent: true });
      expect(primary.fulfil.mock.calls[0][0]).toMatchObject({ maxUnitCost: 8, saleCeiling: 8 });
      expect(prisma.providerCall.create.mock.calls[0][0].data.requestBody).toMatchObject({ maxUnitCost: 8 });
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

  describe('the reconciler (dueForReconcile / releaseAbandonedClaim)', () => {
    it('selects open supplier orders, legacy accepted items of paid orders and abandoned claims', async () => {
      prisma.$queryRaw = jest.fn()
        .mockResolvedValueOnce([{ id: 'open-1' }, { id: 'both' }])
        .mockResolvedValueOnce([{ id: 'released-1' }]);
      prisma.orderItem.findMany = jest.fn()
        .mockResolvedValueOnce([{ id: 'legacy-1' }, { id: 'both' }])
        .mockResolvedValueOnce([{ id: 'stale-claim' }]);

      const due = await engine.dueForReconcile(new Date());

      expect(due).toEqual({ open: ['open-1', 'both', 'legacy-1'], abandoned: ['stale-claim'], watch: ['released-1'] });
      const [legacy, abandoned] = prisma.orderItem.findMany.mock.calls.map((c: any[]) => c[0]);
      // المسح القديم كما كان: بنود قَبِلها مورّد، لطلبات مدفوعة، الأقدم أولًا، 50 في الدورة
      expect(legacy.where).toMatchObject({ status: 'PROCESSING', fulfilledByProviderId: { not: null }, providerCalls: { none: { openOrder: true } } });
      expect(legacy.where.order.is.status.in).toEqual(['PAID', 'PROCESSING', 'PARTIALLY_COMPLETED', 'FAILED']);
      expect(legacy.where.updatedAt.lt).toBeInstanceOf(Date);
      expect(legacy.where.updatedAt.gt).toBeInstanceOf(Date);
      expect(legacy).toMatchObject({ orderBy: { updatedAt: 'asc' }, take: 50 });
      // حجز بلا نية شراء منذ أكثر من 10 دقائق (بنود الكود السابق بلا claimedAt لا تُمسّ)
      expect(abandoned.where).toMatchObject({ status: 'PROCESSING', providerCalls: { none: { openOrder: true } } });
      expect(Date.now() - abandoned.where.claimedAt.lt.getTime()).toBeGreaterThanOrEqual(10 * 60_000 - 50);
    });

    it('releases an abandoned claim under the order lock, only with no open supplier order', async () => {
      expect(await engine.releaseAbandonedClaim('item-1')).toBe(true);
      expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('"orders"'), 'o-1');
      expect(prisma.orderItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ id: 'item-1', status: 'PROCESSING' }),
        data: expect.objectContaining({ status: 'FAILED', lastError: expect.stringMatching(/^claim_abandoned/) }),
      }));

      prisma.orderItem.updateMany.mockClear();
      prisma.providerCall.findFirst.mockResolvedValue({ id: 'c', providerId: 'prov-1', endpoint: 'fulfil', success: true, requestBody: {} });
      expect(await engine.releaseAbandonedClaim('item-1')).toBe(false);
      expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('after a supplier said "order not found" (released)', () => {
    const releasedRow = { providerId: 'prov-1' };

    it('a retry may not force another supplier for 72 hours', async () => {
      prisma.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(args?.where?.errorCode ? releasedRow : null));
      await expect(engine.retry('item-1', 'prov-2')).rejects.toMatchObject({ status: 409, response: { error: 'SUPPLIER_ORDER_OPEN' } });
      expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();
      expect(secondary.fulfil).not.toHaveBeenCalled();
    });

    it('the next purchase goes only to the same supplier', async () => {
      prisma.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(args?.where?.errorCode ? releasedRow : null));
      prisma.productProvider.findMany.mockResolvedValue([{ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8' }]);
      primary.fulfil.mockResolvedValue(retryable());
      secondary.fulfil.mockResolvedValue(delivered('ext-2'));

      const result = await engine.fulfilItem('item-1');

      expect(primary.fulfil).toHaveBeenCalledTimes(1);
      expect(secondary.fulfil).not.toHaveBeenCalled();
      expect(result.status).not.toBe('DELIVERED');
      // الحصر لمورّد وربط مفعّلَين فقط
      expect(prisma.productProvider.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { productId: 'p1', providerId: 'prov-1', isActive: true, provider: { isActive: true } },
      }));
    });

    it('a pinned supplier the owner disabled buys nothing anywhere: the item is left for staff', async () => {
      prisma.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(args?.where?.errorCode ? releasedRow : null));
      prisma.productProvider.findMany.mockResolvedValue([]);

      const result = await engine.fulfilItem('item-1');

      expect(result).toMatchObject({ status: 'FAILED', error: expect.stringContaining('disabled or unlinked') });
      expect(registry.candidatesFor).not.toHaveBeenCalled();
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(secondary.fulfil).not.toHaveBeenCalled();
    });

    it('a pinned supplier whose balance is short buys nothing anywhere: the item fails for staff, the pin stays', async () => {
      prisma.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(args?.where?.errorCode ? releasedRow : null));
      prisma.productProvider.findMany.mockResolvedValue([
        { providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8', provider: { code: 'bulkepin', balance: 1, balanceCurrency: 'USD', balanceAt: new Date() } },
      ]);
      secondary.fulfil.mockResolvedValue(delivered('ext-2'));

      const result = await engine.fulfilItem('item-1');

      // الحصر يبقى: لا انتقال إلى مورّد ممول آخر، ولا إرسال عند المورّد المحصور
      expect(result).toMatchObject({ status: 'FAILED', error: expect.stringContaining('balance_short') });
      expect(registry.candidatesFor).not.toHaveBeenCalled();
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(secondary.fulfil).not.toHaveBeenCalled();
      expect(prisma.providerCall.create).not.toHaveBeenCalled();
    });

    describe('watchReleased', () => {
      const row = (over: Record<string, unknown> = {}) => ({
        id: 'call-rel', providerId: 'prov-1', orderItemId: 'item-1', idempotencyKey: 'K1', requestBody: {}, responseBody: null,
        openOrder: false, errorCode: 'order_not_found', watchUntil: new Date(Date.now() + 3_600_000), ...over,
      });

      beforeEach(() => {
        primary.lookupByKey = jest.fn();
        // بيانات دخول البند لمحوها من رد المورّد (لا شيء حساس هنا)
        prisma.orderInput = { findMany: jest.fn().mockResolvedValue([]) };
      });

      it('asks by key; still not found changes nothing', async () => {
        prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row());
        primary.lookupByKey.mockResolvedValue({ status: 'FAILED', errorCode: 'order_not_found', errorMessage: 'none', retryable: true, raw: {} });

        expect(await engine.watchReleased('call-rel')).toBeNull();
        expect(primary.lookupByKey.mock.calls[0][0]).toBe('K1');
        expect(primary.fulfil).not.toHaveBeenCalled();
        expect(prisma.providerCall.update).toHaveBeenCalledWith({ where: { id: 'call-rel' }, data: { checks: { increment: 1 }, checkedAt: expect.any(Date) } });
      });

      it('an order that appeared delivered is marked, recorded and its codes handled (held if already settled)', async () => {
        prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row());
        primary.lookupByKey.mockResolvedValue(delivered('gd-7'));

        expect(await engine.watchReleased('call-rel')).toBe('item-1');
        expect(prisma.providerCall.update).toHaveBeenCalledWith({ where: { id: 'call-rel' }, data: { watchUntil: null, errorCode: 'order_appeared_after_release' } });
        expect(primary.fulfil).not.toHaveBeenCalled();
      });

      it('a row closed by staff is watched the same way; if it appears delivered its watch ends (errorCode kept)', async () => {
        prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row({ errorCode: null, responseBody: { order_id: 'be-9' } }));
        primary.checkStatus = jest.fn().mockResolvedValue(delivered('be-9'));

        expect(await engine.watchReleased('call-rel')).toBe('item-1');
        expect(primary.checkStatus).toHaveBeenCalled();
        expect(prisma.providerCall.update).toHaveBeenCalledWith({ where: { id: 'call-rel' }, data: { watchUntil: null } });
      });

      it('an order that appeared still running raises the duplicate-purchase alert', async () => {
        const staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
        engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, staff as any);
        prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row());
        prisma.orderItem.findUnique.mockResolvedValue({ productNameAr: 'بطاقة', quantity: 1, unitPrice: '10', order: { id: 'o-1', orderNumber: 'PTN-1', currency: 'USD' } });
        prisma.provider.findUnique = jest.fn().mockResolvedValue({ name: 'GamesDrop', code: 'gamesdrop' });
        primary.lookupByKey.mockResolvedValue({ status: 'PENDING', providerRef: 'gd-8', raw: { order_id: 'gd-8' } });

        expect(await engine.watchReleased('call-rel')).toBeNull();
        expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
          type: 'supplier.duplicate_purchase', priority: 'URGENT', dedupeKey: 'supplier.duplicate_purchase:item-1:gd-8:pending',
        }));
        // في الساعة التالية: التنبيه موجود (ولو حسمه المالك) فلا يُعاد فتحه
        prisma.staffNotification.findUnique.mockResolvedValue({ id: 'n-1' });
        staff.notify.mockClear();
        await engine.watchReleased('call-rel');
        expect(staff.notify).not.toHaveBeenCalled();
      });

      describe('the closed order itself still pending under its own ref', () => {
        let staff: { notify: jest.Mock; resolve: jest.Mock };
        beforeEach(() => {
          staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
          engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, staff as any);
          prisma.orderItem.findUnique.mockResolvedValue({ productNameAr: 'بطاقة', quantity: 1, unitPrice: '10', order: { id: 'o-1', orderNumber: 'PTN-1', currency: 'USD' } });
          prisma.provider.findUnique = jest.fn().mockResolvedValue({ name: 'Bulk Epin', code: 'bulkepin' });
        });
        const pendingAt = (ref: string, raw: Record<string, unknown> = {}) => ({ status: 'PENDING', providerRef: ref, raw: { order_id: ref, ...raw } });

        it('after «supplier confirmed not executed» (errorCode null) it is an urgent duplicate alert: another supplier may have bought since', async () => {
          prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row({ errorCode: null, responseBody: { order_id: 'be-9' } }));
          primary.checkStatus = jest.fn().mockResolvedValue(pendingAt('be-9'));

          expect(await engine.watchReleased('call-rel')).toBeNull();
          expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
            type: 'supplier.duplicate_purchase', priority: 'URGENT', dedupeKey: 'supplier.duplicate_purchase:item-1:be-9:pending',
          }));
        });

        it('after deliver-and-close (closed_staff_delivered) it is not a duplicate; another ref is', async () => {
          prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row({ errorCode: 'closed_staff_delivered', responseBody: { order_id: 'be-9' } }));
          primary.checkStatus = jest.fn()
            .mockResolvedValueOnce(pendingAt('be-9', { needsStaff: 'أكواد ناقصة' }))
            .mockResolvedValueOnce(pendingAt('be-10'));

          expect(await engine.watchReleased('call-rel')).toBeNull();
          expect(staff.notify).not.toHaveBeenCalled();
          await engine.watchReleased('call-rel');
          expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.duplicate_purchase', priority: 'URGENT' }));
        });

        it('after deliver-and-close, Reloadly\'s pin:<id> is the same order as <id> (both ways); a different id is not', async () => {
          prisma.provider.findUnique = jest.fn().mockResolvedValue({ name: 'Reloadly', code: 'reloadly' });
          prisma.providerCall.findUnique = jest.fn()
            .mockResolvedValueOnce(row({ errorCode: 'closed_staff_delivered', responseBody: { order_id: '777' } }))
            .mockResolvedValueOnce(row({ errorCode: 'closed_staff_delivered', responseBody: { order_id: 'pin:777' } }))
            .mockResolvedValueOnce(row({ errorCode: 'closed_staff_delivered', responseBody: { order_id: '777' } }));
          primary.checkStatus = jest.fn()
            .mockResolvedValueOnce(pendingAt('pin:777'))
            .mockResolvedValueOnce(pendingAt('777'))
            .mockResolvedValueOnce(pendingAt('pin:778'));

          await engine.watchReleased('call-rel');
          await engine.watchReleased('call-rel');
          expect(staff.notify).not.toHaveBeenCalled();
          await engine.watchReleased('call-rel');
          expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
            type: 'supplier.duplicate_purchase', dedupeKey: 'supplier.duplicate_purchase:item-1:pin:778:pending',
          }));
        });

        it('login secrets never reach the notice, the log row or the held codes; the inputs are purged once it is delivered', async () => {
          const SECRET = 'S3cret!pw';
          const sensitive = { purgeItem: jest.fn().mockResolvedValue(1) };
          engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, staff as any, sensitive as any);
          crypto.decrypt = (v: string) => v.replace(/^enc\((.*)\)$/, '$1');
          prisma.orderInput.findMany.mockResolvedValue([{ value: `enc(${SECRET})`, isSensitive: true }]);
          prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row({ errorCode: null, responseBody: { order_id: 'be-9' } }));
          primary.checkStatus = jest.fn()
            .mockResolvedValueOnce(pendingAt('be-10', { error: `login ${SECRET} accepted` }))
            .mockResolvedValueOnce({
              // النتائج المسلَّمة لا تُمسّ (تُشفَّر عند الحفظ)، والنص الحر في raw يُمحى
              status: 'DELIVERED', providerRef: 'be-9', results: [{ resultType: 'receipt', value: 'topped up' }], raw: { echo: SECRET },
            });

          await engine.watchReleased('call-rel');
          expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.duplicate_purchase' }));
          await engine.watchReleased('call-rel');

          const written = JSON.stringify([
            staff.notify.mock.calls, prisma.providerCall.create.mock.calls, prisma.providerCall.update.mock.calls,
            prisma.providerCall.updateMany.mock.calls, prisma.supplierHeldResult.createMany.mock.calls, prisma.orderResult.createMany.mock.calls,
          ]);
          expect(written).not.toContain(SECRET);
          // المراقبة لا تحفظ نص المورّد الحر أبدًا (تعمل غالبًا بعد محو بيانات الدخول)
          expect(prisma.providerCall.create.mock.calls[0][0].data.responseBody).toEqual({});
          expect(sensitive.purgeItem).toHaveBeenCalledWith('item-1');
        });

        it('a failed lookup (exception, or an adapter answer marked lookupFailed) is never an alert, whatever the close', async () => {
          prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row({ errorCode: null, responseBody: { order_id: 'be-9' } }));
          primary.checkStatus = jest.fn()
            .mockRejectedValueOnce(new Error('supplier down'))
            .mockResolvedValueOnce(pendingAt('be-9', { lookupFailed: true, note: 'HTTP 503' }));

          expect(await engine.watchReleased('call-rel')).toBeNull();
          expect(await engine.watchReleased('call-rel')).toBeNull();
          expect(staff.notify).not.toHaveBeenCalled();
        });

        it('deliver-and-close with no real ref: the first order found by key is the same order (ref kept, no alert)', async () => {
          prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row({ errorCode: 'closed_staff_delivered', responseBody: { order_id: 'unconfirmed:K1' } }));
          primary.lookupByKey.mockResolvedValue(pendingAt('gd-8'));

          expect(await engine.watchReleased('call-rel')).toBeNull();
          expect(primary.lookupByKey.mock.calls[0][0]).toBe('K1');
          expect(staff.notify).not.toHaveBeenCalled();
          expect(prisma.providerCall.update).toHaveBeenCalledWith({
            where: { id: 'call-rel' }, data: { responseBody: { order_id: 'gd-8', refFoundByWatch: true } },
          });
        });
      });

      it('skips rows whose watch ended, and items with a new open order', async () => {
        prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row({ watchUntil: null }));
        expect(await engine.watchReleased('call-rel')).toBeNull();
        prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row({ watchUntil: new Date(Date.now() - 1000) }));
        expect(await engine.watchReleased('call-rel')).toBeNull();
        prisma.providerCall.findUnique = jest.fn().mockResolvedValue(row());
        prisma.providerCall.findFirst.mockResolvedValue({ id: 'call-new', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'K2', requestBody: {}, openOrder: true, tracked: true });
        expect(await engine.watchReleased('call-rel')).toBeNull();
        expect(primary.lookupByKey).not.toHaveBeenCalled();
      });
    });
  });

  describe('pollItem', () => {
    /** سطر الطلب المفتوح عند المورّد (provider_calls.openOrder) بمرجعه، وقد مضت عليه دقيقة. */
    const openRow = (ref: string | null, extra: Record<string, unknown> = {}) => ({
      id: 'call-open', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'K1', requestBody: {},
      responseBody: ref === null ? null : { order_id: ref }, createdAt: new Date(Date.now() - 60_000), checks: 0, notFoundCount: 0,
      ...extra,
    });
    /** بند عند المورّد: الطلب المفتوح صريح (openOrder)، أو بالقاعدة القديمة (legacy) لسطر كتبه الكود السابق. */
    const pending = (ref: string | null, status = 'PROCESSING', legacy = false, extra: Record<string, unknown> = {}) => {
      const row = openRow(ref, extra);
      prisma.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(args?.where?.openOrder ? (legacy ? null : row) : row));
      return { id: 'item-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice: '10', order: { fxRate: '1' }, status, fulfilledByProviderId: 'prov-1' };
    };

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

      it('a purged login is never re-sent (the supplier could take it as another order): urgent notice once, held for staff', async () => {
        const staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
        engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, staff as any);
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue({
          ...withLogin('unconfirmed:K1'),
          inputs: [{ fieldKey: 'password', value: '[purged]', isSensitive: true }, { fieldKey: 'email', value: 'enc(me@example.com)', isSensitive: true }],
        });
        prisma.orderItem.findUnique.mockResolvedValue({ productNameAr: 'شحن', quantity: 1, order: { id: 'o-1', orderNumber: 'PTN-1' } });
        prisma.provider.findUnique = jest.fn().mockResolvedValue({ name: 'FazerCards', code: 'fazercards' });

        expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
        expect(primary.fulfil).not.toHaveBeenCalled();
        expect(secondary.fulfil).not.toHaveBeenCalled();
        expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
          type: 'supplier.no_resend', priority: 'URGENT', dedupeKey: 'supplier.no_resend:item-1:call-open:inputs_purged',
        }));
      });

      it('once the login is purged nothing is known to scrub: the supplier free text is not kept at all (raw, errorMessage, lastError)', async () => {
        const purged = { ...withLogin('ord-1'), inputs: [{ fieldKey: 'password', value: '[purged]', isSensitive: true }] };
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue(purged);
        primary.checkStatus.mockResolvedValue({ ...leaky, raw: { order_id: 'ord-1', status: 'failed', error: SECRET, body: { echo: SECRET } } });
        await engine.pollItem('item-1');
        expect(stored()).not.toContain(SECRET);
        expect(stored()).not.toContain('me@example.com');
        const row = prisma.providerCall.create.mock.calls[0][0].data;
        expect(row.responseBody).toEqual({ order_id: 'ord-1', status: 'failed' });
        expect(row.errorMessage).toBe('نص المورّد محجوب: بيانات الدخول مُحيت (supplier_failed)');
      });

      it('a login value that cannot be decrypted is treated as purged: the supplier free text is withheld', async () => {
        crypto.decrypt = (v: string) => {
          const m = /^enc\((.*)\)$/.exec(v);
          if (!m) throw new Error('bad ciphertext');
          return m[1];
        };
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ ...withLogin('ord-1'), inputs: [{ fieldKey: 'password', value: 'garbled', isSensitive: true }] });
        primary.checkStatus.mockResolvedValue({ ...leaky, raw: { order_id: 'ord-1', error: 'login garbled-ish refused' } });
        await engine.pollItem('item-1');
        const row = prisma.providerCall.create.mock.calls[0][0].data;
        expect(row.responseBody).toEqual({ order_id: 'ord-1' });
        expect(row.errorMessage).toBe('نص المورّد محجوب: بيانات الدخول مُحيت (supplier_failed)');
      });

      it('an adapter exception never reaches tracing: caught inside the span, the order stays unconfirmed as before, its text scrubbed', async () => {
        const spans: Array<{ setAttribute: jest.Mock; recordException: jest.Mock; setStatus: jest.Mock }> = [];
        const spanResults: Array<Promise<unknown>> = [];
        tracing.withSpan = (_n: string, _a: unknown, fn: (span: any) => Promise<unknown>) => {
          const span = { setAttribute: jest.fn(), recordException: jest.fn(), setStatus: jest.fn() };
          spans.push(span);
          const p = fn(span);
          spanResults.push(p);
          return p;
        };
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ ...withLogin('ord-1'), status: 'PENDING' });
        prisma.providerCall.findFirst.mockResolvedValue(null);
        primary.fulfil.mockRejectedValue(new Error(`socket closed after ${SECRET}`));

        const result = await engine.fulfilItem('item-1');

        expect(result.status).toBe('PROCESSING');
        expect(secondary.fulfil).not.toHaveBeenCalled();
        // الـspan نجح (فلا يسجّل TracingService الاستثناء ولا رسالته)
        await expect(spanResults[0]).resolves.toMatchObject({ status: 'PENDING' });
        expect(JSON.stringify(spans[0].setAttribute.mock.calls)).not.toContain(SECRET);
        expect(stored()).not.toContain(SECRET);
        expect(JSON.stringify(prisma.providerCall.updateMany.mock.calls)).not.toContain(SECRET);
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

    it('a re-send ignores the balance snapshot and never moves to another supplier', async () => {
      // رصيد المورّد صفر ومجهول عند مورّد يعلن رصيده: حارس الرصيد للشراء الجديد فقط، والطلب المفتوح يُستأنف عند مورّده
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
      prisma.productProvider.findFirst.mockResolvedValue({
        providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '8', provider: { isActive: true, code: 'bulkepin', balance: 0, balanceCurrency: null, balanceAt: null },
      });
      registry.candidatesFor.mockResolvedValue([
        { providerId: 'prov-2', providerSku: 'sku-a', providerCost: '8.2', priority: 0, provider: { code: 'fazercards', balance: 100, balanceCurrency: 'USD', balanceAt: new Date() } },
      ]);
      primary.fulfil.mockResolvedValue(delivered('ext-9'));

      const result = await engine.fulfilItem('item-1');

      expect(result.status).toBe('DELIVERED');
      expect(primary.fulfil).toHaveBeenCalledTimes(1);
      expect(primary.fulfil.mock.calls[0][0]).toMatchObject({ idempotencyKey: 'K1' });
      expect(secondary.fulfil).not.toHaveBeenCalled();
      expect(registry.candidatesFor).not.toHaveBeenCalled();
    });

    it('re-sends with the max unit cost first sent, not a link cost raised meanwhile', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1', 'PROCESSING', false, {
        requestBody: { idempotencyKey: 'K1', sku: 'SKU_A', maxUnitCost: 5 },
      }));
      primary.fulfil.mockResolvedValue(delivered('ext-9'));

      await engine.pollItem('item-1');

      expect(primary.fulfil.mock.calls[0][0]).toMatchObject({ idempotencyKey: 'K1', providerSku: 'SKU_A', maxUnitCost: 5 });
    });

    it('a re-send of a wholesale order keeps the wholesale minimum margin, like the first send', async () => {
      // سعر القطعة 10 بصرف 1 وهامش أدنى 25%: لا يُدفع للمورّد أكثر من 10 ÷ 1.25 = 8 حتى لو رُفعت تكلفة الربط
      const item = pending('unconfirmed:K1', 'PROCESSING', false, { requestBody: { idempotencyKey: 'K1', sku: 'SKU_A' } });
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ ...item, order: { fxRate: '1', fxMarkup: '1', wholesaleMinMarginPercent: '25' } });
      prisma.productProvider.findFirst.mockResolvedValue({ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '9' });
      primary.quotesLivePrice = true;
      primary.fulfil.mockResolvedValue(delivered('ext-9'));

      await engine.pollItem('item-1');

      expect(prisma.orderItem.findUniqueOrThrow.mock.calls[0][0].include.order.select)
        .toEqual({ fxRate: true, fxMarkup: true, wholesaleMinMarginPercent: true });
      expect(primary.fulfil.mock.calls[0][0]).toMatchObject({ idempotencyKey: 'K1', maxUnitCost: 8, saleCeiling: 8 });
    });

    it('a fixed-price supplier now above the wholesale cap: no re-send, as the first send would skip it', async () => {
      const staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
      engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, staff as any);
      const item = pending('unconfirmed:K1', 'PROCESSING', false, { requestBody: { idempotencyKey: 'K1', sku: 'SKU_A', maxUnitCost: 8 } });
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ ...item, order: { fxRate: '1', fxMarkup: '1', wholesaleMinMarginPercent: '25' } });
      prisma.orderItem.findUnique.mockResolvedValue({ productNameAr: 'بطاقة', quantity: 1, order: { id: 'o-1', orderNumber: 'PTN-1' } });
      prisma.provider.findUnique = jest.fn().mockResolvedValue({ name: 'FoxReload', code: 'foxreload' });
      // رُفعت تكلفة الربط إلى 9 بعد الإرسال الأول، والمورّد لا يسعّر لحظيًا (يأخذ تكلفة الربط)
      prisma.productProvider.findFirst.mockResolvedValue({ providerId: 'prov-1', providerSku: 'SKU_A', providerCost: '9' });

      expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
        type: 'supplier.no_resend', priority: 'URGENT', dedupeKey: 'supplier.no_resend:item-1:call-open:below_sale_price',
      }));
    });

    it.each([
      ['the offer was changed at the same supplier', 'sku_changed', () => prisma.productProvider.findFirst.mockResolvedValue({ providerId: 'prov-1', providerSku: 'SKU_NEW', providerCost: '8' })],
      ['the link was removed', 'link_removed', () => prisma.productProvider.findFirst.mockResolvedValue(null)],
    ])('never re-sends when %s: urgent notice once, still open', async (_why, reason, arrange) => {
      const staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
      engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, staff as any);
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1', 'PROCESSING', false, { requestBody: { idempotencyKey: 'K1', sku: 'SKU_A' } }));
      prisma.orderItem.findUnique.mockResolvedValue({ productNameAr: 'بطاقة', quantity: 1, order: { id: 'o-1', orderNumber: 'PTN-1' } });
      prisma.provider.findUnique = jest.fn().mockResolvedValue({ name: 'FazerCards', code: 'fazercards' });
      arrange();

      expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(secondary.fulfil).not.toHaveBeenCalled();
      expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
        type: 'supplier.no_resend', priority: 'URGENT', dedupeKey: `supplier.no_resend:item-1:call-open:${reason}`,
      }));
      prisma.staffNotification.findUnique.mockResolvedValue({ id: 'n-1' });
      staff.notify.mockClear();
      await engine.pollItem('item-1');
      expect(staff.notify).not.toHaveBeenCalled();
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
        // الطلب يبقى مفتوحًا بمرجعه الحقيقي، وسطر «status» للتاريخ
        expect(callUpdates(prisma)).toContainEqual({
          where: { id: 'call-open', openOrder: true }, data: { responseBody: { order_id: '777' }, notFoundCount: 0 },
        });
        expect(prisma.providerCall.create.mock.calls[0][0].data).toMatchObject({ endpoint: 'status', success: true, responseBody: { order_id: '777' } });
      });

      it('"not found" is final only for a supplier that declares a safe window, after repeated answers past it', async () => {
        primary.notFoundFinalAfterMs = 15 * 60_000;
        const notFound = { status: 'FAILED', errorCode: 'order_not_found', errorMessage: 'none', retryable: true, raw: {} };
        primary.lookupByKey.mockResolvedValue(notFound);

        // الإجابة الثالثة لكن بعد دقيقة فقط: يبقى مفتوحًا
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1', 'PROCESSING', false, { notFoundCount: 2 }));
        prisma.providerCall.update.mockResolvedValue({ checks: 1, notFoundCount: 3 });
        expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
        expect(prisma.orderItem.updateMany).not.toHaveBeenCalled();

        // بعد 20 دقيقة: يُغلق دون تجديد المفتاح (لا success:false) ويصير البند فاشلًا
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1', 'PROCESSING', false, { createdAt: new Date(Date.now() - 20 * 60_000) }));
        expect((await engine.pollItem('item-1')).status).toBe('FAILED');
        expect(callUpdates(prisma)).toContainEqual(expect.objectContaining({
          where: { id: 'call-open', openOrder: true }, data: expect.objectContaining({ openOrder: false, errorCode: 'order_not_found' }),
        }));
        expect(callUpdates(prisma).some((u: any) => u.data.success === false)).toBe(false);
        expect(primary.fulfil).not.toHaveBeenCalled();
      });

      it('an executed order found for an item already settled is held and raises an urgent alert, never handed to the customer', async () => {
        const staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
        engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, staff as any);
        prisma.orderItem.findUniqueOrThrow.mockResolvedValue({ ...pending('unconfirmed:K1', 'FAILED'), results: [] });
        prisma.orderItem.updateMany.mockResolvedValue({ count: 0 });
        prisma.orderItem.findUnique.mockResolvedValue({ productNameAr: 'بطاقة', quantity: 1, unitPrice: '10', order: { id: 'o-1', orderNumber: 'PTN-1', currency: 'USD' } });
        prisma.provider.findUnique = jest.fn().mockResolvedValue({ name: 'GamesDrop', code: 'gamesdrop' });
        primary.lookupByKey.mockResolvedValue(delivered('gd-9'));

        await engine.pollItem('item-1');

        expect(prisma.orderResult.createMany).not.toHaveBeenCalled();
        const held = prisma.supplierHeldResult.createMany.mock.calls[0][0];
        expect(held).toMatchObject({ skipDuplicates: true, data: [expect.objectContaining({ providerRef: 'gd-9', reason: 'after_failed', valueEnc: 'enc(ABC-123)' })] });
        expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
          type: 'supplier.duplicate_purchase', priority: 'URGENT', dedupeKey: 'supplier.duplicate_purchase:item-1:gd-9',
        }));
        expect(JSON.stringify(staff.notify.mock.calls)).not.toContain('ABC-123');
      });
    });

    it('a refusal on re-send is not a refusal of the first order: it stays open and asks staff once', async () => {
      const staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
      engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, staff as any);
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1'));
      primary.fulfil.mockResolvedValue(permanent());

      expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
      // لا إغلاق ولا مفتاح جديد ولا فشل للبند: ربما نُفِّذ الطلب الأول
      expect(callUpdates(prisma).some((u: any) => u.data.openOrder === false)).toBe(false);
      expect(prisma.orderItem.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }));
      expect(primary.fulfil).toHaveBeenCalledTimes(1);
      expect(primary.fulfil.mock.calls[0][0]).toMatchObject({ idempotencyKey: 'K1' });
    });

    it.each([
      ['the order was refunded', () => prisma.order.findUnique.mockResolvedValue({ status: 'REFUNDED' }), 'order_refunded'],
      ['the open order is older than 3 days', null, 'too_old'],
    ])('never re-sends a purchase when %s: lookup only, urgent alert, still open', async (_why, arrange, reason) => {
      const staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
      engine = new ProviderEngine(prisma, registry, crypto, metrics, tracing, undefined, undefined, staff as any);
      prisma.order.findUnique = jest.fn().mockResolvedValue({ status: 'PAID' });
      (arrange as any)?.();
      prisma.orderItem.findUnique.mockResolvedValue({ productNameAr: 'بطاقة', quantity: 1, order: { id: 'o-1', orderNumber: 'PTN-1' } });
      prisma.provider.findUnique = jest.fn().mockResolvedValue({ name: 'FazerCards', code: 'fazercards' });
      const extra = reason === 'too_old' ? { createdAt: new Date(Date.now() - 4 * 24 * 3600_000) } : {};
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1', 'PROCESSING', false, extra));

      expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(callUpdates(prisma).some((u: any) => u.data.openOrder === false)).toBe(false);
      expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.no_resend', priority: 'URGENT' }));
      expect(JSON.stringify(staff.notify.mock.calls)).toContain(reason);
    });

    it('a supplier that times its re-send window from the first send gets the intent time in the key when no reply was stored', async () => {
      primary.marksFirstSend = true;
      const createdAt = new Date(Date.now() - 30 * 60_000);
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending(null, 'PROCESSING', false, { createdAt, idempotencyKey: 'K1' }));
      primary.fulfil.mockResolvedValue({ status: 'PENDING', providerRef: 'ext-5', raw: { order_id: 'ext-5' } });

      await engine.pollItem('item-1');

      expect(primary.fulfil.mock.calls[0][0].idempotencyKey).toBe(`K1~t${createdAt.getTime()}`);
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

    it('an intent with no answer yet is left alone until it is stale (a worker may still be sending it)', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending(null, 'PROCESSING', false, { createdAt: new Date() }));
      expect((await engine.pollItem('item-1')).status).toBe('PROCESSING');
      expect(registry.credentialsFor).not.toHaveBeenCalled();
      expect(primary.fulfil).not.toHaveBeenCalled();
    });

    it('a stale intent with no answer is asked about with the same key at the same supplier', async () => {
      primary.lookupByKey = jest.fn().mockResolvedValue(delivered('gd-1'));
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending(null, 'PROCESSING', false, { createdAt: new Date(Date.now() - 10 * 60_000) }));
      expect((await engine.pollItem('item-1')).status).toBe('DELIVERED');
      expect(primary.lookupByKey).toHaveBeenCalledWith('K1', {});
      expect(primary.fulfil).not.toHaveBeenCalled();
    });

    it('never re-sends an order for an item settled another way', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1', 'DELIVERED'));
      expect((await engine.pollItem('item-1')).status).toBe('DELIVERED');
      expect(primary.fulfil).not.toHaveBeenCalled();
    });

    it('never touches the supplier for a legacy order whose item is no longer processing', async () => {
      prisma.orderItem.findUniqueOrThrow.mockResolvedValue(pending('unconfirmed:K1', 'DELIVERED', true));
      expect((await engine.pollItem('item-1')).status).toBe('DELIVERED');
      expect(primary.fulfil).not.toHaveBeenCalled();
      expect(registry.credentialsFor).not.toHaveBeenCalled();
    });
  });
});
