import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import nock from 'nock';

import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { OutboxService } from '../../src/common/outbox/outbox.service';
import { AuditService } from '../../src/common/audit/audit.service';
import { ReferenceService } from '../../src/common/reference/reference.service';
import { OrdersService } from '../../src/modules/orders/orders.service';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { ProviderSetupService } from '../../src/modules/providers/provider-setup.service';
import { SupplierMatchService } from '../../src/modules/providers/supplier-match.service';
import { headerLine, rowLine, type ExportRow } from '../../src/modules/providers/price-export';
import { StaffNotificationsService } from '../../src/modules/staff-notifications/staff-notifications.service';
import { FulfilmentProcessor } from '../../src/modules/queues/processors/fulfilment.processor';
import { BulkEpinAdapter } from '../../src/modules/providers/adapters/bulkepin.adapter';
import { FazerCardsAdapter } from '../../src/modules/providers/adapters/fazercards.adapter';
import { FulfilOutcome } from '../../src/modules/providers/adapters/provider-adapter.interface';
import { SensitiveInputsService } from '../../src/modules/providers/sensitive-inputs.service';

/**
 * حماية الدفع المزدوج لكل مورّد بمحوّله الحقيقي (الأمر 002-B): Bulk Epin وFazerCards عبر nock على Postgres
 * حقيقي، ثم تغيير مورّد المنتج أثناء انتظار طلب مفتوح («ربط العروض الأرخص» #83 ومراقبة الأسعار #84).
 * لا اتصال بأي مورّد حقيقي.
 */
