import { randomUUID } from 'crypto';
import nock from 'nock';

import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { OutboxService } from '../../src/common/outbox/outbox.service';
import { AuditService } from '../../src/common/audit/audit.service';
import { ReferenceService } from '../../src/common/reference/reference.service';
import { OrdersService } from '../../src/modules/orders/orders.service';
import { RefundsService } from '../../src/modules/refunds/refunds.service';
import { WalletService } from '../../src/modules/wallet/wallet.service';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { StaffNotificationsService } from '../../src/modules/staff-notifications/staff-notifications.service';
import { FulfilmentProcessor } from '../../src/modules/queues/processors/fulfilment.processor';
import { GamesDropAdapter } from '../../src/modules/providers/adapters/gamesdrop.adapter';
import { FazerCardsAdapter } from '../../src/modules/providers/adapters/fazercards.adapter';
import { FoxReloadAdapter } from '../../src/modules/providers/adapters/foxreload.adapter';
import { FulfilOutcome } from '../../src/modules/providers/adapters/provider-adapter.interface';
import { LegacyCodeRedactionService, REDACT_KEY } from '../../src/modules/providers/legacy-code-redaction.service';
import { findOpenSupplierOrder } from '../../src/modules/providers/supplier-order';

/**
 * حماية الدفع المزدوج للمورّدين (الأمر 002، P0-1) على Postgres حقيقي: الأقفال والفهرس الفريد الجزئي
 * ونية الشراء المسجّلة قبل الإرسال لا تُختبر بمحاكاة Prisma. لا اتصال بأي مورّد حقيقي: محوّلات وهمية
 * أو nock فقط.
 */
