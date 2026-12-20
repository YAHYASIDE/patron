import { Prisma } from '@prisma/client';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import type { Job } from 'bullmq';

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
import { ProviderRegistry } from '../../src/modules/providers/provider-registry.service';
import { DeferredAwaitingService } from '../../src/modules/providers/deferred-awaiting.service';
import { StaffNotificationsService } from '../../src/modules/staff-notifications/staff-notifications.service';
import { DeferredSettingsService } from '../../src/modules/catalog/deferred-settings.service';
import { DEFERRED_KEY, DEFERRED_REFUND_REASON, resetDeferredGate } from '../../src/modules/catalog/deferred';
import { availabilityDetails } from '../../src/modules/catalog/availability';
import { DeferredDeliveryService } from '../../src/modules/deferred/deferred-delivery.service';
import { FulfilOutcome } from '../../src/modules/providers/adapters/provider-adapter.interface';
import { CommissionsService } from '../../src/modules/agents/commissions.service';
import { TracingService } from '../../src/common/tracing/tracing.service';
import { DeferredModule } from '../../src/modules/deferred/deferred.module';
import { FulfilmentProcessor } from '../../src/modules/queues/processors/fulfilment.processor';
import { JOBS } from '../../src/modules/queues/queue.constants';
import { QueuesModule } from '../../src/modules/queues/queues.module';

/**
 * التسليم المؤجَّل على Postgres حقيقي: الأقفال والفهرس الفريد deferredRefundId والتحديثات الشرطية هي ما يضمن أن
 * البند إمّا يُسلَّم وإمّا يُسترجع ثمنه مرة واحدة، تحت التزامن وإعادة المحاولة بعد توقف في المنتصف.
 */