describe('Supplier double payment guard per adapter (Postgres, real adapters over nock)', () => {
  let prisma: PrismaService;
  let crypto: CryptoService;
  let orders: OrdersService;
  let staff: StaffNotificationsService;
  let userId: string;
  let adminId: string;
  let productId: string;
  let productSku: string;
  let seq = 0;

  const metrics = () => ({
    providerCalls: { inc: jest.fn() }, providerDuration: { startTimer: jest.fn(() => jest.fn()) },
    providerFailovers: { inc: jest.fn() }, fulfilmentAttempts: { inc: jest.fn() },
  });
  const tracing = {
    withSpan: (_n: string, _a: unknown, fn: (s: any) => Promise<unknown>) => fn({ setAttribute: jest.fn() }),
    traceId: () => undefined,
  };
  const delivered = (ref: string, value = `CODE-${randomUUID()}`): FulfilOutcome => ({
    status: 'DELIVERED', providerRef: ref, results: [{ resultType: 'code', value }], raw: { order_id: ref },
  });

  type Sup = { id: string; adapter: Record<string, any>; code: string; creds?: Record<string, unknown> };
  function engineFor(suppliers: Sup[], m = metrics(), sensitive?: SensitiveInputsService) {
    // كل روابط المنتج مرشّحة (حتى المعطّلة): أقسى من السجل الحقيقي، فلا يُخفي اختبارٌ شراءً من مورّد ثانٍ
    const registry = {
      candidatesFor: jest.fn(async () =>
        (await prisma.productProvider.findMany({ where: { productId }, include: { provider: true }, orderBy: { priority: 'asc' } }))),
      credentialsFor: jest.fn((id: string) => {
        const s = suppliers.find((x) => x.id === id)!;
        return Promise.resolve({ adapter: s.adapter, creds: s.creds ?? { baseUrl: 'https://provider.test', apiKey: 'k', timeoutMs: 300, config: {} }, code: s.code });
      }),
    };
    return new ProviderEngine(prisma, registry as any, crypto, m as any, tracing as any, undefined, undefined, staff, sensitive);
  }

  /** لقطة رصيد حديثة تغطي الشراء: حارس الرصيد (#88) يمنع الشراء عند Bulk Epin وFazerCards برصيد مجهول. */
  const fundedSnapshot = () => ({ balance: 1000, balanceCurrency: 'USD', balanceAt: new Date() });

  /** مورّد برمزه الحقيقي (supplier-match يعرف المورّد برمزه) ورابطه بالمنتج. */
  async function supplier(code: string, priority: number, cost = '0.5', sku = `${100 + seq++}`) {
    const p = await prisma.provider.create({ data: { code, name: code, baseUrl: 'https://provider.test', apiKeyEnc: 'x', ...fundedSnapshot() } });
    await prisma.productProvider.create({ data: { productId, providerId: p.id, providerSku: sku, providerCost: cost, priority } });
    return p.id;
  }
  /** مورّد بلا رابط بعد (يربطه «ربط العروض الأرخص» أثناء الاختبار). */
  const bareSupplier = async (code: string) =>
    (await prisma.provider.create({ data: { code, name: code, baseUrl: 'https://provider.test', apiKeyEnc: 'x', ...fundedSnapshot() } })).id;

  async function paidOrder() {
    const order = await prisma.order.create({
      data: {
        orderNumber: `PTN-DPA-${Date.now()}-${seq++}`, userId, status: 'PAID', paidAt: new Date(),
        subtotal: 40, total: 40, currency: 'MRU', baseCurrency: 'USD', fxRate: 39.8, totalBase: 1.01,
        items: {
          create: { productId, productNameAr: 'بطاقة', productNameEn: 'Card', quantity: 1, unitPrice: 40, unitCost: 0.5, lineTotal: 40, status: 'PENDING' },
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
    return { orderId: order.id, itemId: order.items[0].id };
  }

  const item = (id: string) => prisma.orderItem.findUniqueOrThrow({ where: { id } });
  const openRows = (itemId: string) => prisma.providerCall.findMany({ where: { orderItemId: itemId, openOrder: true } });
  const keyOf = (row: { idempotencyKey: string | null; requestBody: unknown }) =>
    row.idempotencyKey ?? (row.requestBody as { idempotencyKey: string }).idempotencyKey;
  const urgent = (type: string) => prisma.staffNotification.findMany({ where: { type, priority: 'URGENT' } });
  const reconcile = (engine: ProviderEngine) =>
    new FulfilmentProcessor(prisma, engine, orders, tracing as any).process({ name: 'poll-pending', id: 'j', attemptsMade: 0, data: {} } as any);
  const age = (itemId: string, minutes: number) => prisma.$executeRaw`
    UPDATE "provider_calls" SET "createdAt" = NOW() - make_interval(mins => ${minutes}::int) WHERE "orderItemId" = ${itemId}::uuid AND "openOrder"`;
  const dueWatch = (itemId: string) => prisma.$executeRaw`
    UPDATE "provider_calls" SET "checkedAt" = NOW() - INTERVAL '2 hours' WHERE "orderItemId" = ${itemId}::uuid AND "watchUntil" IS NOT NULL`;
  /** «توقف العامل» بعد كتابة نية الشراء وقبل الإرسال. */
  const crashAfterIntent = () => {
    const m = metrics();
    m.providerDuration.startTimer.mockImplementationOnce(() => { throw new Error('worker killed'); });
    return m;
  };

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    crypto = new CryptoService({ getOrThrow: () => 'a'.repeat(64) } as any);
    staff = new StaffNotificationsService(prisma);
    orders = new OrdersService(prisma, crypto, new OutboxService(prisma), new AuditService(prisma), new ReferenceService(prisma), staff);
  });

  afterAll(() => prisma.$disconnect());
  afterEach(() => nock.cleanAll());

  beforeEach(async () => {
    for (const [c, isBase] of [['USD', true], ['MRU', false]] as const) {
      await prisma.currency.upsert({ where: { code: c }, update: {}, create: { code: c, nameAr: c, nameEn: c, symbol: c, isBase } });
    }
    const category = await prisma.category.create({ data: { slug: `dpa-${Date.now()}-${seq++}`, nameAr: 'فئة', nameEn: 'Cat' } });
    productSku = `DPA-${Date.now()}-${seq++}`;
    productId = (await prisma.product.create({
      data: {
        sku: productSku, type: 'GIFT_CARD', delivery: 'AUTO_PROVIDER',
        nameAr: 'شدات ببجي 60', nameEn: 'PUBG 60 UC', costPrice: 0.5, sellPrice: 1.01, currency: 'USD', categoryId: category.id,
      },
    })).id;
    userId = (await prisma.user.create({ data: { email: `b-${randomUUID()}@test.local`, fullName: 'B', passwordHash: 'x' } })).id;
    adminId = (await prisma.user.create({ data: { email: `a-${randomUUID()}@test.local`, fullName: 'A', passwordHash: 'x' } })).id;
  });

  // ─────────── Bulk Epin ───────────
  describe('Bulk Epin', () => {
    const HOST = 'https://bulkepin.test';
    const API = '/api/public/v1';
    const creds = { baseUrl: `${HOST}${API}`, apiKey: 'k', timeoutMs: 300, config: {} };
    const SKU = 'giftcards:steam-us:card5';
    const quote = () => nock(HOST).post(`${API}/quote`).reply(200, { ok: true, quote: { unit_price_usd: 0.4, total_usd: 0.4, quantity: 1, can_pay: true } });
    const beOrder = (id: string, status: string, codes: unknown[] = [], title?: string) =>
      ({ id, kind: 'giftcards', product_key: 'steam-us', quantity: 1, status, total_usd: 0.4, codes, ...(title && { title }) });

    async function setup(extra: Sup[] = []) {
      const be = await supplier('bulkepin', 0, '0.5', SKU);
      const other = await supplier('gamesdrop', 1);
      const second = { fulfil: jest.fn(() => Promise.resolve(delivered('gd-2'))) };
      const sups: Sup[] = [{ id: be, adapter: new BulkEpinAdapter(), code: 'bulkepin', creds }, { id: other, adapter: second, code: 'gamesdrop' }, ...extra];
      return { be, other, second, sups };
    }

    it('an unknown Bulk Epin balance (#88): no POST /orders at all; the funded next supplier buys once', async () => {
      const { be, second, sups } = await setup();
      await prisma.provider.update({ where: { id: be }, data: { balance: 0, balanceCurrency: null, balanceAt: null } });
      const { itemId } = await paidOrder();
      const posted = nock(HOST).post(`${API}/orders`).reply(200, { ok: true, order: beOrder('be-x', 'completed', ['NEVER']) });

      await engineFor(sups).fulfilItem(itemId);

      expect(posted.isDone()).toBe(false);
      expect(second.fulfil).toHaveBeenCalledTimes(1);
      expect((await item(itemId)).status).toBe('DELIVERED');
      // لا نية شراء عند Bulk Epin
      expect(await prisma.providerCall.count({ where: { orderItemId: itemId, providerId: be } })).toBe(0);
    });

    it('five concurrent fulfils (two workers, queue re-delivery) send exactly one POST /orders', async () => {
      const { sups } = await setup();
      const { itemId } = await paidOrder();
      nock(HOST).post(`${API}/quote`).times(5).reply(200, { ok: true, quote: { unit_price_usd: 0.4, total_usd: 0.4, quantity: 1, can_pay: true } });
      let posted = 0;
      nock(HOST).post(`${API}/orders`).times(5).delay(150).reply(200, () => {
        posted++;
        return { ok: true, order: beOrder(`be-${posted}`, 'completed', ['BE-CODE-1']) };
      });
      const engines = [engineFor(sups), engineFor(sups)];

      await Promise.allSettled([0, 1, 2, 3, 4].map((i) => engines[i % 2].fulfilItem(itemId)));

      expect(posted).toBe(1);
      expect((await item(itemId)).status).toBe('DELIVERED');
      expect(await prisma.orderResult.count({ where: { orderItemId: itemId } })).toBe(1);
      expect(await prisma.providerCall.count({ where: { orderItemId: itemId, endpoint: 'fulfil' } })).toBe(1);
    });

    it('timeout after sending → unconfirmed; the reconciler finds the order by our key in their history, never re-sends, never tries another supplier', async () => {
      const { second, sups } = await setup();
      const { itemId } = await paidOrder();
      quote();
      let sent: { idempotency_key?: string; title?: string } = {};
      nock(HOST).post(`${API}/orders`, (b: typeof sent) => { sent = b; return true; }).delay(1000).reply(200, { ok: true, order: beOrder('be-77', 'processing') });
      const engine = engineFor(sups);

      await engine.fulfilItem(itemId);
      const [intent] = await openRows(itemId);
      const key = keyOf(intent);
      expect(sent).toMatchObject({ idempotency_key: key, title: `Patron ${key}` });
      expect((intent.responseBody as { order_id: string }).order_id).toBe(`unconfirmed:${key}`);

      // البحث بالمفتاح: سجل الطلبات ثم الطلب نفسه، بلا POST
      nock(HOST).get(`${API}/orders`).query({ limit: '100', offset: '0' })
        .reply(200, { ok: true, orders: [beOrder('be-12', 'completed', [], 'Patron someone-else'), beOrder('be-77', 'completed', [], `Patron ${key}`)] });
      nock(HOST).get(`${API}/orders/be-77`).reply(200, { ok: true, order: beOrder('be-77', 'completed', ['BE-LATE-CODE']) });
      await age(itemId, 1);
      await reconcile(engine);

      expect(await item(itemId)).toMatchObject({ status: 'DELIVERED' });
      const results = await prisma.orderResult.findMany({ where: { orderItemId: itemId } });
      expect(results.map((r) => [r.providerRef, crypto.decrypt(r.valueEnc)])).toEqual([['be-77', 'BE-LATE-CODE']]);
      expect(second.fulfil).not.toHaveBeenCalled();
      expect(nock.pendingMocks()).toEqual([]);
      expect(await openRows(itemId)).toHaveLength(0);
    });

    it('a direct top-up with the customer login (#86): intent, timeout, lookup by key; the password never reaches provider_calls and is purged on delivery', async () => {
      const PASSWORD = `Pw-${randomUUID().slice(0, 8)}`;
      const TOPUP = 'topups:pubg-login:uc60';
      const be = await supplier('bulkepin', 0, '0.5', TOPUP);
      const other = await supplier('gamesdrop', 1);
      const second = { fulfil: jest.fn(() => Promise.resolve(delivered('gd-2'))) };
      const sups: Sup[] = [{ id: be, adapter: new BulkEpinAdapter(), code: 'bulkepin', creds }, { id: other, adapter: second, code: 'gamesdrop' }];
      const { itemId } = await paidOrder();
      await prisma.orderInput.createMany({
        data: [
          { orderItemId: itemId, fieldKey: 'email', fieldLabel: 'البريد', value: crypto.encrypt('player@example.com'), isSensitive: true },
          { orderItemId: itemId, fieldKey: 'password', fieldLabel: 'كلمة السر', value: crypto.encrypt(PASSWORD), isSensitive: true },
        ],
      });
      const topup = (id: string, status: string, extra: Record<string, unknown> = {}) =>
        ({ id, kind: 'topups', product_key: 'pubg-login', quantity: 1, status, total_usd: 0.4, ...extra });
      nock(HOST).get(`${API}/offers`).query({ kind: 'topups', id: 'pubg-login' }).reply(200, {
        ok: true, offers: [{ offer_id: 'uc60', price_usd: 0.4, ui: { fields: [{ key: 'email', required: true }, { key: 'password', required: true }] } }],
      });
      quote();
      let sent: { idempotency_key?: string; title?: string; params?: { fields?: Record<string, string> } } = {};
      nock(HOST).post(`${API}/orders`, (b: typeof sent) => { sent = b; return true; }).delay(1000).reply(200, { ok: true, order: topup('be-88', 'processing') });
      const engine = engineFor(sups, metrics(), new SensitiveInputsService(prisma));

      await engine.fulfilItem(itemId);
      const [intent] = await openRows(itemId);
      const key = keyOf(intent);
      // الشحن المباشر يحمل المفتاح نفسه في الطلب وعنوانه، وبيانات الدخول إلى المورّد وحده
      expect(sent).toMatchObject({ idempotency_key: key, title: `Patron ${key}`, params: { fields: { email: 'player@example.com', password: PASSWORD } } });
      expect((intent.responseBody as { order_id: string }).order_id).toBe(`unconfirmed:${key}`);

      // البحث بالمفتاح: المورّد يردّد كلمة السر في رسالته وهو ما زال يُنفِّذ، ثم يكتمل
      const history = () => nock(HOST).get(`${API}/orders`).query({ limit: '100', offset: '0' })
        .reply(200, { ok: true, orders: [topup('be-88', 'processing', { title: `Patron ${key}` })] });
      history();
      nock(HOST).get(`${API}/orders/be-88`).reply(200, { ok: true, order: topup('be-88', 'processing', { error: `logging in with ${PASSWORD}` }) });
      await age(itemId, 1);
      await reconcile(engine);
      expect((await item(itemId)).status).toBe('PROCESSING');
      nock(HOST).get(`${API}/orders/be-88`).reply(200, { ok: true, order: topup('be-88', 'completed', { error: `done for ${PASSWORD}` }) });
      await reconcile(engine);

      expect((await item(itemId)).status).toBe('DELIVERED');
      expect(second.fulfil).not.toHaveBeenCalled();
      expect(nock.pendingMocks()).toEqual([]);
      const calls = await prisma.providerCall.findMany({ where: { orderItemId: itemId } });
      expect(calls.filter((c) => c.endpoint === 'fulfil')).toHaveLength(1);
      expect(JSON.stringify(calls)).not.toContain(PASSWORD);
      expect(JSON.stringify(calls)).toContain('***');
      const inputs = await prisma.orderInput.findMany({ where: { orderItemId: itemId } });
      expect(inputs.map((i) => i.value)).toEqual(['[purged]', '[purged]']);
    });

    it('a worker crash after the intent: looked up by key only; "not in history" never releases it, never re-sends, never moves to another supplier', async () => {
      const { second, sups } = await setup();
      const { orderId, itemId } = await paidOrder();
      await expect(engineFor(sups, crashAfterIntent()).fulfilItem(itemId)).rejects.toThrow('worker killed');
      const engine = engineFor(sups);
      // أي POST هنا شراء ثانٍ محتمل
      const posts = nock(HOST).post(/.*/).reply(500, {});

      await age(itemId, 10);
      nock(HOST).get(`${API}/orders`).query(true).times(3).reply(200, { ok: true, orders: [] });
      await reconcile(engine);
      await age(itemId, 2 * 24 * 60);
      await reconcile(engine);
      await expect(engine.retry(itemId)).rejects.toMatchObject({ status: 409 });
      await expect(orders.deliverManually(orderId, itemId, { values: ['X'] }, adminId)).rejects.toMatchObject({ status: 409 });

      expect(posts.isDone()).toBe(false);
      expect(second.fulfil).not.toHaveBeenCalled();
      expect((await item(itemId)).status).toBe('PROCESSING');
      expect(await openRows(itemId)).toHaveLength(1);
      expect(await prisma.staffNotification.count({ where: { dedupeKey: `supplier.stuck:${itemId}` } })).toBe(1);
    });

    it('a documented refusal on POST /orders (422, nothing charged, retryable since #83) closes the intent and the next supplier buys once', async () => {
      const { be, other, second, sups } = await setup();
      const { itemId } = await paidOrder();
      quote();
      nock(HOST).post(`${API}/orders`).reply(422, { ok: false, code: 'invalid_request', error: 'x' });

      await engineFor(sups).fulfilItem(itemId);

      expect(await item(itemId)).toMatchObject({ status: 'DELIVERED', fulfilledByProviderId: other });
      expect(second.fulfil).toHaveBeenCalledTimes(1);
      const calls = await prisma.providerCall.findMany({ where: { orderItemId: itemId, endpoint: 'fulfil' }, orderBy: { createdAt: 'asc' } });
      expect(calls.map((c) => [c.providerId, c.success, c.openOrder])).toEqual([[be, false, false], [other, true, false]]);
    });

    it('deliver-and-close of an order Bulk Epin completed without codes: the watch sees the same order still pending (no false duplicate alert); a later delivery is held with one alert', async () => {
      const { sups } = await setup();
      const { orderId, itemId } = await paidOrder();
      quote();
      nock(HOST).post(`${API}/orders`).reply(200, { ok: true, order: beOrder('be-31', 'completed', []) });
      const engine = engineFor(sups);
      await engine.fulfilItem(itemId);
      expect((await item(itemId)).status).toBe('PROCESSING');
      await age(itemId, 20);
      await orders.deliverManually(orderId, itemId, { values: ['OWN-CODE'] }, adminId, { note: 'أكمل المورّد الطلب بلا أكواد' });
      expect(await urgent('supplier.closed_by_manual_delivery')).toHaveLength(1);

      // الطلب نفسه ما زال «مكتملًا بلا أكواد» عند المورّد، ثم تعذّر السؤال: ليس طلبًا ثانيًا
      nock(HOST).get(`${API}/orders/be-31`).reply(200, { ok: true, order: beOrder('be-31', 'completed', []) });
      await dueWatch(itemId);
      await reconcile(engine);
      nock(HOST).get(`${API}/orders/be-31`).reply(503, {});
      await dueWatch(itemId);
      await reconcile(engine);
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(0);

      // ثم سلّم المورّد أكواده: تُحجز مشفّرة ولا تصل للزبون، وتنبيه عاجل واحد
      nock(HOST).get(`${API}/orders/be-31`).reply(200, { ok: true, order: beOrder('be-31', 'completed', ['BE-LATE']) });
      await dueWatch(itemId);
      await reconcile(engine);
      const held = await prisma.supplierHeldResult.findMany({ where: { orderItemId: itemId } });
      expect(held.map((h) => [h.reason, crypto.decrypt(h.valueEnc)])).toEqual([['after_manual', 'BE-LATE']]);
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(1);
      expect((await prisma.orderResult.findMany({ where: { orderItemId: itemId } })).map((r) => r.providerRef)).toEqual(['manual']);
    });
  });

  // ─────────── المراقبة بعد الإغلاق: «المورّد أكّد عدم التنفيذ» مقابل «سلّم وأغلق» ───────────
  describe('watch after a staff close (Bulk Epin)', () => {
    const HOST = 'https://bulkepin.test';
    const API = '/api/public/v1';
    const creds = { baseUrl: `${HOST}${API}`, apiKey: 'k', timeoutMs: 300, config: {} };
    const SKU = 'giftcards:steam-us:card5';
    const quote = () => nock(HOST).post(`${API}/quote`).reply(200, { ok: true, quote: { unit_price_usd: 0.4, total_usd: 0.4, quantity: 1, can_pay: true } });
    const beOrder = (id: string, status: string, codes: unknown[] = [], title?: string) =>
      ({ id, kind: 'giftcards', product_key: 'steam-us', quantity: 1, status, total_usd: 0.4, codes, ...(title && { title }) });

    it('«supplier confirmed not executed», a purchase elsewhere, then the first order still processing under its ref → one urgent duplicate alert', async () => {
      const be = await supplier('bulkepin', 0, '0.5', SKU);
      const other = await supplier('gamesdrop', 1);
      const second = { fulfil: jest.fn(() => Promise.resolve(delivered('gd-new'))) };
      const engine = engineFor([{ id: be, adapter: new BulkEpinAdapter(), code: 'bulkepin', creds }, { id: other, adapter: second, code: 'gamesdrop' }]);
      const { orderId, itemId } = await paidOrder();
      quote();
      nock(HOST).post(`${API}/orders`).reply(200, { ok: true, order: beOrder('be-41', 'processing') });
      await engine.fulfilItem(itemId);
      await prisma.$executeRaw`UPDATE "order_items" SET "updatedAt" = NOW() - INTERVAL '20 minutes' WHERE "id" = ${itemId}::uuid`;
      await age(itemId, 20);
      await orders.closeSupplierOrder(orderId, itemId, adminId, 'قال المورّد إنه لم ينفّذه');
      // Bulk Epin أولًا بمفتاح جديد يرفض، فيشتري GamesDrop (شراء مشروع بعد تأكيد المورّد)
      quote();
      nock(HOST).post(`${API}/orders`).reply(402, { ok: false, code: 'insufficient_balance' });
      await engine.retry(itemId);
      expect(second.fulfil).toHaveBeenCalledTimes(1);
      expect((await item(itemId)).status).toBe('DELIVERED');

      nock(HOST).get(`${API}/orders/be-41`).reply(200, { ok: true, order: beOrder('be-41', 'processing') });
      await dueWatch(itemId);
      await reconcile(engine);
      const alerts = await urgent('supplier.duplicate_purchase');
      expect(alerts.map((a) => a.dedupeKey)).toEqual([`supplier.duplicate_purchase:${itemId}:be-41:pending`]);
      // مرة واحدة: لا يُعاد في الساعة التالية
      nock(HOST).get(`${API}/orders/be-41`).reply(200, { ok: true, order: beOrder('be-41', 'processing') });
      await dueWatch(itemId);
      await reconcile(engine);
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(1);
    });

    it('deliver-and-close of an unconfirmed order: the first order found by key is that order (ref kept, no alert); its late codes are held with one alert', async () => {
      const be = await supplier('bulkepin', 0, '0.5', SKU);
      const engine = engineFor([{ id: be, adapter: new BulkEpinAdapter(), code: 'bulkepin', creds }]);
      const { orderId, itemId } = await paidOrder();
      quote();
      nock(HOST).post(`${API}/orders`).delay(1000).reply(200, { ok: true, order: beOrder('be-55', 'processing') });
      await engine.fulfilItem(itemId);
      const [intent] = await openRows(itemId);
      const key = keyOf(intent);
      await age(itemId, 20);
      await orders.deliverManually(orderId, itemId, { values: ['OWN'] }, adminId, { note: 'نفّذه المورّد وسلّمته يدويًا' });
      const [row] = await prisma.providerCall.findMany({ where: { orderItemId: itemId, endpoint: 'fulfil' } });
      expect(row.errorCode).toBe('closed_staff_delivered');

      nock(HOST).get(`${API}/orders`).query(true).reply(200, { ok: true, orders: [beOrder('be-55', 'processing', [], `Patron ${key}`)] });
      nock(HOST).get(`${API}/orders/be-55`).reply(200, { ok: true, order: beOrder('be-55', 'processing') });
      await dueWatch(itemId);
      await reconcile(engine);
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(0);
      expect((await prisma.providerCall.findUniqueOrThrow({ where: { id: row.id } })).responseBody).toMatchObject({ order_id: 'be-55' });

      // بعدها يُسأل بالمرجع المحفوظ: ما زال يُنفَّذ، ثم يسلّم
      nock(HOST).get(`${API}/orders/be-55`).reply(200, { ok: true, order: beOrder('be-55', 'processing') });
      await dueWatch(itemId);
      await reconcile(engine);
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(0);
      nock(HOST).get(`${API}/orders/be-55`).reply(200, { ok: true, order: beOrder('be-55', 'completed', ['BE-LATE-55']) });
      await dueWatch(itemId);
      await reconcile(engine);
      const held = await prisma.supplierHeldResult.findMany({ where: { orderItemId: itemId } });
      expect(held.map((h) => crypto.decrypt(h.valueEnc))).toEqual(['BE-LATE-55']);
      expect(await urgent('supplier.duplicate_purchase')).toHaveLength(1);
    });

    it('deliver-and-close counts in today\'s supplier spend exactly as before the marker', async () => {
      const be = await supplier('bulkepin', 0, '0.5', SKU);
      const engine = engineFor([{ id: be, adapter: new BulkEpinAdapter(), code: 'bulkepin', creds }]);
      const { orderId, itemId } = await paidOrder();
      quote();
      nock(HOST).post(`${API}/orders`).reply(200, { ok: true, order: beOrder('be-60', 'completed', []) });
      await engine.fulfilItem(itemId);
      const before = await engine.spentToday(be);
      expect(before).toBeCloseTo(0.4);
      await age(itemId, 20);
      // عند التشغيل بعد منتصف الليل UTC قد يُنقل سجل الشراء إلى أمس بفعل age().
      // صحّح ساعة بيانات الاختبار بعد الإغلاق، لا حساب صرف الإنتاج: المحاولة نفسها
      // يجب أن تبقى محسوبة في يوم شرائها حتى مع علامة الإغلاق اليدوي.
      await orders.deliverManually(orderId, itemId, { values: ['OWN'] }, adminId, { note: 'أكواد ناقصة' });
      await prisma.providerCall.updateMany({
        where: { orderItemId: itemId, providerId: be, endpoint: 'fulfil' },
        data: { createdAt: new Date() },
      });
      expect(await engine.spentToday(be)).toBeCloseTo(before);
    });
  });

  // ─────────── FazerCards ───────────
  describe('FazerCards', () => {
    const FZ = 'https://api.fzr.cards';
    const SKU = 'gc:gc_steam_1:card_1usd';
    const offers = () => nock(FZ).get('/api/v2/giftcards/cards').query({ category_id: 'gc_steam_1' }).reply(200, {
      ok: true,
      offers: [
        { card_id: 'card_1usd', name: '$1', price_usd: '0.2', stock: 5, min_order_quantity: 1, max_order_quantity: 10 },
        { card_id: 'card_2usd', name: '$2', price_usd: '0.3', stock: 5, min_order_quantity: 1, max_order_quantity: 10 },
      ],
    });
    const completed = (id: string, cards: string[]) => ({ ok: true, order: { id, kind: 'gift_card', status: 'completed', cards } });
    type Sent = { key: string; body: { card_id?: string; category_id?: string } };
    /** يسجّل كل طلب شراء: رأس Idempotency-Key والجسم. */
    function orderPosts(sent: Sent[], reply: (n: number) => [number, unknown], opts: { delay?: number; times?: number } = {}) {
      const scope = nock(FZ).post('/api/v2/giftcards/order').times(opts.times ?? 1);
      return (opts.delay ? scope.delay(opts.delay) : scope).reply(function (_uri, body) {
        sent.push({ key: String(this.req.headers['idempotency-key']), body: body as Sent['body'] });
        return reply(sent.length);
      });
    }

    async function setup() {
      const fz = await supplier('fazercards', 0, '0.5', SKU);
      const other = await supplier('gamesdrop', 1);
      const second = { fulfil: jest.fn(() => Promise.resolve(delivered('gd-3'))) };
      const sups: Sup[] = [
        { id: fz, adapter: new FazerCardsAdapter(), code: 'fazercards', creds: { baseUrl: 'https://ignored.test', apiKey: 'fc_k', timeoutMs: 300 } },
        { id: other, adapter: second, code: 'gamesdrop' },
      ];
      return { fz, second, sups };
    }

    /** إرسال أول انقطع بعد وصوله (مهلة): البند «غير مؤكد» عند FazerCards. */
    async function timedOut(sent: Sent[]) {
      const s = await setup();
      const order = await paidOrder();
      offers();
      orderPosts(sent, () => [200, completed('ord-1', ['NEVER-SEEN'])], { delay: 1000 });
      const engine = engineFor(s.sups);
      await engine.fulfilItem(order.itemId);
      return { ...s, ...order, engine };
    }

    it('five concurrent fulfils (two workers) send exactly one order', async () => {
      const { sups } = await setup();
      const { itemId } = await paidOrder();
      nock(FZ).get('/api/v2/giftcards/cards').query(true).times(5).reply(200, {
        ok: true, offers: [{ card_id: 'card_1usd', name: '$1', price_usd: '0.2', stock: 5, min_order_quantity: 1, max_order_quantity: 10 }],
      });
      const sent: Sent[] = [];
      orderPosts(sent, (n) => [200, completed(`ord-${n}`, [`FZ-${n}`])], { delay: 150, times: 5 });
      const engines = [engineFor(sups), engineFor(sups)];

      await Promise.allSettled([0, 1, 2, 3, 4].map((i) => engines[i % 2].fulfilItem(itemId)));

      expect(sent).toHaveLength(1);
      expect((await item(itemId)).status).toBe('DELIVERED');
      expect(await prisma.orderResult.count({ where: { orderItemId: itemId } })).toBe(1);
    });

    it('timeout after sending → the reconciler re-sends once with the same key and offer; the original order is delivered, no other supplier', async () => {
      const sent: Sent[] = [];
      const { itemId, engine, second } = await timedOut(sent);
      const [intent] = await openRows(itemId);
      expect((intent.responseBody as { order_id: string }).order_id).toMatch(new RegExp(`^unconfirmed:${keyOf(intent)}~t\\d+$`));

      offers();
      orderPosts(sent, () => [200, completed('ord-1', ['FZ-ORIGINAL'])]);
      await age(itemId, 1);
      await reconcile(engine);

      expect(sent).toHaveLength(2);
      // المفتاح المرسل إلى المورّد بلا لاحقة الوقت، والعرض نفسه
      expect(sent.map((s) => s.key)).toEqual([keyOf(intent), keyOf(intent)]);
      expect(sent.map((s) => s.body.card_id)).toEqual(['card_1usd', 'card_1usd']);
      expect((await item(itemId)).status).toBe('DELIVERED');
      const results = await prisma.orderResult.findMany({ where: { orderItemId: itemId } });
      expect(results.map((r) => crypto.decrypt(r.valueEnc))).toEqual(['FZ-ORIGINAL']);
      expect(second.fulfil).not.toHaveBeenCalled();
    });

    it.each([
      ['inside the first-send time mark (~t)', () => String(Date.now()).slice(3, 7)],
      ['inside the hex key', (key: string) => key.slice(10, 16)],
      ['inside the supplier order number', () => '31415'],
      ['inside the delivered code', () => '53589'],
    ])('a customer PIN %s: the re-send carries the same key with ~t intact (no second key), the ref and the code stay intact', async (_where, secretOf) => {
      const { fz, second, sups } = await setup();
      const { itemId } = await paidOrder();
      const key = crypto.sha256(`${itemId}:${fz}`).slice(0, 40);
      const secret = (secretOf as (k: string) => string)(key);
      await prisma.orderInput.create({ data: { orderItemId: itemId, fieldKey: 'pin', fieldLabel: 'الرمز', value: crypto.encrypt(secret), isSensitive: true } });
      const sent: Sent[] = [];
      offers();
      orderPosts(sent, () => [200, completed('ord-1', ['NEVER-SEEN'])], { delay: 1000 });
      const engine = engineFor(sups);
      await engine.fulfilItem(itemId);
      const [intent] = await openRows(itemId);
      expect(keyOf(intent)).toBe(key);
      const ref = (intent.responseBody as { order_id: string }).order_id;
      expect(ref).toMatch(new RegExp(`^unconfirmed:${key}~t\\d{13}$`));

      offers();
      orderPosts(sent, () => [200, completed('ord-731415926', ['FZ-26535897'])]);
      await age(itemId, 1);
      await reconcile(engine);

      // مفتاح واحد في الإرسالين، أي إعادة إرسال للطلب نفسه لا طلب ثانٍ بمفتاح آخر
      expect(sent.map((x) => x.key)).toEqual([key, key]);
      expect((await item(itemId)).status).toBe('DELIVERED');
      const results = await prisma.orderResult.findMany({ where: { orderItemId: itemId } });
      expect(results.map((r) => [r.providerRef, crypto.decrypt(r.valueEnc)])).toEqual([['ord-731415926:gc:q1', 'FZ-26535897']]);
      expect(second.fulfil).not.toHaveBeenCalled();
    });

    it('a refused re-send (4xx) is not final: the order stays open with its key, no refusal row, staff told once, no other supplier', async () => {
      const sent: Sent[] = [];
      const { itemId, engine, second } = await timedOut(sent);
      offers();
      offers();
      orderPosts(sent, () => [400, { ok: false, code: 'idempotency_key_reused', error: 'key already used' }], { times: 2 });
      await age(itemId, 1);
      await reconcile(engine);
      await reconcile(engine);

      expect(sent).toHaveLength(3);
      expect(new Set(sent.map((s) => s.key)).size).toBe(1);
      expect((await item(itemId)).status).toBe('PROCESSING');
      expect(await openRows(itemId)).toHaveLength(1);
      expect(await prisma.providerCall.count({ where: { orderItemId: itemId, success: false } })).toBe(0);
      expect(second.fulfil).not.toHaveBeenCalled();
      await expect(engine.retry(itemId)).rejects.toMatchObject({ status: 409 });

      // بعد مهلة إعادة الإرسال الآمنة (من وقت الإرسال الأول المحفوظ في المرجع): لا إرسال بعدها، وينبَّه الموظف مرة واحدة
      const [row] = await openRows(itemId);
      const old = `unconfirmed:${keyOf(row)}~t${Date.now() - 61 * 60_000}`;
      await prisma.providerCall.update({ where: { id: row.id }, data: { responseBody: { order_id: old } } });
      const any = nock(FZ).persist().post(/.*/).reply(200, completed('ord-9', ['X']));
      await reconcile(engine);
      await reconcile(engine);
      expect(any.isDone()).toBe(false);
      expect(await openRows(itemId)).toHaveLength(1);
      expect(await prisma.staffNotification.count({ where: { dedupeKey: `supplier.stuck:${itemId}` } })).toBe(1);
    });

    it('a worker crash after the intent: the re-send carries our key (no time mark) inside the window; the supplier result reaches the customer once', async () => {
      const { sups, second } = await setup();
      const { itemId } = await paidOrder();
      await expect(engineFor(sups, crashAfterIntent()).fulfilItem(itemId)).rejects.toThrow('worker killed');
      const [intent] = await openRows(itemId);
      const sent: Sent[] = [];
      offers();
      orderPosts(sent, () => [200, completed('ord-5', ['FZ-AFTER-CRASH'])]);
      await age(itemId, 10);
      await reconcile(engineFor(sups));

      expect(sent).toEqual([{ key: keyOf(intent), body: expect.objectContaining({ card_id: 'card_1usd' }) }]);
      expect((await item(itemId)).status).toBe('DELIVERED');
      expect(second.fulfil).not.toHaveBeenCalled();
    });

    it('a worker crash noticed after the safe re-send window: nothing is sent at all; it waits for staff', async () => {
      const { sups, second } = await setup();
      const { itemId } = await paidOrder();
      await expect(engineFor(sups, crashAfterIntent()).fulfilItem(itemId)).rejects.toThrow('worker killed');
      const any = nock(FZ).persist().post(/.*/).reply(200, completed('ord-9', ['X']));
      await age(itemId, 61);
      await reconcile(engineFor(sups));

      expect(any.isDone()).toBe(false);
      expect((await item(itemId)).status).toBe('PROCESSING');
      expect(await openRows(itemId)).toHaveLength(1);
      expect(await prisma.staffNotification.count({ where: { dedupeKey: `supplier.stuck:${itemId}` } })).toBe(1);
      expect(second.fulfil).not.toHaveBeenCalled();
    });

    it('the product is relinked to another FazerCards offer while unconfirmed: nothing is re-sent (neither offer); staff are told once', async () => {
      const sent: Sent[] = [];
      const { itemId, engine, fz, second } = await timedOut(sent);
      // المالك (أو «ربط العروض الأرخص») يغيّر عرض المنتج عند المورّد نفسه أثناء الانتظار
      const setupSvc = new ProviderSetupService(prisma, {} as any, crypto, {} as any, staff);
      await setupSvc.link(fz, { productId, providerSku: 'gc:gc_steam_1:card_2usd', providerCost: 0.5 }, adminId);

      const any = nock(FZ).persist().post(/.*/).reply(200, completed('ord-1', ['X']));
      await age(itemId, 1);
      await reconcile(engine);
      await reconcile(engine);

      expect(sent).toHaveLength(1);
      expect(any.isDone()).toBe(false);
      expect((await item(itemId)).status).toBe('PROCESSING');
      expect(await openRows(itemId)).toHaveLength(1);
      expect((await urgent('supplier.no_resend')).map((n) => (n.data as { why: string }).why)).toEqual(['sku_changed']);
      expect(second.fulfil).not.toHaveBeenCalled();
    });

    it('the FazerCards link is removed while unconfirmed: nothing is re-sent, the item stays with the supplier, staff are told once', async () => {
      const sent: Sent[] = [];
      const { itemId, engine, fz, second } = await timedOut(sent);
      await prisma.productProvider.deleteMany({ where: { productId, providerId: fz } });
      const any = nock(FZ).persist().post(/.*/).reply(200, completed('ord-1', ['X']));
      await age(itemId, 1);
      await reconcile(engine);
      await reconcile(engine);

      expect(any.isDone()).toBe(false);
      expect((await item(itemId)).status).toBe('PROCESSING');
      expect(await openRows(itemId)).toHaveLength(1);
      expect((await urgent('supplier.no_resend')).map((n) => (n.data as { why: string }).why)).toEqual(['link_removed']);
      expect(second.fulfil).not.toHaveBeenCalled();
    });

    it('a re-send carries the max unit cost first sent, not a link cost the price watch raised meanwhile', async () => {
      const sent: Sent[] = [];
      const { itemId, engine, fz } = await timedOut(sent);
      await prisma.productProvider.updateMany({ where: { productId, providerId: fz }, data: { providerCost: 0.9 } });
      // سعر العرض الآن 0.6: فوق الحد الأول (0.5) وتحت الحد الجديد. إعادة الإرسال تفحص السعر فلا تُرسل
      nock(FZ).get('/api/v2/giftcards/cards').query({ category_id: 'gc_steam_1' })
        .reply(200, { ok: true, offers: [{ card_id: 'card_1usd', name: '$1', price_usd: '0.6', stock: 5, min_order_quantity: 1, max_order_quantity: 10 }] });
      const any = nock(FZ).persist().post(/.*/).reply(200, completed('ord-1', ['X']));
      await age(itemId, 1);
      await reconcile(engine);

      expect(sent).toHaveLength(1);
      expect(any.isDone()).toBe(false);
      expect((await item(itemId)).status).toBe('PROCESSING');
      expect(await openRows(itemId)).toHaveLength(1);
    });
  });

  // ─────────── تغيير مورّد المنتج أثناء طلب مفتوح (#83، #84) ───────────
  describe('mid-flight supplier changes: «ربط العروض الأرخص» (#83) and the price watch (#84)', () => {
    const exportRow = (o: Partial<ExportRow>): ExportRow => ({
      supplier: 'GamesDrop', offerId: '371', name: 'PUBG Mobile 60 UC', category: 'شحن ألعاب وتطبيقات', value: '', country: '', region: 'عالمي',
      priceUsd: 0.45, feeUsd: null, feePercent: null, availability: 'متوفر', delivery: 'شحن مباشر', source: 'حي من API',
      pricedAt: new Date().toISOString(), linked: '', notes: '', ...o,
    });
    /** «ربط العروض الأرخص» الحقيقي، بملف تصدير أسعار فيه عرض Bulk Epin أرخص من تكلفة GamesDrop. */
    function matcher() {
      const file = headerLine() + [
        exportRow({ linked: productSku }),
        exportRow({ supplier: 'Bulk Epin', offerId: 'topups:pubg_mobile_auto:60_uc', name: 'PUBG Mobile (Auto) - 60 UC', priceUsd: 0.4 }),
      ].map(rowLine).join('');
      const exportsSvc = {
        status: () => Promise.resolve({ lastFile: { finishedAt: new Date().toISOString() } }),
        latestFile: () => Promise.resolve({ name: 'x.csv', body: Readable.from([Buffer.from(file, 'utf8')]), size: null }),
      };
      const setupSvc = new ProviderSetupService(prisma, {} as any, crypto, {} as any, staff);
      return new SupplierMatchService(prisma, exportsSvc as any, setupSvc);
    }
    /** ما تكتبه مراقبة الأسعار عند ارتفاع التكلفة أو الإيقاف: حدّ شراء أعلى، ومنتج مخفي بعلامة. */
    const priceWatchWrites = (providerId: string) => prisma.$transaction([
      prisma.productProvider.updateMany({ where: { productId, providerId }, data: { providerCost: 0.9 } }),
      prisma.product.update({ where: { id: productId }, data: { isActive: false, metadata: { lockedStop: { at: new Date().toISOString() } } } }),
    ]);

    async function linkCheaperBulkEpin(be: string) {
      const res = await matcher().apply(be, [{ productId, providerSku: 'topups:pubg_mobile_auto:60_uc' }], adminId);
      expect(res).toMatchObject({ linked: 1, skipped: [] });
      const link = await prisma.productProvider.findFirstOrThrow({ where: { productId, providerId: be } });
      expect(link).toMatchObject({ isActive: true, providerCost: expect.anything() });
      // المالك يقدّمه على GamesDrop
      await prisma.productProvider.update({ where: { id: link.id }, data: { priority: -5 } });
    }

    it('an open GamesDrop order: linking a cheaper Bulk Epin offer, putting it first, disabling GamesDrop and a price-watch rise never buy at Bulk Epin', async () => {
      const gd = await supplier('gamesdrop', 0, '0.5', '371');
      const be = await bareSupplier('bulkepin');
      const { itemId } = await paidOrder();
      const gdAdapter = {
        fulfil: jest.fn(() => Promise.resolve({ status: 'PENDING' as const, providerRef: 'gd-5', raw: { order_id: 'gd-5' } })),
        checkStatus: jest.fn(() => Promise.resolve({ status: 'PENDING' as const, providerRef: 'gd-5', raw: { order_id: 'gd-5' } })),
        lookupByKey: jest.fn(),
      };
      const beAdapter = { fulfil: jest.fn(() => Promise.resolve(delivered('be-x'))), checkStatus: jest.fn(), lookupByKey: jest.fn() };
      const engine = engineFor([{ id: gd, adapter: gdAdapter, code: 'gamesdrop' }, { id: be, adapter: beAdapter, code: 'bulkepin' }]);
      await engine.fulfilItem(itemId);
      expect((await openRows(itemId)).map((r) => r.providerId)).toEqual([gd]);

      await linkCheaperBulkEpin(be);
      await prisma.productProvider.updateMany({ where: { productId, providerId: gd }, data: { isActive: false } });
      await priceWatchWrites(gd);

      await age(itemId, 1);
      await reconcile(engine);
      await reconcile(engine);
      await engine.fulfilItem(itemId);
      await expect(engine.retry(itemId)).rejects.toMatchObject({ status: 409 });
      await expect(engine.retry(itemId, be)).rejects.toMatchObject({ status: 409 });
      // حتى لو صار البند «فاشلًا» بطريق ما والطلب ما زال مفتوحًا
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'FAILED' } });
      await expect(engine.retry(itemId, be)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ error: 'SUPPLIER_ORDER_OPEN' }) });
      await engine.fulfilItem(itemId, be);
      expect((await item(itemId)).status).toBe('PROCESSING');
      expect(beAdapter.fulfil).not.toHaveBeenCalled();
      expect(gdAdapter.fulfil).toHaveBeenCalledTimes(1);

      // ثم يسلّم GamesDrop طلبه الأول: يصل للزبون منه وحده
      gdAdapter.checkStatus.mockResolvedValue(delivered('gd-5', 'GD-ORIGINAL') as never);
      await reconcile(engine);
      expect(await item(itemId)).toMatchObject({ status: 'DELIVERED', fulfilledByProviderId: gd });
      expect(beAdapter.fulfil).not.toHaveBeenCalled();
    });

    it('a GamesDrop order released by "not found" stays pinned: after linking a cheaper Bulk Epin first, the retry buys at GamesDrop only, with the same key', async () => {
      const gd = await supplier('gamesdrop', 0, '0.5', '371');
      const be = await bareSupplier('bulkepin');
      const { itemId } = await paidOrder();
      const gdAdapter = {
        notFoundFinalAfterMs: 15 * 60_000,
        fulfil: jest.fn((req: { idempotencyKey: string }) => Promise.resolve({
          status: 'PENDING' as const, providerRef: `unconfirmed:${req.idempotencyKey}`, raw: { order_id: `unconfirmed:${req.idempotencyKey}` },
        })),
        lookupByKey: jest.fn(() => Promise.resolve({ status: 'FAILED' as const, errorCode: 'order_not_found', errorMessage: 'no order', retryable: true, raw: {} })),
        checkStatus: jest.fn(),
        // المنتج المخفي بعلامة آلية يُفحص رصيد مورّده قبل الشراء (وضع التجربة)
        getBalance: jest.fn(() => Promise.resolve({ balance: 100, currency: 'USD' })),
      };
      const beAdapter = { fulfil: jest.fn(() => Promise.resolve(delivered('be-x'))), checkStatus: jest.fn(), lookupByKey: jest.fn() };
      const engine = engineFor([{ id: gd, adapter: gdAdapter, code: 'gamesdrop' }, { id: be, adapter: beAdapter, code: 'bulkepin' }]);
      await engine.fulfilItem(itemId);
      const firstKey = gdAdapter.fulfil.mock.calls[0][0].idempotencyKey;
      await age(itemId, 20);
      for (let i = 0; i < 3; i++) await reconcile(engine);
      expect(await item(itemId)).toMatchObject({ status: 'FAILED', lastError: expect.stringMatching(/^order_not_found/) });

      await linkCheaperBulkEpin(be);
      await priceWatchWrites(gd);

      await expect(engine.retry(itemId, be)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ error: 'SUPPLIER_ORDER_OPEN' }) });
      gdAdapter.fulfil.mockResolvedValueOnce(delivered('gd-9', 'GD-PINNED') as never);
      await engine.retry(itemId);
      expect(beAdapter.fulfil).not.toHaveBeenCalled();
      expect(gdAdapter.fulfil).toHaveBeenCalledTimes(2);
      expect(gdAdapter.fulfil.mock.calls[1][0].idempotencyKey).toBe(firstKey);
      expect(await item(itemId)).toMatchObject({ status: 'DELIVERED', fulfilledByProviderId: gd });
    });

    it('a pinned GamesDrop link the owner disabled after linking Bulk Epin: nothing is bought anywhere until staff clear the pin', async () => {
      const gd = await supplier('gamesdrop', 0, '0.5', '371');
      const be = await bareSupplier('bulkepin');
      const { itemId } = await paidOrder();
      await prisma.orderItem.update({ where: { id: itemId }, data: { status: 'FAILED' } });
      await prisma.providerCall.create({
        data: {
          providerId: gd, orderItemId: itemId, endpoint: 'fulfil', httpMethod: 'POST', requestBody: { idempotencyKey: randomUUID() }, success: true,
          attemptNo: 1, tracked: true, errorCode: 'order_not_found', watchUntil: new Date(Date.now() + 70 * 3_600_000), checkedAt: new Date(),
        },
      });
      await linkCheaperBulkEpin(be);
      await prisma.productProvider.updateMany({ where: { productId, providerId: gd }, data: { isActive: false } });
      const gdAdapter = { fulfil: jest.fn(), checkStatus: jest.fn(), lookupByKey: jest.fn() };
      const beAdapter = { fulfil: jest.fn(() => Promise.resolve(delivered('be-x'))), checkStatus: jest.fn(), lookupByKey: jest.fn() };
      const engine = engineFor([{ id: gd, adapter: gdAdapter, code: 'gamesdrop' }, { id: be, adapter: beAdapter, code: 'bulkepin' }]);

      await engine.retry(itemId);
      expect(await item(itemId)).toMatchObject({ status: 'FAILED', lastError: expect.stringMatching(/^pinned_supplier_unavailable/) });
      expect(gdAdapter.fulfil).not.toHaveBeenCalled();
      expect(beAdapter.fulfil).not.toHaveBeenCalled();
    });
  });
});