describe('Supplier double payment guard (Postgres)', () => {
  let prisma: PrismaService;
  let crypto: CryptoService;
  let orders: OrdersService;
  let refunds: RefundsService;
  let wallet: WalletService;
  let staff: StaffNotificationsService;
  let userId: string;
  let adminId: string;
  let productId: string;
  let seq = 0;

  const metrics = () => ({
    providerCalls: { inc: jest.fn() }, providerDuration: { startTimer: jest.fn(() => jest.fn()) },
    providerFailovers: { inc: jest.fn() }, fulfilmentAttempts: { inc: jest.fn() },
  });
  const tracing = {
    withSpan: (_n: string, _a: unknown, fn: (s: any) => Promise<unknown>) => fn({ setAttribute: jest.fn() }),
    traceId: () => undefined,
  };
  const delivered = (ref: string, code = `CODE-${randomUUID()}`): FulfilOutcome => ({
    status: 'DELIVERED', providerRef: ref, results: [{ resultType: 'code', value: code }], raw: { order_id: ref },
  });
  const code = (r: PromiseSettledResult<unknown>) =>
    r.status === 'rejected' ? (r.reason as { response?: { error?: string } }).response?.error ?? String(r.reason) : null;

  /** باب يُفتح من الاختبار: يُمسك ردّ المورّد حتى يقرّر الاختبار. */
  function gate() {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  }

  type Sup = { id: string; adapter: Record<string, any>; code: string; creds?: Record<string, unknown> };
  function engineFor(suppliers: Sup[], m = metrics()) {
    const registry = {
      candidatesFor: jest.fn(async () =>
        (await prisma.productProvider.findMany({ where: { productId }, include: { provider: true }, orderBy: { priority: 'asc' } }))),
      credentialsFor: jest.fn((id: string) => {
        const s = suppliers.find((x) => x.id === id)!;
        return Promise.resolve({ adapter: s.adapter, creds: s.creds ?? { baseUrl: 'https://provider.test', apiKey: 'k', timeoutMs: 300, config: {} }, code: s.code });
      }),
    };
    return new ProviderEngine(prisma, registry as any, crypto, m as any, tracing as any, undefined, undefined, staff);
  }

  async function supplier(codeName: string, priority: number, cost = '0.5', sku?: string) {
    const p = await prisma.provider.create({
      data: { code: `${codeName}-${seq++}`, name: codeName, baseUrl: 'https://provider.test', apiKeyEnc: 'x' },
    });
    await prisma.productProvider.create({ data: { productId, providerId: p.id, providerSku: sku ?? `${100 + seq}`, providerCost: cost, priority } });
    return p.id;
  }

  async function paidOrder(itemStatus: 'PENDING' | 'PROCESSING' = 'PENDING') {
    const order = await prisma.order.create({
      data: {
        orderNumber: `PTN-DP-${Date.now()}-${seq++}`, userId, status: 'PAID', paidAt: new Date(),
        subtotal: 40, total: 40, currency: 'MRU', baseCurrency: 'USD', fxRate: 39.8, totalBase: 1.01,
        items: {
          create: {
            productId, productNameAr: 'بطاقة', productNameEn: 'Card', quantity: 1,
            unitPrice: 40, unitCost: 0.5, lineTotal: 40, status: itemStatus,
          },
        },
      },
      include: { items: true },
    });
    await prisma.payment.create({
      data: {
        orderId: order.id, userId, gateway: 'WALLET', status: 'CAPTURED', amount: 40, currency: 'MRU', baseCurrency: 'USD',
        fxRate: 39.8, amountBase: 1.01, capturedAt: new Date(), gatewayRef: `wallet_${Date.now()}_${seq++}`,
      },
    });
    return { orderId: order.id, itemId: order.items[0].id, orderNumber: order.orderNumber };
  }

  const item = (id: string) => prisma.orderItem.findUniqueOrThrow({ where: { id } });
  const openRows = (itemId: string) => prisma.providerCall.findMany({ where: { orderItemId: itemId, openOrder: true } });
  const urgent = (type: string) => prisma.staffNotification.findMany({ where: { type, priority: 'URGENT' } });
  const processorFor = (engine: ProviderEngine) => new FulfilmentProcessor(prisma, engine, orders, tracing as any);
  const reconcile = (engine: ProviderEngine) => processorFor(engine).process({ name: 'poll-pending', id: 'j', attemptsMade: 0, data: {} } as any);
  const age = (itemId: string, minutes: number) => prisma.$executeRaw`
    UPDATE "provider_calls" SET "createdAt" = NOW() - make_interval(mins => ${minutes}::int) WHERE "orderItemId" = ${itemId}::uuid AND "openOrder"`;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    crypto = new CryptoService({ getOrThrow: () => 'a'.repeat(64) } as any);
    wallet = new WalletService(prisma);
    refunds = new RefundsService(prisma, wallet, {} as any, new OutboxService(prisma));
    orders = new OrdersService(prisma, crypto, new OutboxService(prisma), new AuditService(prisma), new ReferenceService(prisma));
    staff = new StaffNotificationsService(prisma);
  });

  afterAll(() => prisma.$disconnect());
  afterEach(() => nock.cleanAll());

  beforeEach(async () => {
    for (const [c, isBase] of [['USD', true], ['MRU', false]] as const) {
      await prisma.currency.upsert({ where: { code: c }, update: {}, create: { code: c, nameAr: c, nameEn: c, symbol: c, isBase } });
    }
    const category = await prisma.category.create({ data: { slug: `dp-${Date.now()}-${seq++}`, nameAr: 'فئة', nameEn: 'Cat' } });
    productId = (await prisma.product.create({
      data: {
        sku: `DP-${Date.now()}-${seq++}`, type: 'GIFT_CARD', delivery: 'AUTO_PROVIDER',
        nameAr: 'بطاقة', nameEn: 'Card', costPrice: 0.5, sellPrice: 1.01, currency: 'USD', categoryId: category.id,
      },
    })).id;
    userId = (await prisma.user.create({ data: { email: `b-${randomUUID()}@test.local`, fullName: 'B', passwordHash: 'x' } })).id;
    adminId = (await prisma.user.create({ data: { email: `a-${randomUUID()}@test.local`, fullName: 'A', passwordHash: 'x' } })).id;
  });

  // ─────────── 1) شراء واحد فقط للبند الواحد ───────────
  describe('one purchase per item', () => {
    it('five concurrent fulfils of one item (two workers, queue re-delivery) buy once', async () => {
      const a = await supplier('gamesdrop', 0);
      const { itemId } = await paidOrder();
      const g = gate();
      const adapter = { fulfil: jest.fn(async () => { await g.opened; return delivered('gd-1'); }) };
      const engines = [engineFor([{ id: a, adapter, code: 'gamesdrop' }]), engineFor([{ id: a, adapter, code: 'gamesdrop' }])];

      const runs = Promise.allSettled([0, 1, 2, 3, 4].map((i) => engines[i % 2].fulfilItem(itemId)));
      await new Promise((r) => setTimeout(r, 200));
      g.open();
      await runs;

      expect(adapter.fulfil).toHaveBeenCalledTimes(1);
      expect((await item(itemId)).status).toBe('DELIVERED');
      expect(await prisma.orderResult.count({ where: { orderItemId: itemId } })).toBe(1);
      expect(await prisma.providerCall.count({ where: { orderItemId: itemId, endpoint: 'fulfil' } })).toBe(1);
      expect(await openRows(itemId)).toHaveLength(0);
    });

    it('the database refuses a second open supplier order for the same item', async () => {
      const a = await supplier('gamesdrop', 0);
      const b = await supplier('reloadly', 1);
      const { itemId } = await paidOrder('PROCESSING');
      const row = (providerId: string) => prisma.providerCall.create({
        data: { providerId, orderItemId: itemId, endpoint: 'fulfil', requestBody: {}, success: true, openOrder: true },
      });
      await row(a);
      await expect(row(b)).rejects.toMatchObject({ code: 'P2002' });
    });

    it('an accepted order keeps the item bound to that supplier: a staff retry forcing another one is a 409', async () => {
      const a = await supplier('gamesdrop', 0);
      const b = await supplier('reloadly', 1);
      const { itemId } = await paidOrder();
      const first = { fulfil: jest.fn(() => Promise.resolve({ status: 'PENDING' as const, providerRef: 'gd-77', raw: { order_id: 'gd-77' } })) };
      const second = { fulfil: jest.fn(() => Promise.resolve(delivered('rl-1'))) };
      const engine = engineFor([{ id: a, adapter: first, code: 'gamesdrop' }, { id: b, adapter: second, code: 'reloadly' }]);

      await engine.fulfilItem(itemId);
      expect((await openRows(itemId)).map((r) => r.providerId)).toEqual([a]);
      // البند عند المورّد: لا إعادة محاولة، ولا مورّد آخر
      await expect(engine.retry(itemId, b)).rejects.toMatchObject({ status: 409 });
      // حتى لو صار البند «فاشلًا» بطريق ما والطلب ما زال مفتوحًا
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'FAILED' } });
      await expect(engine.retry(itemId, b)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ error: 'SUPPLIER_ORDER_OPEN' }) });
      await engine.fulfilItem(itemId, b);
      expect(second.fulfil).not.toHaveBeenCalled();
    });

    it('a legacy open order (written before this change) still blocks another supplier', async () => {
      const a = await supplier('gamesdrop', 0);
      const b = await supplier('reloadly', 1);
      const { itemId } = await paidOrder();
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'FAILED' } });
      await prisma.providerCall.create({
        data: {
          providerId: a, orderItemId: itemId, endpoint: 'fulfil', idempotencyKey: `K-${seq++}`,
          requestBody: {}, responseBody: { order_id: 'unconfirmed:x' }, success: true,
        },
      });
      const second = { fulfil: jest.fn() };
      const engine = engineFor([{ id: a, adapter: { fulfil: jest.fn() }, code: 'gamesdrop' }, { id: b, adapter: second, code: 'reloadly' }]);
      await expect(engine.retry(itemId, b)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'SUPPLIER_ORDER_OPEN' }) });
      expect(second.fulfil).not.toHaveBeenCalled();
    });
  });

  // ─────────── 2) لا تسليم يدوي ما دام طلب المورّد مفتوحًا ───────────
  describe('manual completion while a supplier order is open', () => {
    it('manual delivery racing the engine is refused with 409 SUPPLIER_ORDER_OPEN, and the supplier codes reach the customer once', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId } = await paidOrder();
      const g = gate();
      const adapter = { fulfil: jest.fn(async () => { await g.opened; return delivered('gd-2'); }) };
      const engine = engineFor([{ id: a, adapter, code: 'gamesdrop' }]);

      const run = engine.fulfilItem(itemId);
      // انتظر حتى تُكتب نية الشراء قبل الإرسال
      for (let i = 0; i < 50 && !(await openRows(itemId)).length; i++) await new Promise((r) => setTimeout(r, 20));
      expect(await openRows(itemId)).toHaveLength(1);

      const manual = await Promise.allSettled([orders.deliverManually(orderId, itemId, { values: ['HAND-1'] }, adminId)]);
      expect(code(manual[0])).toBe('SUPPLIER_ORDER_OPEN');
      expect((manual[0] as PromiseRejectedResult).reason.status).toBe(409);

      g.open();
      await run;
      expect((await item(itemId)).status).toBe('DELIVERED');
      const results = await prisma.orderResult.findMany({ where: { orderItemId: itemId } });
      expect(results.map((r) => r.providerRef)).toEqual(['gd-2']);
    });

    it('manual delivery that wins before the purchase intent stops the engine from buying at all', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId } = await paidOrder();
      const g = gate();
      const adapter = { fulfil: jest.fn(() => Promise.resolve(delivered('gd-3'))) };
      const engine = engineFor([{ id: a, adapter, code: 'gamesdrop' }]);
      // يُمسك المحرّك بعد الحجز وقبل نية الشراء (قراءة بيانات المورّد)
      const creds = (engine as any).registry.credentialsFor;
      const original = creds.getMockImplementation();
      creds.mockImplementation(async (id: string) => { await g.opened; return original(id); });

      const run = engine.fulfilItem(itemId);
      for (let i = 0; i < 50 && (await item(itemId)).status !== 'PROCESSING'; i++) await new Promise((r) => setTimeout(r, 20));
      await orders.deliverManually(orderId, itemId, { values: ['HAND-2'] }, adminId);
      g.open();
      await run;

      expect(adapter.fulfil).not.toHaveBeenCalled();
      expect(await prisma.providerCall.count({ where: { orderItemId: itemId } })).toBe(0);
      expect((await item(itemId)).status).toBe('DELIVERED');
    });

    it('deliver-from-stock skips an item with an open supplier order', async () => {
      const a = await supplier('gamesdrop', 0);
      await prisma.product.update({ where: { id: productId }, data: { delivery: 'MANUAL' } });
      const { orderId, itemId } = await paidOrder();
      await prisma.providerCall.create({
        data: { providerId: a, orderItemId: itemId, endpoint: 'fulfil', requestBody: {}, success: true, openOrder: true },
      });
      await prisma.productCode.create({ data: { productId, codeEnc: crypto.encrypt('STOCK-1') } });

      await expect(orders.deliverFromStock(orderId, adminId)).resolves.toBe(0);
      expect(await prisma.productCode.count({ where: { isUsed: true } })).toBe(0);
    });

    it('a full refund is still refused while the item is with the supplier', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId } = await paidOrder();
      const adapter = { fulfil: jest.fn(() => Promise.resolve({ status: 'PENDING' as const, providerRef: 'gd-9', raw: { order_id: 'gd-9' } })) };
      await engineFor([{ id: a, adapter, code: 'gamesdrop' }]).fulfilItem(itemId);
      await expect(refunds.request(orderId, undefined, 'x', adminId)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ITEM_IN_FLIGHT' }) });
    });
  });

  // ─────────── 3) انقطاع الاتصال وتوقف العامل ───────────
  describe('network drop and worker crash', () => {
    it('timeout → unconfirmed → the same supplier is looked up by the same key; another supplier is never tried', async () => {
      const a = await supplier('gamesdrop', 0);
      const b = await supplier('reloadly', 1);
      const { itemId } = await paidOrder();
      const first = {
        fulfil: jest.fn((req: { idempotencyKey: string }) => Promise.resolve({
          status: 'PENDING' as const, providerRef: `unconfirmed:${req.idempotencyKey}`, raw: { order_id: `unconfirmed:${req.idempotencyKey}` },
        })),
        lookupByKey: jest.fn(),
        checkStatus: jest.fn(),
      };
      const second = { fulfil: jest.fn(() => Promise.resolve(delivered('rl-2'))) };
      const engine = engineFor([{ id: a, adapter: first, code: 'gamesdrop' }, { id: b, adapter: second, code: 'reloadly' }]);

      await engine.fulfilItem(itemId);
      const key = first.fulfil.mock.calls[0][0].idempotencyKey;
      expect((await item(itemId)).status).toBe('PROCESSING');

      // لم يجده بعد: يبقى مفتوحًا عند المورّد نفسه
      first.lookupByKey.mockResolvedValueOnce({ status: 'PENDING', providerRef: `unconfirmed:${key}`, raw: { order_id: `unconfirmed:${key}` } });
      await age(itemId, 1);
      await reconcile(engine);
      expect((await item(itemId)).status).toBe('PROCESSING');

      // وُجد ونُفّذ: يُسلَّم منه
      first.lookupByKey.mockResolvedValueOnce(delivered('gd-found'));
      await reconcile(engine);
      expect(first.lookupByKey).toHaveBeenCalledWith(key, expect.anything());
      expect((await item(itemId)).status).toBe('DELIVERED');
      expect(second.fulfil).not.toHaveBeenCalled();
      expect(first.fulfil).toHaveBeenCalledTimes(1);
      expect(await openRows(itemId)).toHaveLength(0);
    });

    it('a worker that dies after writing the purchase intent leaves an open order the reconciler resolves at the same supplier', async () => {
      const a = await supplier('gamesdrop', 0);
      const b = await supplier('reloadly', 1);
      const { orderId, itemId } = await paidOrder();
      const first = { fulfil: jest.fn(), lookupByKey: jest.fn(), checkStatus: jest.fn() };
      const second = { fulfil: jest.fn(() => Promise.resolve(delivered('rl-3'))) };
      const m = metrics();
      // «توقف العامل» بعد تسجيل النية وقبل الإرسال
      m.providerDuration.startTimer.mockImplementationOnce(() => { throw new Error('worker killed'); });
      const engine = engineFor([{ id: a, adapter: first, code: 'gamesdrop' }, { id: b, adapter: second, code: 'reloadly' }], m);

      await expect(engine.fulfilItem(itemId)).rejects.toThrow('worker killed');
      const [intent] = await openRows(itemId);
      expect(intent).toMatchObject({ providerId: a, endpoint: 'fulfil', responseBody: null });
      expect(first.fulfil).not.toHaveBeenCalled();
      // ظاهر ومحمي: لا تسليم يدوي ولا شراء من مورّد آخر
      await expect(orders.deliverManually(orderId, itemId, { values: ['X'] }, adminId)).rejects.toMatchObject({ status: 409 });

      // قبل أن تتقادم النية لا يُسأل المورّد (ربما ما زال عامل يرسل)
      await reconcile(engine);
      expect(first.lookupByKey).not.toHaveBeenCalled();

      await age(itemId, 10);
      first.lookupByKey.mockResolvedValue(delivered('gd-late'));
      await reconcile(engine);
      expect(first.lookupByKey).toHaveBeenCalledWith(intent.idempotencyKey ?? (intent.requestBody as any).idempotencyKey, expect.anything());
      expect(first.fulfil).not.toHaveBeenCalled();
      expect(second.fulfil).not.toHaveBeenCalled();
      expect(await item(itemId)).toMatchObject({ status: 'DELIVERED', claimedAt: null });
      // الطلب كان «مدفوعًا» (لم يُنقل إلى «قيد المعالجة»): يكتمل عبرها، لا خطأ انتقال
      expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('COMPLETED');
    });

    it('a claim abandoned before any purchase intent is released for staff; a legacy stuck item is left alone', async () => {
      await supplier('gamesdrop', 0);
      const fresh = await paidOrder('PROCESSING');
      const legacy = await paidOrder('PROCESSING');
      await prisma.$executeRaw`UPDATE "order_items" SET "claimedAt" = NOW() - INTERVAL '30 minutes', "updatedAt" = NOW() - INTERVAL '30 minutes' WHERE "id" = ${fresh.itemId}::uuid`;
      await prisma.$executeRaw`UPDATE "order_items" SET "updatedAt" = NOW() - INTERVAL '30 minutes' WHERE "id" = ${legacy.itemId}::uuid`;

      await reconcile(engineFor([]));

      expect(await item(fresh.itemId)).toMatchObject({ status: 'FAILED', lastError: expect.stringMatching(/^claim_abandoned/) });
      expect((await item(legacy.itemId)).status).toBe('PROCESSING');
    });

    it('an order the reconciler cannot resolve raises one urgent notice after repeated checks', async () => {
      const a = await supplier('reloadly', 0);
      const { itemId, orderNumber } = await paidOrder();
      const adapter = {
        fulfil: jest.fn((req: { idempotencyKey: string }) => Promise.resolve({
          status: 'PENDING' as const, providerRef: `unconfirmed:${req.idempotencyKey}`, raw: { order_id: `unconfirmed:${req.idempotencyKey}` },
        })),
        // Reloadly: «غير موجود» لا يثبت شيئًا (قد يتأخر التقرير)
        lookupByKey: jest.fn(() => Promise.resolve({ status: 'FAILED' as const, errorCode: 'order_not_found', errorMessage: 'none', retryable: true, raw: {} })),
      };
      const engine = engineFor([{ id: a, adapter, code: 'reloadly' }]);
      await engine.fulfilItem(itemId);
      await age(itemId, 60);
      await prisma.$executeRaw`UPDATE "provider_calls" SET "checks" = 29 WHERE "orderItemId" = ${itemId}::uuid AND "openOrder"`;

      await reconcile(engine);
      await reconcile(engine);

      expect((await item(itemId)).status).toBe('PROCESSING');
      const notices = await urgent('supplier.unresolved');
      expect(notices).toHaveLength(1);
      expect(notices[0].title).toContain(orderNumber);
    });
  });

  // ─────────── 4) GamesDrop: «غير موجود» بعد مهلة الإنشاء ───────────
  describe('GamesDrop ORDER_NOT_FOUND after a create-order timeout', () => {
    const BASE = 'https://partner.gamesdrop.test';
    const creds = { baseUrl: BASE, apiKey: 'shop-token', timeoutMs: 200, config: {} };

    async function timedOut() {
      const a = await supplier('gamesdrop', 0);
      const b = await supplier('reloadly', 1);
      const { itemId } = await paidOrder();
      const second = { fulfil: jest.fn(() => Promise.resolve(delivered('rl-4'))) };
      const engine = engineFor([{ id: a, adapter: new GamesDropAdapter(), code: 'gamesdrop', creds }, { id: b, adapter: second, code: 'reloadly' }]);
      // سعر واحد للمورّدَين: لا مقارنة لحظية هنا
      nock(BASE).post('/api/v1/offers/find-one').reply(200, { price: 0.4, currency: 'USD' });
      nock(BASE).post('/api/v1/offers/create-order').delay(1000).reply(200, { orderId: 1 });
      await engine.fulfilItem(itemId);
      return { engine, itemId, a, b, second };
    }

    it('one early "not found" no longer fails the item; it stays bound to GamesDrop', async () => {
      const { engine, itemId, b, second } = await timedOut();
      expect((await item(itemId)).status).toBe('PROCESSING');
      await age(itemId, 1);
      nock(BASE).post('/api/v1/offers/order-status').reply(200, { error: 'ORDER_NOT_FOUND' });
      await reconcile(engine);

      expect((await item(itemId)).status).toBe('PROCESSING');
      await expect(engine.retry(itemId, b)).rejects.toMatchObject({ status: 409 });
      expect(second.fulfil).not.toHaveBeenCalled();
    });

    it('is released only after repeated "not found" answers over the safe window', async () => {
      const { engine, itemId } = await timedOut();
      await age(itemId, 1);
      nock(BASE).post('/api/v1/offers/order-status').times(3).reply(200, { error: 'ORDER_NOT_FOUND' });
      for (let i = 0; i < 3; i++) await reconcile(engine);
      // ثلاث إجابات، لكن قبل انقضاء النافذة الآمنة
      expect((await item(itemId)).status).toBe('PROCESSING');

      await age(itemId, 20);
      nock(BASE).post('/api/v1/offers/order-status').reply(200, { error: 'ORDER_NOT_FOUND' });
      await reconcile(engine);
      expect(await item(itemId)).toMatchObject({ status: 'FAILED', lastError: expect.stringMatching(/^order_not_found/) });
      expect(await openRows(itemId)).toHaveLength(0);
    });

    async function released() {
      const t = await timedOut();
      await age(t.itemId, 20);
      nock(BASE).post('/api/v1/offers/order-status').times(3).reply(200, { error: 'ORDER_NOT_FOUND' });
      for (let i = 0; i < 3; i++) await reconcile(t.engine);
      expect((await item(t.itemId)).status).toBe('FAILED');
      return t;
    }

    it('after a release the next purchase is pinned to GamesDrop with the same key, even if another supplier now ranks first', async () => {
      const { engine, itemId, a, b, second } = await released();
      const [first] = await prisma.providerCall.findMany({ where: { orderItemId: itemId, endpoint: 'fulfil' } });
      await prisma.productProvider.updateMany({ where: { providerId: b }, data: { priority: -1 } });

      await expect(engine.retry(itemId, b)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ error: 'SUPPLIER_ORDER_OPEN' }) });
      let sentKey: string | undefined;
      nock(BASE).post('/api/v1/offers/find-one').reply(200, { price: 0.4, currency: 'USD' });
      nock(BASE).post('/api/v1/offers/create-order', (body: { transactionId?: string }) => { sentKey = body.transactionId; return true; })
        .reply(200, { orderId: 77, status: 'COMPLETED', key: 'GD-PIN-1' });
      await engine.retry(itemId);

      expect(second.fulfil).not.toHaveBeenCalled();
      expect((await item(itemId)).status).toBe('DELIVERED');
      const sentFirst = first.idempotencyKey ?? (first.requestBody as { idempotencyKey: string }).idempotencyKey;
      expect(sentKey).toBe(sentFirst);
      expect((await prisma.providerCall.findMany({ where: { orderItemId: itemId, endpoint: 'fulfil' } })).every((c) => c.providerId === a)).toBe(true);
    });

    it('a released order that appears later, after a manual delivery, is held encrypted with an urgent alert', async () => {
      const { engine, itemId } = await released();
      const { orderId } = await prisma.orderItem.findUniqueOrThrow({ where: { id: itemId }, select: { orderId: true } });
      await orders.deliverManually(orderId, itemId, { values: ['HAND-GD'] }, adminId);
      // مراقبة كل ساعة
      await prisma.$executeRaw`UPDATE "provider_calls" SET "checkedAt" = NOW() - INTERVAL '2 hours' WHERE "orderItemId" = ${itemId}::uuid AND "errorCode" = 'order_not_found'`;
      nock(BASE).post('/api/v1/offers/order-status').reply(200, { orderId: 91, status: 'COMPLETED', key: 'GD-APPEARED' });
      await reconcile(engine);

      expect((await prisma.orderResult.findMany({ where: { orderItemId: itemId } })).map((r) => r.providerRef)).toEqual(['manual']);
      const held = await prisma.supplierHeldResult.findMany({ where: { orderItemId: itemId } });
      expect(held).toHaveLength(1);
      expect(held[0].reason).toBe('after_manual');
      expect(crypto.decrypt(held[0].valueEnc)).toBe('GD-APPEARED');
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(1);
      expect(await prisma.providerCall.count({ where: { orderItemId: itemId, errorCode: 'order_appeared_after_release' } })).toBe(1);
      // لا يُسأل عنه بعد ظهوره
      await prisma.$executeRaw`UPDATE "provider_calls" SET "checkedAt" = NOW() - INTERVAL '2 hours' WHERE "orderItemId" = ${itemId}::uuid`;
      await reconcile(engine);
      expect(nock.pendingMocks()).toHaveLength(0);
    });

    it('found later (executed) is delivered from GamesDrop, never bought elsewhere', async () => {
      const { engine, itemId, second } = await timedOut();
      await age(itemId, 1);
      nock(BASE).post('/api/v1/offers/order-status').reply(200, { error: 'ORDER_NOT_FOUND' });
      await reconcile(engine);
      nock(BASE).post('/api/v1/offers/order-status').reply(200, { orderId: 55, status: 'COMPLETED', key: 'GD-KEY-1' });
      await reconcile(engine);

      expect((await item(itemId)).status).toBe('DELIVERED');
      expect(second.fulfil).not.toHaveBeenCalled();
      const calls = await prisma.providerCall.findMany({ where: { orderItemId: itemId } });
      expect(JSON.stringify(calls)).not.toContain('GD-KEY-1');
    });
  });

  // ─────────── 5) تسليم متأخر من المورّد: تشفير + تنبيه عاجل ───────────
  describe('a supplier delivering after the item was settled another way', () => {
    it('late codes after a staff close and manual delivery are stored encrypted, not given to the customer, and raise one urgent alert', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId, orderNumber } = await paidOrder();
      const g = gate();
      const adapter = { fulfil: jest.fn(async () => { await g.opened; return delivered('gd-late', 'LATE-SECRET-1'); }) };
      const engine = engineFor([{ id: a, adapter, code: 'gamesdrop' }]);

      const run = engine.fulfilItem(itemId);
      for (let i = 0; i < 50 && !(await openRows(itemId)).length; i++) await new Promise((r) => setTimeout(r, 20));
      // الموظف أغلق الشراء (بعد 10 دقائق) ثم سلّم يدويًا، ثم ردّ المورّد بالأكواد
      await prisma.$executeRaw`UPDATE "order_items" SET "updatedAt" = NOW() - INTERVAL '20 minutes' WHERE "id" = ${itemId}::uuid`;
      await age(itemId, 20);
      await orders.closeSupplierOrder(orderId, itemId, adminId, 'المورّد قال لم ينفّذ');
      expect(await openRows(itemId)).toHaveLength(0);
      await orders.deliverManually(orderId, itemId, { values: ['HAND-3'] }, adminId);
      g.open();
      await run;

      // الزبون يرى تسليمه اليدوي فقط
      expect((await prisma.orderResult.findMany({ where: { orderItemId: itemId } })).map((r) => r.providerRef)).toEqual(['manual']);
      const held = await prisma.supplierHeldResult.findMany({ where: { orderItemId: itemId } });
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({ providerId: a, providerRef: 'gd-late', reason: 'after_manual', resultType: 'code' });
      expect(held[0].valueEnc).not.toContain('LATE-SECRET-1');
      expect(crypto.decrypt(held[0].valueEnc)).toBe('LATE-SECRET-1');

      const alerts = await urgent('supplier.duplicate_purchase');
      expect(alerts).toHaveLength(1);
      expect(alerts[0].title).toContain(orderNumber);
      expect(JSON.stringify(alerts[0])).not.toContain('LATE-SECRET-1');

      // الموظف يكشفها بصلاحية، مع سجل تدقيق
      const revealed = await orders.revealHeldResults(orderId, itemId, adminId);
      expect(revealed.map((r) => r.value)).toEqual(['LATE-SECRET-1']);
      expect(await prisma.auditLog.count({ where: { action: 'orders.reveal_held_result', entityId: itemId } })).toBe(1);
    });

    it('codes delivered after the order was refunded are held encrypted with an urgent alert', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId } = await paidOrder();
      const adapter = {
        fulfil: jest.fn(async () => {
          await prisma.order.update({ where: { id: orderId }, data: { status: 'REFUNDED' } });
          return delivered('gd-r', 'REFUND-SECRET');
        }),
      };
      await engineFor([{ id: a, adapter, code: 'gamesdrop' }]).fulfilItem(itemId);

      expect(await prisma.orderResult.count({ where: { orderItemId: itemId } })).toBe(0);
      expect(await prisma.supplierHeldResult.findMany({ where: { orderItemId: itemId } })).toEqual([
        expect.objectContaining({ reason: 'after_refunded', providerRef: 'gd-r' }),
      ]);
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(1);
    });

    it('the same supplier delivery seen twice is not a duplicate', async () => {
      const a = await supplier('gamesdrop', 0);
      const { itemId } = await paidOrder();
      const adapter = {
        fulfil: jest.fn((req: { idempotencyKey: string }) => Promise.resolve({
          status: 'PENDING' as const, providerRef: `unconfirmed:${req.idempotencyKey}`, raw: { order_id: `unconfirmed:${req.idempotencyKey}` },
        })),
        lookupByKey: jest.fn(() => Promise.resolve(delivered('gd-same', 'SAME-CODE'))),
      };
      const engine = engineFor([{ id: a, adapter, code: 'gamesdrop' }]);
      await engine.fulfilItem(itemId);
      await age(itemId, 1);
      await Promise.all([engine.pollItem(itemId), engine.pollItem(itemId)]);

      expect((await item(itemId)).status).toBe('DELIVERED');
      expect(await prisma.orderResult.count({ where: { orderItemId: itemId } })).toBe(1);
      expect(await prisma.supplierHeldResult.count()).toBe(0);
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(0);
    });
  });

  // ─────────── 5ب) ملاحظات مراجعة الدفع (الأمر 002، الجولة الثانية) ───────────
  describe('payment review follow-ups', () => {
    const unconfirmedAdapter = (extra: Record<string, unknown> = {}) => ({
      fulfil: jest.fn((req: { idempotencyKey: string }) => Promise.resolve({
        status: 'PENDING' as const, providerRef: `unconfirmed:${req.idempotencyKey}`, raw: { order_id: `unconfirmed:${req.idempotencyKey}` },
      })),
      checkStatus: jest.fn(),
      ...extra,
    });

    it('never re-sends a purchase for a refunded order (no lookup at that supplier): it alerts the owner instead', async () => {
      const a = await supplier('foxreload', 0);
      const { orderId, itemId } = await paidOrder();
      const adapter = unconfirmedAdapter();
      const engine = engineFor([{ id: a, adapter, code: 'foxreload' }]);
      await engine.fulfilItem(itemId);
      // استرجاع عبر البوابة: الطلب «مسترجع» والبند بقي «قيد المعالجة»
      await prisma.order.update({ where: { id: orderId }, data: { status: 'REFUNDED' } });
      await age(itemId, 10);
      await reconcile(engine);

      expect(adapter.fulfil).toHaveBeenCalledTimes(1);
      expect(await openRows(itemId)).toHaveLength(1);
      expect(await urgent('supplier.no_resend')).toHaveLength(1);
    });

    it('never re-sends an open order older than 3 days', async () => {
      const a = await supplier('foxreload', 0);
      const { itemId } = await paidOrder();
      const adapter = unconfirmedAdapter();
      const engine = engineFor([{ id: a, adapter, code: 'foxreload' }]);
      await engine.fulfilItem(itemId);
      await age(itemId, 4 * 24 * 60);
      await reconcile(engine);
      expect(adapter.fulfil).toHaveBeenCalledTimes(1);
      expect(await urgent('supplier.no_resend')).toHaveLength(1);
    });

    it('a crashed intent re-sent to a first-send-aware supplier carries the intent time, and the first unconfirmed ref is kept', async () => {
      const a = await supplier('fazercards', 0);
      const { itemId } = await paidOrder();
      const adapter = unconfirmedAdapter({ marksFirstSend: true });
      const m = metrics();
      m.providerDuration.startTimer.mockImplementationOnce(() => { throw new Error('worker killed'); });
      const engine = engineFor([{ id: a, adapter, code: 'fazercards' }], m);
      await expect(engine.fulfilItem(itemId)).rejects.toThrow('worker killed');
      await age(itemId, 10);
      const [intent] = await openRows(itemId);
      await reconcile(engine);

      const key = intent.idempotencyKey ?? (intent.requestBody as { idempotencyKey: string }).idempotencyKey;
      expect(adapter.fulfil).toHaveBeenCalledTimes(1);
      expect(adapter.fulfil.mock.calls[0][0].idempotencyKey).toBe(`${key}~t${intent.createdAt.getTime()}`);
      const [row] = await openRows(itemId);
      expect((row.responseBody as { order_id: string }).order_id).toBe(`unconfirmed:${key}~t${intent.createdAt.getTime()}`);
      // المحاولة التالية بالمرجع المحفوظ نفسه
      await reconcile(engine);
      expect(adapter.fulfil.mock.calls[1][0].idempotencyKey).toBe(`${key}~t${intent.createdAt.getTime()}`);
    });

    it('a refusal of a re-send is not a refusal of the first order: it stays open, keeps its key, and staff are told once', async () => {
      const a = await supplier('foxreload', 0);
      const { itemId } = await paidOrder();
      const adapter = unconfirmedAdapter();
      const engine = engineFor([{ id: a, adapter, code: 'foxreload' }]);
      await engine.fulfilItem(itemId);
      adapter.fulfil.mockResolvedValue({ status: 'FAILED', errorCode: 'duplicate_request', errorMessage: 'request_id already used', retryable: false, raw: {} } as never);
      await age(itemId, 10);
      await reconcile(engine);
      await reconcile(engine);

      expect((await item(itemId)).status).toBe('PROCESSING');
      expect(await openRows(itemId)).toHaveLength(1);
      expect(await prisma.providerCall.count({ where: { orderItemId: itemId, success: false } })).toBe(0);
      expect(await prisma.staffNotification.count({ where: { type: 'supplier.stuck', dedupeKey: `supplier.stuck:${itemId}` } })).toBe(1);
    });

    it('a closed row written by the new engine is never read as open by the legacy rule', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId } = await paidOrder();
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'FAILED' } });
      await prisma.providerCall.create({
        data: { providerId: a, orderItemId: itemId, endpoint: 'fulfil', httpMethod: 'POST', requestBody: { idempotencyKey: randomUUID() }, success: true, tracked: true, attemptNo: 1 },
      });
      await expect(orders.deliverManually(orderId, itemId, { values: ['OK-1'] }, adminId)).resolves.toBeDefined();

      // سطر كتبه الكود السابق بالشكل نفسه: مفتوح بالقاعدة القديمة
      const other = await paidOrder();
      await prisma.orderItem.update({ where: { id: other.itemId }, data: { status: 'FAILED' } });
      await prisma.providerCall.create({ data: { providerId: a, orderItemId: other.itemId, endpoint: 'fulfil', httpMethod: 'POST', requestBody: { idempotencyKey: randomUUID() }, success: true, attemptNo: 1 } });
      await expect(orders.deliverManually(other.orderId, other.itemId, { values: ['X'] }, adminId)).rejects.toMatchObject({ status: 409 });
    });

    it('staff can close an open order left on a FAILED item; the item stays FAILED and can then be delivered', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId } = await paidOrder();
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'FAILED' } });
      await prisma.providerCall.create({
        data: { providerId: a, orderItemId: itemId, endpoint: 'fulfil', httpMethod: 'POST', requestBody: { idempotencyKey: randomUUID() }, success: true, openOrder: true, tracked: true, attemptNo: 1 },
      });
      await age(itemId, 20);
      await staff.notify({ type: 'supplier.unresolved', priority: 'URGENT', title: 't', body: 'b', dedupeKey: `supplier.unresolved:${itemId}` });

      await orders.closeSupplierOrder(orderId, itemId, adminId, 'أكّد المورّد');
      expect(await openRows(itemId)).toHaveLength(0);
      expect((await item(itemId)).status).toBe('FAILED');
      expect((await prisma.staffNotification.findUniqueOrThrow({ where: { dedupeKey: `supplier.unresolved:${itemId}` } })).resolvedAt).not.toBeNull();
      await expect(orders.deliverManually(orderId, itemId, { values: ['OK-2'] }, adminId)).resolves.toBeDefined();
    });

    it('an open order whose supplier link was removed does not fail the item (that would open the door to a second purchase)', async () => {
      const a = await supplier('gamesdrop', 0);
      const { itemId } = await paidOrder();
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'FAILED' } });
      await prisma.providerCall.create({
        data: { providerId: a, orderItemId: itemId, endpoint: 'fulfil', httpMethod: 'POST', requestBody: { idempotencyKey: randomUUID() }, success: true, openOrder: true, tracked: true, attemptNo: 1 },
      });
      await prisma.productProvider.deleteMany({ where: { providerId: a } });
      const other = await supplier('reloadly', 0);
      const second = { fulfil: jest.fn(() => Promise.resolve(delivered('rl-x'))) };
      await engineFor([{ id: other, adapter: second, code: 'reloadly' }]).fulfilItem(itemId);

      expect((await item(itemId)).status).toBe('PROCESSING');
      expect(await openRows(itemId)).toHaveLength(1);
      expect(second.fulfil).not.toHaveBeenCalled();
    });

    it('a supplier accepting an order staff closed while it was being sent re-opens it and raises an urgent alert', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId } = await paidOrder();
      const g = gate();
      const adapter = {
        fulfil: jest.fn(async () => { await g.opened; return { status: 'PENDING' as const, providerRef: 'gd-acc', raw: { order_id: 'gd-acc' } }; }),
        checkStatus: jest.fn(),
      };
      const run = engineFor([{ id: a, adapter, code: 'gamesdrop' }]).fulfilItem(itemId);
      for (let i = 0; i < 50 && !(await openRows(itemId)).length; i++) await new Promise((r) => setTimeout(r, 20));
      await prisma.$executeRaw`UPDATE "order_items" SET "updatedAt" = NOW() - INTERVAL '20 minutes' WHERE "id" = ${itemId}::uuid`;
      await age(itemId, 20);
      await orders.closeSupplierOrder(orderId, itemId, adminId);
      g.open();
      await run;

      const [row] = await openRows(itemId);
      expect(row).toMatchObject({ providerId: a, responseBody: { order_id: 'gd-acc' } });
      expect((await item(itemId)).status).toBe('FAILED');
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(1);
      // ما زال مفتوحًا: لا تسليم يدوي عادي
      await expect(orders.deliverManually(orderId, itemId, { values: ['X'] }, adminId)).rejects.toMatchObject({ status: 409 });
    });

    it('«سلّم يدويًا وأغلق طلب المورّد»: closes the open order with an audited note, then delivers', async () => {
      const a = await supplier('bulkepin', 0);
      const { orderId, itemId } = await paidOrder();
      const adapter = {
        fulfil: jest.fn(() => Promise.resolve({
          status: 'PENDING' as const, providerRef: 'be-7', raw: { order_id: 'be-7', needsStaff: 'أرسل المورّد 0 من 1 رموز' },
        })),
        checkStatus: jest.fn(),
      };
      await engineFor([{ id: a, adapter, code: 'bulkepin' }]).fulfilItem(itemId);
      await expect(orders.deliverManually(orderId, itemId, { values: ['X'] }, adminId)).rejects.toMatchObject({ status: 409 });

      const view = await orders.findOneAdmin(orderId);
      expect((view.items[0] as { supplierOrder?: unknown }).supplierOrder).toMatchObject({ open: true, ref: 'be-7', needsStaff: 'أرسل المورّد 0 من 1 رموز' });

      // قبل 10 دقائق من النية: مرفوض كالإغلاق (ربما ما زال المورّد يجيب)
      await expect(orders.deliverManually(orderId, itemId, { values: ['FROM-PANEL'] }, adminId, { note: 'مبكر' }))
        .rejects.toMatchObject({ status: 409, response: expect.objectContaining({ error: 'ITEM_TOO_RECENT' }) });
      await age(itemId, 20);
      await orders.deliverManually(orderId, itemId, { values: ['FROM-PANEL'] }, adminId, { note: 'أخذت الرمز من لوحة المورّد' });
      expect(await item(itemId)).toMatchObject({ status: 'DELIVERED', claimedAt: null });
      expect(await openRows(itemId)).toHaveLength(0);
      expect(await prisma.providerCall.count({ where: { orderItemId: itemId, endpoint: 'status', errorCode: 'supplier_order_closed_staff_delivered' } })).toBe(1);
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'orders.close_supplier_order_and_deliver', entityId: itemId } });
      expect(JSON.stringify(audit)).toContain('أخذت الرمز من لوحة المورّد');
      expect(JSON.stringify(audit)).not.toContain('FROM-PANEL');
    });

    it('old FoxReload log rows lose their plain pins only after an encrypted copy of any code the customer did not get', async () => {
      const a = await supplier('foxreload', 0);
      const { itemId } = await paidOrder();
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'DELIVERED', deliveredAt: new Date() } });
      await prisma.orderResult.create({ data: { orderItemId: itemId, resultType: 'code', valueEnc: crypto.encrypt('OLD-PIN'), providerRef: 'fx-old' } });
      const row = await prisma.providerCall.create({
        data: {
          providerId: a, orderItemId: itemId, endpoint: 'fulfil', httpMethod: 'POST', requestBody: { idempotencyKey: randomUUID() }, success: true, attemptNo: 1,
          responseBody: { txn_id: 'fx-old', status_code: 1, pin: 'OLD-PIN', serial: 'OLD-SER' },
        },
      });
      const service = new LegacyCodeRedactionService(prisma, crypto);
      await service.runOnce();

      const after = await prisma.providerCall.findUniqueOrThrow({ where: { id: row.id } });
      expect(JSON.stringify(after.responseBody)).not.toMatch(/OLD-PIN|OLD-SER/);
      expect(after.responseBody).toMatchObject({ txn_id: 'fx-old', redactedCodes: 2 });
      const held = await prisma.supplierHeldResult.findMany({ where: { orderItemId: itemId } });
      expect(held.map((h) => [h.resultType, crypto.decrypt(h.valueEnc), h.reason])).toEqual([['serial', 'OLD-SER', 'legacy_log']]);
      // مرة واحدة: العلامة محفوظة
      expect(await service.runOnce()).toBeNull();
    });

    it('a log row without an order item keeps its codes encrypted in place; nothing readable is left', async () => {
      const a = await supplier('foxreload', 0);
      const row = await prisma.providerCall.create({
        data: {
          providerId: a, orderItemId: null, endpoint: 'fulfil', httpMethod: 'POST', requestBody: {}, success: true, attemptNo: 1,
          responseBody: { txn_id: 'fx-orphan', pin: 'ORPHAN-PIN', serial: 'ORPHAN-SER' },
        },
      });
      await new LegacyCodeRedactionService(prisma, crypto).runOnce();

      const after = (await prisma.providerCall.findUniqueOrThrow({ where: { id: row.id } })).responseBody as Record<string, any>;
      expect(JSON.stringify(after)).not.toMatch(/ORPHAN-PIN|ORPHAN-SER/);
      expect(after).toMatchObject({ txn_id: 'fx-orphan', redactedCodes: 2 });
      expect(JSON.parse(crypto.decrypt(after.codesEnc))).toEqual({ pin: 'ORPHAN-PIN', serial: 'ORPHAN-SER' });
    });

    it('a row not fully kept stays plain with no marker, and the next run redacts it once the codes are kept', async () => {
      const a = await supplier('foxreload', 0);
      const { itemId } = await paidOrder();
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'FAILED' } });
      const row = await prisma.providerCall.create({
        data: {
          providerId: a, orderItemId: itemId, endpoint: 'fulfil', httpMethod: 'POST', requestBody: {}, success: true, attemptNo: 1,
          responseBody: { txn_id: 'fx-r', pin: 'RETRY-PIN', serial: 'RETRY-SER' },
        },
      });
      // تشغيل سابق ناقص: موضع الرقم التسلسلي مشغول برمز آخر، وموضع الرمز محفوظ بالرمز نفسه
      const stale = await prisma.supplierHeldResult.create({
        data: { orderItemId: itemId, providerId: a, providerRef: `legacy:${row.id}`, reason: 'legacy_log', resultType: 'serial', valueEnc: crypto.encrypt('OTHER'), position: 1 },
      });
      await prisma.supplierHeldResult.create({
        data: { orderItemId: itemId, providerId: a, providerRef: `legacy:${row.id}`, reason: 'legacy_log', resultType: 'code', valueEnc: crypto.encrypt('RETRY-PIN'), position: 0 },
      });
      const service = new LegacyCodeRedactionService(prisma, crypto);

      expect(await service.runOnce()).toMatchObject({ skipped: 1 });
      expect((await prisma.providerCall.findUniqueOrThrow({ where: { id: row.id } })).responseBody).toMatchObject({ pin: 'RETRY-PIN', serial: 'RETRY-SER' });
      expect(await prisma.systemSetting.findUnique({ where: { key: REDACT_KEY } })).toBeNull();
      expect(await prisma.supplierHeldResult.count({ where: { orderItemId: itemId } })).toBe(2);

      // بعد إزالة التعارض: التشغيل التالي يحفظ الناقص فقط ثم ينقّح السطر
      await prisma.supplierHeldResult.delete({ where: { id: stale.id } });
      expect(await service.runOnce()).toMatchObject({ rows: 1, skipped: 0 });
      const after = await prisma.providerCall.findUniqueOrThrow({ where: { id: row.id } });
      expect(JSON.stringify(after.responseBody)).not.toMatch(/RETRY-PIN|RETRY-SER/);
      const held = await prisma.supplierHeldResult.findMany({ where: { orderItemId: itemId }, orderBy: { position: 'asc' } });
      expect(held.map((h) => crypto.decrypt(h.valueEnc))).toEqual(['RETRY-PIN', 'RETRY-SER']);
      expect(await prisma.systemSetting.findUnique({ where: { key: REDACT_KEY } })).not.toBeNull();
    });
  });

  // ─────────── مراجعة الدفع الثانية ───────────
  describe('payment review round 2', () => {
    let watching: OrdersService;
    beforeAll(() => {
      watching = new OrdersService(prisma, crypto, new OutboxService(prisma), new AuditService(prisma), new ReferenceService(prisma), staff);
    });
    /** يجعل الطلبات المغلقة تحت المراقبة مستحقة للسؤال الآن (مرة كل ساعة). */
    const dueWatch = (itemId: string) => prisma.$executeRaw`
      UPDATE "provider_calls" SET "checkedAt" = NOW() - INTERVAL '2 hours' WHERE "orderItemId" = ${itemId}::uuid AND "watchUntil" IS NOT NULL`;

    it('N1: deliver-and-close keeps the supplier order under watch: a later supplier delivery is held encrypted, with urgent alerts', async () => {
      const a = await supplier('bulkepin', 0);
      const { orderId, itemId } = await paidOrder();
      const adapter = {
        fulfil: jest.fn(() => Promise.resolve({ status: 'PENDING' as const, providerRef: 'be-9', raw: { order_id: 'be-9' } })),
        checkStatus: jest.fn(() => Promise.resolve(delivered('be-9', 'SUPPLIER-CODE'))),
      };
      const engine = engineFor([{ id: a, adapter, code: 'bulkepin' }]);
      await engine.fulfilItem(itemId);
      await age(itemId, 20);
      await watching.deliverManually(orderId, itemId, { values: ['OWN-STOCK'] }, adminId, { note: 'سلّمته من مخزوني' });
      // تنبيه عاجل للمالك عند كل استعمال
      expect(await urgent('supplier.closed_by_manual_delivery')).toHaveLength(1);
      const [row] = await prisma.providerCall.findMany({ where: { orderItemId: itemId, endpoint: 'fulfil' } });
      expect(row.watchUntil!.getTime()).toBeGreaterThan(Date.now() + 71 * 3_600_000);

      await dueWatch(itemId);
      await reconcile(engine);

      expect((await prisma.orderResult.findMany({ where: { orderItemId: itemId } })).map((r) => r.providerRef)).toEqual(['manual']);
      const held = await prisma.supplierHeldResult.findMany({ where: { orderItemId: itemId } });
      expect(held.map((h) => [h.reason, crypto.decrypt(h.valueEnc)])).toEqual([['after_manual', 'SUPPLIER-CODE']]);
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(1);
      // انتهت المراقبة بعد الظهور
      expect((await prisma.providerCall.findUniqueOrThrow({ where: { id: row.id } })).watchUntil).toBeNull();
    });

    it('N1: deliver-and-close while the purchase is still being sent is refused; the supplier result then reaches the customer once', async () => {
      const a = await supplier('bulkepin', 0);
      const { orderId, itemId } = await paidOrder();
      const g = gate();
      const adapter = { fulfil: jest.fn(async () => { await g.opened; return delivered('be-10', 'SUP-CODE-10'); }), checkStatus: jest.fn() };
      const run = engineFor([{ id: a, adapter, code: 'bulkepin' }]).fulfilItem(itemId);
      for (let i = 0; i < 50 && (await openRows(itemId)).length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      await expect(watching.deliverManually(orderId, itemId, { values: ['OWN'] }, adminId, { note: 'عاجل' }))
        .rejects.toMatchObject({ status: 409, response: expect.objectContaining({ error: 'ITEM_TOO_RECENT' }) });
      g.open();
      await run;

      expect((await item(itemId)).status).toBe('DELIVERED');
      expect((await prisma.orderResult.findMany({ where: { orderItemId: itemId } })).map((r) => r.providerRef)).toEqual(['be-10']);
      expect(await prisma.supplierHeldResult.count({ where: { orderItemId: itemId } })).toBe(0);
    });

    it('N1: a supplier order closed by staff («المورّد أكّد عدم التنفيذ») that later appears delivered is held with an urgent alert', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId } = await paidOrder();
      const adapter = {
        fulfil: jest.fn(() => Promise.resolve({ status: 'PENDING' as const, providerRef: 'gd-c', raw: { order_id: 'gd-c' } })),
        checkStatus: jest.fn(() => Promise.resolve(delivered('gd-c', 'LATE-GD'))),
      };
      const engine = engineFor([{ id: a, adapter, code: 'gamesdrop' }]);
      await engine.fulfilItem(itemId);
      await prisma.$executeRaw`UPDATE "order_items" SET "updatedAt" = NOW() - INTERVAL '20 minutes' WHERE "id" = ${itemId}::uuid`;
      await orders.closeSupplierOrder(orderId, itemId, adminId, 'قال المورّد إنه لم ينفّذه');
      expect((await item(itemId)).status).toBe('FAILED');

      await dueWatch(itemId);
      await reconcile(engine);

      const held = await prisma.supplierHeldResult.findMany({ where: { orderItemId: itemId } });
      expect(held.map((h) => [h.reason, crypto.decrypt(h.valueEnc)])).toEqual([['after_staff_close', 'LATE-GD']]);
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(1);
    });

    it('N2: two log rows of the same supplier transaction with different codes both keep every code before redaction', async () => {
      const a = await supplier('foxreload', 0);
      const { itemId } = await paidOrder();
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'FAILED' } });
      const mk = (body: object, ms: number) => prisma.providerCall.create({
        data: {
          providerId: a, orderItemId: itemId, endpoint: 'fulfil', httpMethod: 'POST', requestBody: {}, success: true, attemptNo: 1,
          responseBody: body, createdAt: new Date(Date.now() - ms),
        },
      });
      await mk({ txn_id: 'T1', status_code: 2, serial: 'S-ONLY' }, 60_000);
      await mk({ txn_id: 'T1', status_code: 1, pin: 'P-REAL', serial: 'S-ONLY' }, 1_000);
      await new LegacyCodeRedactionService(prisma, crypto, staff).runOnce();

      const held = await prisma.supplierHeldResult.findMany({ where: { orderItemId: itemId } });
      expect(held.map((h) => crypto.decrypt(h.valueEnc)).sort()).toEqual(['P-REAL', 'S-ONLY', 'S-ONLY']);
      expect(new Set(held.map((h) => h.providerRef)).size).toBe(2);
      const rows = await prisma.providerCall.findMany({ where: { orderItemId: itemId } });
      expect(rows.map((r) => JSON.stringify(r.responseBody)).join()).not.toMatch(/P-REAL|S-ONLY/);
      // تنبيه واحد بالعدد، بلا رموز
      const [notice] = await prisma.staffNotification.findMany({ where: { type: 'supplier.legacy_codes_held' } });
      expect(notice.data).toMatchObject({ held: 3, skipped: 0 });
      expect(JSON.stringify(notice)).not.toMatch(/P-REAL|S-ONLY/);
    });

    it('N4: an intent the engine closed (order refunded mid-purchase) is never read as open by the legacy rule', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId } = await paidOrder();
      const adapter = {
        fulfil: jest.fn(async () => {
          await prisma.order.update({ where: { id: orderId }, data: { status: 'REFUNDED' } });
          return delivered('gd-x');
        }),
      };
      await engineFor([{ id: a, adapter, code: 'gamesdrop' }]).fulfilItem(itemId);

      const [row] = await prisma.providerCall.findMany({ where: { orderItemId: itemId, endpoint: 'fulfil' } });
      expect(row).toMatchObject({ tracked: true, openOrder: false });
      expect(await findOpenSupplierOrder(prisma, itemId)).toBeNull();
    });

    it('N3: a FAILED item with a re-opened intent cannot be retried; the reconciler re-sends the same key only and a refusal is not final', async () => {
      const a = await supplier('foxreload', 0);
      const { orderId, itemId } = await paidOrder();
      const g = gate();
      const adapter = {
        fulfil: jest.fn(async () => { await g.opened; return { status: 'PENDING' as const, providerRef: 'fx-77', raw: { txn_id: 'fx-77' } }; }),
        checkStatus: jest.fn(() => Promise.resolve({ status: 'PENDING' as const, providerRef: 'fx-77', raw: { txn_id: 'fx-77' } })),
      };
      const engine = engineFor([{ id: a, adapter, code: 'foxreload' }]);
      const run = engine.fulfilItem(itemId);
      for (let i = 0; i < 50 && (await openRows(itemId)).length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      await prisma.$executeRaw`UPDATE "order_items" SET "updatedAt" = NOW() - INTERVAL '20 minutes' WHERE "id" = ${itemId}::uuid`;
      await orders.closeSupplierOrder(orderId, itemId, adminId, 'supplier said no');
      g.open();
      await run;
      expect((await item(itemId)).status).toBe('FAILED');
      expect(await openRows(itemId)).toHaveLength(1);

      const k1 = (adapter.fulfil.mock.calls[0] as unknown as [{ idempotencyKey: string }])[0].idempotencyKey;
      adapter.fulfil.mockImplementation(() => Promise.resolve({
        status: 'FAILED', errorCode: '7', errorMessage: 'duplicate request_id', retryable: false, raw: { txn_id: null },
      } as never));
      await expect(engine.retry(itemId)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ error: 'SUPPLIER_ORDER_OPEN' }) });
      await expect(engine.retry(itemId)).rejects.toMatchObject({ status: 409 });
      expect(adapter.fulfil).toHaveBeenCalledTimes(1);
      expect(await openRows(itemId)).toHaveLength(1);
      // الطلب المفتوح قَبِله المورّد بمرجع: يُسأل عنه بالمرجع فقط، ولا مفتاح جديد أبدًا
      await age(itemId, 10);
      await reconcile(engine);
      const keys = adapter.fulfil.mock.calls.map((c) => (c as unknown as [{ idempotencyKey: string }])[0].idempotencyKey);
      expect(new Set(keys)).toEqual(new Set([k1]));
      expect(adapter.checkStatus).toHaveBeenCalled();
      expect(await openRows(itemId)).toHaveLength(1);
    });

    it('N5: a pinned supplier the owner disabled buys nothing anywhere; staff clear the pin, then another supplier may buy', async () => {
      const a = await supplier('gamesdrop', 0);
      const b = await supplier('reloadly', 1);
      const { orderId, itemId } = await paidOrder();
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'FAILED' } });
      // طلب حرّره «غير موجود» قبل قليل، تحت المراقبة
      await prisma.providerCall.create({
        data: {
          providerId: a, orderItemId: itemId, endpoint: 'fulfil', httpMethod: 'POST', requestBody: { idempotencyKey: randomUUID() }, success: true,
          attemptNo: 1, tracked: true, errorCode: 'order_not_found', watchUntil: new Date(Date.now() + 70 * 3_600_000), checkedAt: new Date(),
        },
      });
      await prisma.provider.update({ where: { id: a }, data: { isActive: false } });
      const gd = { fulfil: jest.fn() };
      const rl = { fulfil: jest.fn(() => Promise.resolve(delivered('rl-ok'))) };
      const engine = engineFor([{ id: a, adapter: gd, code: 'gamesdrop' }, { id: b, adapter: rl, code: 'reloadly' }]);

      await expect(engine.retry(itemId, b)).rejects.toMatchObject({ status: 409 });
      await engine.retry(itemId);
      expect(await item(itemId)).toMatchObject({ status: 'FAILED', lastError: expect.stringMatching(/^pinned_supplier_unavailable/) });
      expect(gd.fulfil).not.toHaveBeenCalled();
      expect(rl.fulfil).not.toHaveBeenCalled();

      await orders.closeSupplierOrder(orderId, itemId, adminId, 'أكّد المورّد أنه لم ينفّذه');
      expect(await prisma.auditLog.count({ where: { action: 'orders.clear_supplier_pin', entityId: itemId } })).toBe(1);
      await engine.retry(itemId, b);
      expect((await item(itemId)).status).toBe('DELIVERED');
      expect(rl.fulfil).toHaveBeenCalledTimes(1);
    });

    it('N5: an open order left on a REFUNDED item can be closed by staff (close only) and is no longer polled', async () => {
      const a = await supplier('gamesdrop', 0);
      const { orderId, itemId } = await paidOrder();
      await prisma.order.update({ where: { id: orderId }, data: { status: 'REFUNDED' } });
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'REFUNDED' } });
      await prisma.providerCall.create({
        data: {
          providerId: a, orderItemId: itemId, endpoint: 'fulfil', httpMethod: 'POST', requestBody: { idempotencyKey: randomUUID() }, success: true,
          attemptNo: 1, openOrder: true, tracked: true, createdAt: new Date(Date.now() - 30 * 60_000), responseBody: { order_id: 'gd-r9' },
        },
      });
      await orders.closeSupplierOrder(orderId, itemId, adminId, 'أكّد المورّد');

      expect(await openRows(itemId)).toHaveLength(0);
      expect((await item(itemId)).status).toBe('REFUNDED');
      const engine = engineFor([{ id: a, adapter: { fulfil: jest.fn(), checkStatus: jest.fn() }, code: 'gamesdrop' }]);
      expect((await engine.dueForReconcile()).open).not.toContain(itemId);
    });

    it('N5: a "no re-send" notice the owner resolved is not reopened on every reconcile cycle', async () => {
      const a = await supplier('foxreload', 0);
      const { orderId, itemId } = await paidOrder();
      const adapter = {
        fulfil: jest.fn((req: { idempotencyKey: string }) => Promise.resolve({
          status: 'PENDING' as const, providerRef: `unconfirmed:${req.idempotencyKey}`, raw: { order_id: `unconfirmed:${req.idempotencyKey}` },
        })),
        checkStatus: jest.fn(),
      };
      const engine = engineFor([{ id: a, adapter, code: 'foxreload' }]);
      await engine.fulfilItem(itemId);
      await prisma.order.update({ where: { id: orderId }, data: { status: 'REFUNDED' } });
      await age(itemId, 10);
      await reconcile(engine);
      const [notice] = await urgent('supplier.no_resend');
      await staff.resolve(notice.dedupeKey!);
      await reconcile(engine);
      await reconcile(engine);

      const after = await urgent('supplier.no_resend');
      expect(after).toHaveLength(1);
      expect(after[0].resolvedAt).not.toBeNull();
      expect(adapter.fulfil).toHaveBeenCalledTimes(1);
    });
  });

  // ─────────── 6) FazerCards وFoxReload: لا أكواد صريحة في سجل الاستدعاءات ───────────
  describe('adapters keep codes out of provider_calls', () => {
    it.each([
      ['fazercards', () => new FazerCardsAdapter(), 'gc:gc_steam_1:card_1usd', () => {
        // المحوّل يكلّم عنوان FazerCards الموثّق دائمًا
        const FZ = 'https://api.fzr.cards';
        nock(FZ).get('/api/v2/giftcards/cards').query({ category_id: 'gc_steam_1' })
          .reply(200, { ok: true, offers: [{ card_id: 'card_1usd', name: '$1', price_usd: '0.2', stock: 5, min_order_quantity: 1, max_order_quantity: 10 }] });
        nock(FZ).post('/api/v2/giftcards/order').reply(200, { ok: true, order: { id: 'ord-1', kind: 'gift_card', status: 'completed', cards: ['FAZER-PLAIN-1'] } });
      }, 'FAZER-PLAIN-1'],
      ['foxreload', () => new FoxReloadAdapter(), undefined, () => {
        nock('https://foxreload.test').post('/transactions').reply(200, { txn_id: 'fx-1', status_code: 1, pin: 'FOX-PIN-1', serial: 'FOX-SER-1' });
      }, 'FOX-PIN-1'],
    ])('%s', async (name, make, sku, reply, secret) => {
      const BASE = `https://${name}.test`;
      const a = await supplier(name, 0, '0.3', sku);
      const { itemId } = await paidOrder();
      reply();
      await engineFor([{ id: a, adapter: make(), code: name, creds: { baseUrl: BASE, apiKey: 'k', apiSecret: 's', timeoutMs: 500 } }]).fulfilItem(itemId);

      expect((await item(itemId)).status).toBe('DELIVERED');
      const calls = await prisma.providerCall.findMany({ where: { orderItemId: itemId } });
      expect(calls.length).toBeGreaterThan(0);
      expect(JSON.stringify(calls)).not.toContain(secret);
      expect(JSON.stringify(calls)).not.toContain('FOX-SER-1');
      const results = await prisma.orderResult.findMany({ where: { orderItemId: itemId } });
      expect(results.map((r) => crypto.decrypt(r.valueEnc))).toContain(secret);
    });
  });
});