describe('Deferred delivery (التسليم المؤجَّل) on a real database', () => {
  let prisma: PrismaService;
  let wallet: WalletService;
  let refunds: RefundsService;
  let orders: OrdersService;
  let engine: ProviderEngine;
  let registry: ProviderRegistry;
  let settings: DeferredSettingsService;
  let awaiting: DeferredAwaitingService;
  let staff: StaffNotificationsService;
  let service: DeferredDeliveryService;
  let payments: PaymentsService;
  let adapter: { code: string; quotesLivePrice: boolean; fulfil: jest.Mock };
  let userId: string;
  let adminId: string;
  let productId: string;
  let providerId: string;
  let seq = 0;

  const delivered = (): FulfilOutcome => ({ status: 'DELIVERED', providerRef: `ext-${seq++}`, results: [{ resultType: 'code', value: 'CODE-1' }], raw: {} });

  const build = () => {
    const crypto = new CryptoService({ getOrThrow: () => 'a'.repeat(64) } as any);
    const outbox = new OutboxService(prisma);
    const audit = new AuditService(prisma);
    wallet = new WalletService(prisma);
    staff = new StaffNotificationsService(prisma);
    refunds = new RefundsService(prisma, wallet, {} as any, outbox);
    orders = new OrdersService(prisma, crypto, outbox, audit, new ReferenceService(prisma));
    registry = new ProviderRegistry({} as any, prisma, crypto);
    jest.spyOn(registry, 'credentialsFor').mockImplementation(() => Promise.resolve({ adapter: adapter as any, creds: {} as any, code: 'bulkepin' }));
    settings = new DeferredSettingsService(prisma, audit);
    awaiting = new DeferredAwaitingService(prisma, staff);
    const metrics = {
      providerCalls: { inc: jest.fn() }, providerDuration: { startTimer: () => jest.fn() }, providerFailovers: { inc: jest.fn() },
      fulfilmentAttempts: { inc: jest.fn() },
    };
    const tracing = { withSpan: (_n: string, _a: unknown, fn: (s: any) => unknown) => fn({ setAttribute: jest.fn() }), traceId: () => undefined };
    engine = new ProviderEngine(prisma, registry, crypto, metrics as any, tracing as any, undefined, undefined, staff, undefined, settings, awaiting);
    service = new DeferredDeliveryService(prisma, engine, refunds, orders, awaiting, settings, audit, staff);
    payments = new PaymentsService(
      prisma, {} as any, outbox, { paymentsTotal: { inc: jest.fn() }, orderValue: { inc: jest.fn() } } as any, { record: jest.fn() } as any,
      {} as any, {} as any, wallet,
    );
  };

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    resetDeferredGate();
    adapter = { code: 'bulkepin', quotesLivePrice: false, fulfil: jest.fn().mockImplementation(() => Promise.resolve(delivered())) };
    build();
    await prisma.currency.upsert({
      where: { code: 'USD' }, update: {},
      create: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true },
    });
    const category = await prisma.category.create({ data: { slug: `dd-${seq++}`, nameAr: 'فئة', nameEn: 'Cat' } });
    const product = await prisma.product.create({
      data: {
        sku: `DD-${seq++}`, type: 'GAME_TOPUP', delivery: 'AUTO_PROVIDER',
        nameAr: 'شحن', nameEn: 'Top-up', costPrice: 9, sellPrice: 10, currency: 'USD', categoryId: category.id,
      },
    });
    productId = product.id;
    const provider = await prisma.provider.create({
      data: { code: 'bulkepin', name: 'Bulk Epin', baseUrl: 'https://bulk.test', apiKeyEnc: 'x', balance: 0, balanceCurrency: 'USD', balanceAt: new Date() },
    });
    providerId = provider.id;
    await prisma.productProvider.create({ data: { productId, providerId, providerSku: 'topups:a:b', providerCost: 9 } });
    userId = (await newUser('buyer')).id;
    adminId = (await newUser('admin')).id;
  });

  function newUser(tag: string) {
    return prisma.user.create({ data: { email: `${tag}-${seq++}@test.local`, fullName: tag, passwordHash: 'x' } });
  }

  const setBalance = (balance: number) => prisma.provider.update({ where: { id: providerId }, data: { balance, balanceAt: new Date() } });

  /** طلب مدفوع من المحفظة ببند مؤجَّل (أو أكثر)، كما بعد الدفع وقبل الدورة. */
  async function paidOrder(opts: {
    paidMinutesAgo?: number; items?: Array<{ status?: 'PENDING' | 'DELIVERED'; lineTotal?: number }>; gateway?: 'WALLET' | 'MANUAL' | 'STRIPE';
    agentId?: string;
  } = {}) {
    const lines = opts.items ?? [{}];
    const total = lines.reduce((s, l) => s + (l.lineTotal ?? 10), 0);
    const paidAt = new Date(Date.now() - (opts.paidMinutesAgo ?? 0) * 60_000);
    const order = await prisma.order.create({
      data: {
        orderNumber: `PTN-DD-${seq++}`, userId, status: 'PAID', paidAt, agentId: opts.agentId,
        subtotal: total, total, currency: 'USD', baseCurrency: 'USD', fxRate: 1, totalBase: total,
        items: {
          create: lines.map((l) => ({
            productId, productNameAr: 'شحن', productNameEn: 'Top-up', quantity: 1, unitPrice: l.lineTotal ?? 10, unitCost: 9,
            lineTotal: l.lineTotal ?? 10, status: l.status ?? 'PENDING', deferred: true,
            ...(l.status === 'DELIVERED' && { deliveredAt: new Date() }),
          })),
        },
      },
      include: { items: { orderBy: { lineTotal: 'asc' } } },
    });
    await prisma.payment.create({
      data: {
        orderId: order.id, userId, gateway: opts.gateway ?? 'WALLET', status: 'CAPTURED', amount: total, currency: 'USD', baseCurrency: 'USD',
        fxRate: 1, amountBase: total, capturedAt: paidAt, gatewayRef: `wallet_${seq++}`,
      },
    });
    return order;
  }

  const walletCredits = () => prisma.walletTransaction.count({ where: { userId, type: 'REFUND' } });

  it('قائمة طلبات الزبون تعرض حالة التجهيز دون بيانات المورّد', async () => {
    const order = await paidOrder({ items: [{ lineTotal: 10 }, { lineTotal: 11 }] });
    const waitingAt = new Date('2026-12-19T10:00:00Z');
    await prisma.orderItem.update({ where: { id: order.items[1].id }, data: { deferred: false, awaitingBalanceAt: waitingAt } });
    const list = await orders.findAllForUser(userId, { limit: 20, order: 'desc' });
    const items = list.data.find((o) => o.id === order.id)?.items ?? [];
    expect(items).toHaveLength(2);
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: order.items[0].id, status: 'PENDING', deferred: true, awaitingBalanceAt: null }),
      expect.objectContaining({ id: order.items[1].id, status: 'PENDING', deferred: false, awaitingBalanceAt: waitingAt }),
    ]));
    for (const item of items) {
      expect(item).not.toHaveProperty('unitCost');
      expect(item).not.toHaveProperty('plannedProviderId');
      expect(item).not.toHaveProperty('inputs');
      expect(item).not.toHaveProperty('results');
    }
    const other = await orders.findAllForUser(adminId, { limit: 20, order: 'desc' });
    expect(other.data).toEqual([]);
  });

  // ───────────── التوفّر في المتجر ─────────────
  describe('availability', () => {
    const view = async (id = productId) =>
      (await availabilityDetails(prisma, [{ id, delivery: 'AUTO_PROVIDER', stockQty: null, isActive: true }])).get(id);

    it('funded → instant, unfunded → deferred, no link → unavailable', async () => {
      expect(await view()).toEqual({ available: true, deferred: true, deferredMinutes: 60 });
      await setBalance(50);
      resetDeferredGate();
      expect(await view()).toEqual({ available: true, deferred: false });
      await prisma.productProvider.updateMany({ where: { productId }, data: { isActive: false } });
      expect(await view()).toEqual({ available: false, deferred: false });
    });

    it('an unhealthy supplier is not converted to deferred', async () => {
      await prisma.provider.update({ where: { id: providerId }, data: { isHealthy: false } });
      expect(await view()).toEqual({ available: false, deferred: false });
    });

    it('caps reached or switched off → unavailable until items clear', async () => {
      await prisma.systemSetting.create({ data: { key: DEFERRED_KEY, value: { maxOpenItems: 1 }, group: 'orders' } });
      expect(await view()).toEqual({ available: true, deferred: true, deferredMinutes: 60 });
      await paidOrder();
      resetDeferredGate();
      expect(await view()).toEqual({ available: false, deferred: false });
      await expect(settings.admit({ items: 1, valueUsd: 10 })).resolves.toBe('cap_items');
      await settings.setSettings({ maxOpenItems: 5 }, adminId);
      expect(await view()).toEqual({ available: true, deferred: true, deferredMinutes: 60 });
      // المهلة المعلنة للزبون تتبع إعداد المالك
      await settings.setSettings({ timeoutMinutes: 90 }, adminId);
      expect(await view()).toEqual({ available: true, deferred: true, deferredMinutes: 90 });
      await settings.setSettings({ enabled: false }, adminId);
      expect(await view()).toEqual({ available: false, deferred: false });
      // التعديل مُسجَّل في سجل التدقيق
      expect(await prisma.auditLog.count({ where: { action: 'orders.deferred_settings' } })).toBe(3);
      const value = await settings.setSettings({ maxOpenValueUsd: 150 }, adminId);
      expect(value).toEqual({ enabled: false, timeoutMinutes: 90, maxOpenItems: 5, maxOpenValueUsd: 150 });
    });
  });

  // ───────────── المحرّك ─────────────
  describe('engine', () => {
    it('marks the item awaiting balance without calling any supplier, and notifies the owner once per supplier batch', async () => {
      const order = await paidOrder();
      const [item] = order.items;
      await expect(engine.fulfilItem(item.id)).resolves.toEqual({ status: 'PENDING', error: 'awaiting_balance' });
      expect(adapter.fulfil).not.toHaveBeenCalled();
      expect(await prisma.providerCall.count()).toBe(0);
      const after = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
      expect(after.status).toBe('PENDING');
      expect(after.awaitingBalanceAt).not.toBeNull();
      expect(after.deferredDeadline!.getTime()).toBe(order.paidAt!.getTime() + 60 * 60_000);

      // بند ثانٍ عند المورّد نفسه: الإشعار نفسه يُحدَّث بالمبلغ الجديد ولا يتكرر
      const second = await paidOrder();
      await engine.fulfilItem(second.items[0].id);
      await engine.fulfilItem(item.id); // إعادة الدورة لا تعيد الإشعار
      const notices = await prisma.staffNotification.findMany({ where: { type: 'deferred.awaiting_balance' } });
      expect(notices).toHaveLength(1);
      expect(notices[0].dedupeKey).toBe(`deferred.awaiting_balance:${providerId}`);
      expect(notices[0].priority).toBe('URGENT');
      // حدّ الشراء min(التكلفة 9، ما دفعه الزبون − سنت 9.99) = 9 × 2 − رصيد 0 = 18$؛ وقيمة البيع 20$
      expect(notices[0].title).toMatch(/^طلبات بانتظار الرصيد: 20\$ — اشحن Bulk Epin بـ 18\$ على الأقل خلال (59|60) دقيقة$/);

      await orders.syncStatus(order.id);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PROCESSING');
    });

    it('never parks an item that already has a supplier purchase row (open, unconfirmed, released or settled) — #87 guarantees stay', async () => {
      const order = await paidOrder();
      const [item] = order.items;
      await prisma.providerCall.create({
        data: {
          providerId, orderItemId: item.id, endpoint: 'fulfil', httpMethod: 'POST', requestBody: { idempotencyKey: 'k1' },
          responseBody: { order_id: 'unconfirmed:k1' }, success: true, attemptNo: 1,
        },
      });
      await expect((engine as any).parkIfUnfunded(item.id)).resolves.toBeNull();
      const after = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
      expect(after.awaitingBalanceAt).toBeNull();
      expect(await prisma.staffNotification.count({ where: { type: 'deferred.awaiting_balance' } })).toBe(0);
      // ولا يسترجعه الزبون آليًا ولو أُرجع موعده
      await prisma.orderItem.update({ where: { id: item.id }, data: { awaitingBalanceAt: new Date(), deferredDeadline: new Date(Date.now() - 1_000) } });
      await expect(service.refundItem(item.id, { actorId: null, force: false })).resolves.toBe('skipped');
      expect(await prisma.refund.count()).toBe(0);
    });

    it('a funded product is bought as before (no awaiting mark)', async () => {
      await setBalance(50);
      const order = await paidOrder();
      await expect(engine.fulfilItem(order.items[0].id)).resolves.toMatchObject({ status: 'DELIVERED' });
      const after = await prisma.orderItem.findUniqueOrThrow({ where: { id: order.items[0].id } });
      expect(after.awaitingBalanceAt).toBeNull();
    });
  });

  // ───────────── الدورة الدقيقية ─────────────
  describe('sweep', () => {
    it('تربط الدورة الدورية بالاسترجاع وتستعيد القفل المنتهي دون إرجاع مكرر', async () => {
      // نتحقق من الربط الفعلي للوحدات ونحقن الخدمات التجريبية دون بدء عامل حي.
      expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, QueuesModule)).toContain(DeferredModule);
      expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, QueuesModule)).toContain(FulfilmentProcessor);
      expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, DeferredModule)).toContain(DeferredDeliveryService);
      const order = await paidOrder({ paidMinutesAgo: 61 });
      const [item] = order.items;
      await engine.fulfilItem(item.id);
      const leaseKey = 'orders.deferred_sweep_lease';
      await prisma.systemSetting.upsert({
        where: { key: leaseKey },
        update: { value: { until: Date.now() + 300_000, by: 'stopped-worker' } },
        create: { key: leaseKey, group: 'orders', value: { until: Date.now() + 300_000, by: 'stopped-worker' } },
      });

      const moduleRef = await Test.createTestingModule({
        providers: [
          FulfilmentProcessor,
          { provide: PrismaService, useValue: prisma },
          { provide: ProviderEngine, useValue: engine },
          { provide: OrdersService, useValue: orders },
          { provide: DeferredDeliveryService, useValue: service },
          {
            provide: TracingService,
            useValue: {
              traceId: () => undefined,
              withSpan: (_name: string, _attributes: unknown, fn: () => unknown) => fn(),
            },
          },
        ],
      }).compile();
      try {
        const worker = moduleRef.get(FulfilmentProcessor);
        const job = { id: 'deferred-test', name: JOBS.DEFERRED_SWEEP, data: {}, attemptsMade: 0 } as Job;
        // قفل عامل آخر فعّال: لا استرجاع.
        await expect(worker.process(job)).resolves.toEqual({ skipped: 'locked' });
        expect(await walletCredits()).toBe(0);
        // انتهى العقد: تستعيد الدورة القفل وتعيد ثمن البند مرة واحدة فقط.
        await prisma.systemSetting.update({
          where: { key: leaseKey },
          data: { value: { until: Date.now() - 1_000, by: 'stopped-worker' } },
        });
        await expect(worker.process(job)).resolves.toMatchObject({ refunded: 1, errors: 0 });
        await expect(worker.process(job)).resolves.toMatchObject({ refunded: 0, errors: 0 });
        expect(await walletCredits()).toBe(1);
        expect(await prisma.refund.count({ where: { orderId: order.id, status: 'PROCESSED' } })).toBe(1);
        const balance = await prisma.wallet.findFirstOrThrow({ where: { userId, currencyCode: 'USD' } });
        expect(balance.balance.toString()).toBe('10');
        expect(adapter.fulfil).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    it('delivers an awaiting item once the supplier is funded, through the normal purchase', async () => {
      const order = await paidOrder();
      await engine.fulfilItem(order.items[0].id);
      await expect(service.sweep()).resolves.toMatchObject({ delivered: 0, waiting: 1, refunded: 0 });
      expect(adapter.fulfil).not.toHaveBeenCalled();

      await setBalance(50);
      await expect(service.sweep()).resolves.toMatchObject({ delivered: 1, refunded: 0 });
      expect(adapter.fulfil).toHaveBeenCalledTimes(1);
      // حدّ الشراء نفسه يُرسل إلى المورّد (لا شراء بخسارة)
      expect(adapter.fulfil.mock.calls[0][0]).toMatchObject({ maxUnitCost: 9, saleCeiling: 9.99, quantity: 1 });
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('COMPLETED');
      // لم يبقَ ما ينتظر: إشعار المورّد يُغلق
      const notice = await prisma.staffNotification.findFirstOrThrow({ where: { type: 'deferred.awaiting_balance' } });
      expect(notice.resolvedAt).not.toBeNull();
      await service.sweep();
      expect(adapter.fulfil).toHaveBeenCalledTimes(1);
    });

    it('refunds to the wallet exactly once after the deadline, under concurrent sweeps and direct calls', async () => {
      const order = await paidOrder({ paidMinutesAgo: 61 });
      const [item] = order.items;
      await engine.fulfilItem(item.id);
      // الموعد من وقت الدفع: انتهى
      expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).deferredDeadline!.getTime()).toBeLessThan(Date.now());

      const other = new DeferredDeliveryService(prisma, engine, refunds, orders, awaiting, settings, new AuditService(prisma), staff);
      const results = await Promise.all([
        service.sweep(), other.sweep(),
        service.refundItem(item.id, { actorId: null, force: false }), other.refundItem(item.id, { actorId: null, force: false }),
      ]);
      expect(results.filter((r) => r === 'refunded').length + results.reduce((n, r) => n + (typeof r === 'object' && 'refunded' in r ? r.refunded : 0), 0)).toBe(1);

      expect(await prisma.refund.count({ where: { orderId: order.id } })).toBe(1);
      expect(await walletCredits()).toBe(1);
      const refund = await prisma.refund.findFirstOrThrow({ where: { orderId: order.id } });
      expect(refund).toMatchObject({ status: 'PROCESSED', toWallet: true, requestedById: null, reason: DEFERRED_REFUND_REASON });
      expect(refund.amount.toString()).toBe('10');
      const balance = await prisma.wallet.findFirstOrThrow({ where: { userId, currencyCode: 'USD' } });
      expect(balance.balance.toString()).toBe('10');
      const after = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
      expect(after).toMatchObject({ status: 'CANCELLED', deferredRefundId: refund.id });
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('REFUNDED');
      expect((await prisma.payment.findFirstOrThrow({ where: { orderId: order.id } })).status).toBe('REFUNDED');
      expect(adapter.fulfil).not.toHaveBeenCalled();
      // الزبون يُخبَر بنص خاص، والمالك بإشعار واحد
      const event = await prisma.outboxEvent.findFirstOrThrow({ where: { eventType: 'refund.processed' } });
      expect(event.payload).toMatchObject({ kind: 'deferred_timeout', destination: 'wallet' });
      expect(await prisma.staffNotification.count({ where: { type: 'deferred.refunded' } })).toBe(1);

      // دورة أخرى لاحقًا: لا شيء جديد، ولا شراء لبند استُرجع ثمنه
      await setBalance(50);
      await service.sweep();
      await expect(engine.fulfilItem(item.id)).resolves.toEqual({ status: 'PROCESSING' });
      expect(adapter.fulfil).not.toHaveBeenCalled();
      expect(await walletCredits()).toBe(1);
    });

    it('finishes a refund that stopped half-way (crash after the refund row) on the next sweep, once', async () => {
      const order = await paidOrder({ paidMinutesAgo: 61 });
      const [item] = order.items;
      await engine.fulfilItem(item.id);
      jest.spyOn(refunds, 'process').mockRejectedValueOnce(new Error('worker killed'));
      await expect(service.sweep()).resolves.toMatchObject({ refunded: 0, errors: 1 });
      expect(await prisma.refund.count({ where: { orderId: order.id, status: 'REQUESTED' } })).toBe(1);
      expect(await walletCredits()).toBe(0);
      // البند محجوز للاسترجاع: لا شراء ولو كفى الرصيد الآن
      await setBalance(50);
      await engine.fulfilItem(item.id);
      expect(adapter.fulfil).not.toHaveBeenCalled();

      await expect(service.sweep()).resolves.toMatchObject({ resumed: 1 });
      await service.sweep();
      expect(await prisma.refund.count({ where: { orderId: order.id } })).toBe(1);
      expect(await prisma.refund.count({ where: { orderId: order.id, status: 'PROCESSED' } })).toBe(1);
      expect(await walletCredits()).toBe(1);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('REFUNDED');
    });

    it('never refunds an item that was sent to a supplier or is in flight', async () => {
      const order = await paidOrder({ paidMinutesAgo: 61 });
      const [item] = order.items;
      await engine.fulfilItem(item.id);
      // طلب شراء ذهب إلى المورّد (ولو بقي البند PENDING بعده)
      await prisma.providerCall.create({
        data: { providerId, orderItemId: item.id, endpoint: 'fulfil', httpMethod: 'POST', requestBody: {}, success: true, attemptNo: 1 },
      });
      await expect(service.refundItem(item.id, { actorId: null, force: false })).resolves.toBe('skipped');
      await expect(service.refundItem(item.id, { actorId: adminId, force: true })).resolves.toBe('skipped');
      expect(await prisma.refund.count()).toBe(0);

      await prisma.providerCall.deleteMany();
      await prisma.orderItem.update({ where: { id: item.id }, data: { status: 'PROCESSING' } });
      await service.sweep();
      await expect(service.refundItem(item.id, { actorId: null, force: true })).resolves.toBe('skipped');
      expect(await prisma.refund.count()).toBe(0);
      expect(await walletCredits()).toBe(0);
    });

    it('a racing delivery and refund: exactly one wins', async () => {
      await setBalance(50);
      const order = await paidOrder({ paidMinutesAgo: 61 });
      const [item] = order.items;
      await prisma.orderItem.update({
        where: { id: item.id }, data: { awaitingBalanceAt: new Date(), deferredDeadline: new Date(Date.now() - 1_000) },
      });
      await Promise.all([engine.fulfilItem(item.id), service.refundItem(item.id, { actorId: null, force: false })]);
      const after = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
      const refundsN = await prisma.refund.count();
      if (after.status === 'DELIVERED') {
        expect(refundsN).toBe(0);
        expect(adapter.fulfil).toHaveBeenCalledTimes(1);
      } else {
        expect(after.status).toBe('CANCELLED');
        expect(refundsN).toBe(1);
        expect(adapter.fulfil).not.toHaveBeenCalled();
      }
    });

    it('partial: one delivered item, one timed out → only its share is refunded and the order is partially completed', async () => {
      const order = await paidOrder({ paidMinutesAgo: 61, items: [{ lineTotal: 10 }, { lineTotal: 30, status: 'DELIVERED' }] });
      const waiting = order.items.find((i) => i.status === 'PENDING')!;
      await engine.fulfilItem(waiting.id);
      await service.sweep();
      const refund = await prisma.refund.findFirstOrThrow({ where: { orderId: order.id } });
      expect(refund.amount.toString()).toBe('10');
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PARTIALLY_COMPLETED');
      expect((await prisma.payment.findFirstOrThrow({ where: { orderId: order.id } })).status).toBe('PARTIALLY_REFUNDED');
    });

    it('a manual-transfer order is refunded to the wallet too (never to the card or by transfer)', async () => {
      const order = await paidOrder({ paidMinutesAgo: 61, gateway: 'MANUAL' });
      await engine.fulfilItem(order.items[0].id);
      await service.sweep();
      expect(await prisma.refund.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({ toWallet: true, status: 'PROCESSED' });
      expect(await walletCredits()).toBe(1);
    });

    it('staff buttons: «سلّم الآن» refuses while unfunded; «استرجع الآن» refunds before the deadline in the staff name', async () => {
      const order = await paidOrder();
      const [item] = order.items;
      await engine.fulfilItem(item.id);
      await expect(service.deliverNow(item.id, adminId)).rejects.toMatchObject({ response: { error: 'SUPPLIER_NOT_FUNDED' } });
      await expect(service.refundNow(item.id, adminId)).resolves.toMatchObject({ status: 'REFUNDED' });
      expect(await prisma.refund.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({ requestedById: adminId, processedById: adminId });
      await expect(service.refundNow(item.id, adminId)).rejects.toMatchObject({ response: { error: 'ITEM_NOT_AWAITING' } });
      expect(await walletCredits()).toBe(1);
    });

    it('overview lists batches with the amount needed', async () => {
      const order = await paidOrder();
      await engine.fulfilItem(order.items[0].id);
      const view = await service.overview();
      expect(view.load).toEqual({ items: 1, valueUsd: 10, pausedItems: 0 });
      expect(view.batches).toHaveLength(1);
      expect(view.batches[0]).toMatchObject({ providerId, code: 'bulkepin', shortUsd: 9, needUsd: 9, saleUsd: 10 });
    });
  });

  // ───────────── مراجعة حارس المال ─────────────
  describe('payment-guardian review', () => {
    it('M1: a card-paid order never waits for balance nor turns into store credit: old failure for staff', async () => {
      const order = await paidOrder({ paidMinutesAgo: 61, gateway: 'STRIPE' });
      const [item] = order.items;
      await expect(engine.fulfilItem(item.id)).resolves.toMatchObject({ status: 'FAILED' });
      const after = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
      expect(after).toMatchObject({ status: 'FAILED', awaitingBalanceAt: null });
      expect(after.lastError).toMatch(/balance_short/);
      expect(adapter.fulfil).not.toHaveBeenCalled();
      await service.sweep();
      await expect(service.refundItem(item.id, { actorId: adminId, force: true })).resolves.toBe('skipped');
      expect(await prisma.refund.count()).toBe(0);
      // وحارس ثانٍ في خدمة الاسترجاع: لا استرجاع آلي إلى المحفظة لدفعة بطاقة
      await expect(refunds.request(order.id, 10, DEFERRED_REFUND_REASON, null, true)).rejects.toMatchObject({
        response: { error: 'AUTOMATIC_REFUND_NOT_ALLOWED' },
      });
      // ولو عُلّم البند يدويًا «بانتظار الرصيد» (بيانات قديمة)، لا تسترجعه الدورة إلى المحفظة
      await prisma.orderItem.update({
        where: { id: item.id }, data: { status: 'PENDING', awaitingBalanceAt: new Date(), deferredDeadline: new Date(Date.now() - 1_000) },
      });
      await service.sweep();
      expect(await prisma.refund.count()).toBe(0);
      expect(await walletCredits()).toBe(0);
    });

    it('M2: after a staff refund in the order, awaiting items are neither auto-refunded nor auto-delivered', async () => {
      const order = await paidOrder({ paidMinutesAgo: 61, items: [{ lineTotal: 10 }, { lineTotal: 11 }] });
      for (const it of order.items) await engine.fulfilItem(it.id);
      // موظف أعاد 10 يدويًا (غير مربوط بأي بند)
      const manual = await refunds.request(order.id, 10, 'اعتذار', adminId, true);
      await refunds.process(manual.id, adminId);
      expect(await walletCredits()).toBe(1);

      await expect(service.sweep()).resolves.toMatchObject({ refunded: 0, errors: 0 });
      expect(await prisma.refund.count({ where: { orderId: order.id } })).toBe(1);
      expect(await walletCredits()).toBe(1);
      const notices = await prisma.staffNotification.findMany({ where: { type: 'deferred.staff_refund' } });
      expect(notices).toHaveLength(2);
      expect(await prisma.staffNotification.count({ where: { type: 'deferred.refund_failed' } })).toBe(0);
      // ولا تسليم ولو كفى الرصيد، ولا زرّا اللوحة
      await setBalance(50);
      await service.sweep();
      expect(adapter.fulfil).not.toHaveBeenCalled();
      await expect(service.deliverNow(order.items[0].id, adminId)).rejects.toMatchObject({ response: { error: 'ORDER_HAS_STAFF_REFUND' } });
      await expect(service.refundNow(order.items[0].id, adminId)).rejects.toMatchObject({ response: { error: 'ORDER_HAS_STAFF_REFUND' } });
      expect(await prisma.staffNotification.count({ where: { type: 'deferred.staff_refund' } })).toBe(2);
      // مستبعَد من المبلغ الناقص
      expect((await service.overview()).batches.flatMap((b) => b.items).every((i) => i.staffRefund && !i.fundedNow)).toBe(true);
    });

    it('a staff «refund now» tied to one item does not block the other awaiting item', async () => {
      const order = await paidOrder({ paidMinutesAgo: 61, items: [{ lineTotal: 10 }, { lineTotal: 11 }] });
      for (const it of order.items) await engine.fulfilItem(it.id);
      await service.refundNow(order.items[0].id, adminId);
      await expect(service.sweep()).resolves.toMatchObject({ refunded: 1 });
      expect(await walletCredits()).toBe(2);
      const all = await prisma.refund.findMany({ where: { orderId: order.id }, orderBy: { amount: 'asc' } });
      expect(all.map((r) => r.amount.toString())).toEqual(['10', '11']);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('REFUNDED');
      // رسالة المالك تميّز استرجاع الموظف من الآلي
      const titles = (await prisma.staffNotification.findMany({ where: { type: 'deferred.refunded' } })).map((n) => n.title);
      expect(titles.some((t) => t.startsWith('استرجاع إلى المحفظة قبل الموعد'))).toBe(true);
      expect(titles.some((t) => t.startsWith('استرجاع تلقائي إلى المحفظة'))).toBe(true);
    });

    it('an automatic refund cannot be rejected, and the database keeps automatic refunds wallet-only', async () => {
      const order = await paidOrder({ paidMinutesAgo: 61 });
      await engine.fulfilItem(order.items[0].id);
      jest.spyOn(refunds, 'process').mockRejectedValueOnce(new Error('worker killed'));
      await service.sweep();
      const pending = await prisma.refund.findFirstOrThrow({ where: { orderId: order.id } });
      expect(pending).toMatchObject({ status: 'REQUESTED', automatic: true });
      await expect(refunds.reject(pending.id, adminId, 'لا')).rejects.toMatchObject({ response: { error: 'AUTOMATIC_REFUND_NOT_REJECTABLE' } });
      await expect(prisma.refund.update({ where: { id: pending.id }, data: { toWallet: false } })).rejects.toThrow(/refunds_automatic_to_wallet/);
      await service.sweep();
      expect(await walletCredits()).toBe(1);
    });

    it('«deliverable» is cumulative: a balance that covers one item delivers one, the other keeps waiting', async () => {
      const a = await paidOrder();
      const b = await paidOrder();
      await engine.fulfilItem(a.items[0].id);
      await engine.fulfilItem(b.items[0].id);
      await setBalance(10); // يكفي قطعة واحدة بتكلفة 9
      const items = (await service.overview()).batches.flatMap((x) => x.items);
      expect(items.filter((i) => i.fundedNow)).toHaveLength(1);
      // المورّد الوهمي لا يخصم الرصيد: نخصمه كما يفعل فحص الصحة بعد الشراء
      adapter.fulfil.mockImplementation(async () => {
        await prisma.provider.update({ where: { id: providerId }, data: { balance: 1, balanceAt: new Date() } });
        return delivered();
      });
      await expect(service.sweep()).resolves.toMatchObject({ delivered: 1, waiting: 1 });
      expect(adapter.fulfil).toHaveBeenCalledTimes(1);
    });

    it('an item paused after a funded quote counts in the caps, shown apart', async () => {
      const order = await paidOrder();
      await prisma.orderItem.update({ where: { id: order.items[0].id }, data: { deferred: false } });
      await engine.fulfilItem(order.items[0].id);
      expect((await service.overview()).load).toEqual({ items: 1, valueUsd: 10, pausedItems: 1 });
    });

    it('a partial automatic refund lowers the agent commission', async () => {
      const agentUser = await newUser('agent');
      const agent = await prisma.agent.create({ data: { userId: agentUser.id, code: `D${seq++}X`, commissionType: 'PERCENT', commissionValue: 10 } });
      const order = await paidOrder({ paidMinutesAgo: 61, agentId: agent.id, items: [{ lineTotal: 10 }, { lineTotal: 30, status: 'DELIVERED' }] });
      const commissions = new CommissionsService(prisma, staff);
      await commissions.syncOrder(order.id);
      expect((await prisma.commission.findUniqueOrThrow({ where: { orderId: order.id } })).amount.toString()).toBe('4');
      await engine.fulfilItem(order.items.find((i) => i.status === 'PENDING')!.id);
      await service.sweep();
      await commissions.syncOrder(order.id);
      const after = await prisma.commission.findUniqueOrThrow({ where: { orderId: order.id } });
      // 10% من الباقي بعد الاسترجاع الآلي (40 − 10 = 30)
      expect(after.amount.toString()).toBe('3');
      expect(after.status).not.toBe('VOID');
    });
  });

  // ───────────── الدفع ─────────────
  describe('payment methods', () => {
    async function unpaid(priceTier: 'RETAIL' | 'WHOLESALE' = 'RETAIL') {
      return prisma.order.create({
        data: {
          orderNumber: `PTN-DD-${seq++}`, userId, status: 'PENDING_PAYMENT', priceTier,
          subtotal: 10, total: 10, currency: 'USD', baseCurrency: 'USD', fxRate: 1, totalBase: 10,
          items: { create: { productId, productNameAr: 'شحن', productNameEn: 'Top-up', quantity: 1, unitPrice: 10, unitCost: 9, lineTotal: 10, deferred: true } },
        },
      });
    }

    it('card refused, wallet accepted; wholesale + deferred stays wallet-only', async () => {
      const order = await unpaid();
      await expect(payments.initiate(order.id, userId, 'STRIPE' as any)).rejects.toMatchObject({ response: { error: 'DEFERRED_WALLET_OR_TRANSFER' } });
      await prisma.$transaction((tx) => wallet.credit({ userId, currency: 'USD', amount: new Prisma.Decimal(10), type: 'ADMIN_ADJUSTMENT' }, tx));
      await payments.initiate(order.id, userId, 'WALLET' as any);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PAID');

      const wholesale = await unpaid('WHOLESALE');
      await expect(payments.initiate(wholesale.id, userId, 'MANUAL' as any)).rejects.toMatchObject({ response: { error: 'WHOLESALE_WALLET_ONLY' } });
    });
  });
});
