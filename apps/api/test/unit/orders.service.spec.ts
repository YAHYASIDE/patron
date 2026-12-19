import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { OrderStatus, Prisma, QuoteStatus } from '@prisma/client';
import { OrdersService } from '../../src/modules/orders/orders.service';

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

/** An order row shaped for `present()` / findOne. */
const makeOrder = (over: Partial<any> = {}) => ({
  id: 'o1',
  userId: 'u1',
  status: OrderStatus.PENDING_PAYMENT,
  fxRate: D(1),
  couponId: null,
  items: [
    {
      id: 'i1',
      status: 'DELIVERED',
      unitPrice: D(10),
      unitCost: D(4),
      quantity: 2,
      inputs: [
        { fieldKey: 'player', fieldLabel: 'Player', value: 'ABC', isSensitive: false },
        { fieldKey: 'pin', fieldLabel: 'PIN', value: 'enc:1', isSensitive: true },
      ],
      results: [
        { id: 'r1', resultType: 'CODE', viewedAt: null, deliveredAt: new Date('2026-01-01'), providerRef: 'REF1' },
      ],
    },
  ],
  payments: [],
  ...over,
});

const makeQuote = (over: Partial<any> = {}) => ({
  id: 'q1',
  userId: 'u1',
  status: QuoteStatus.ACTIVE,
  expiresAt: new Date(Date.now() + 60_000),
  subtotal: D(20), discount: D(0), fees: D(0), taxAmount: D(0), taxRate: D(0),
  taxInclusive: false, total: D(20), currency: 'USD', baseCurrency: 'USD',
  fxRate: D(1), fxRateId: 'fx1', totalBase: D(20), couponId: null,
  items: [
    {
      productId: 'p1', productNameAr: 'م', productNameEn: 'Product', quantity: 2,
      unitPrice: D(10), unitPriceBase: D(10), unitCostBase: D(4), lineTotal: D(20),
      taxAmount: D(0), plannedProviderId: null,
      inputs: [{ fieldKey: 'player', fieldLabel: 'Player', value: 'ABC', isSensitive: false }],
    },
  ],
  ...over,
});

describe('OrdersService', () => {
  let prisma: any;
  let crypto: any;
  let outbox: any;
  let audit: any;
  let reference: any;
  let tx: any;
  let service: OrdersService;

  beforeEach(() => {
    tx = {
      checkoutQuote: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      order: {
        create: jest.fn().mockResolvedValue({ id: 'o1', total: D(20), currency: 'USD' }),
        findUniqueOrThrow: jest.fn(),
        update: jest.fn(),
      },
      orderItem: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      orderResult: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      coupon: {
        update: jest.fn().mockResolvedValue({}),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ maxUsesPerUser: null }),
      },
      payment: { count: jest.fn().mockResolvedValue(0) },
      // تحويل يدوي قيد المراجعة (transferUnderReview)
      $queryRaw: jest.fn().mockResolvedValue([]),
      // the customer's referring agent, read when the order is made
      user: { findUnique: jest.fn().mockResolvedValue({ referredByAgent: null }) },
      // acquireLocks (SELECT … FOR UPDATE) والزيادة الشرطية للكوبون
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      // لا طلب شراء مفتوح عند المورّد افتراضيًا
      providerCall: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockResolvedValue({}),
      },
    };
    prisma = {
      checkoutQuote: { findUnique: jest.fn(), update: jest.fn().mockResolvedValue({}) },
      order: {
        findUnique: jest.fn().mockResolvedValue(makeOrder()),
        findMany: jest.fn().mockResolvedValue([]),
      },
      orderItem: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      // دفعات يدوية أُرفق إيصالها (expireUnpaid)
      $queryRaw: jest.fn().mockResolvedValue([]),
      // إيصالات التحويلات اليدوية (findOneAdmin)
      upload: { findMany: jest.fn().mockResolvedValue([]) },
      // طلبات شحن المحفظة قيد المراجعة (attention)
      walletTopup: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    crypto = { decrypt: jest.fn((v: string) => `dec:${v}`) };
    outbox = { emit: jest.fn().mockResolvedValue(undefined) };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    reference = { order: jest.fn().mockResolvedValue('ORD-1') };

    service = new OrdersService(prisma, crypto, outbox, audit, reference);
  });

  describe('createFromQuote', () => {
    const meta = { ip: '1.2.3.4', userAgent: 'jest' };

    it('credits the order to the customer\'s active referring agent', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote());
      tx.user.findUnique.mockResolvedValue({ referredByAgent: { id: 'ag1', userId: 'agent-user', isActive: true } });
      await service.createFromQuote('u1', 'q1', meta);
      expect(tx.order.create.mock.calls[0][0].data.agentId).toBe('ag1');
    });

    it('a wholesale order (agent buying at wholesale) is credited to nobody, even when agent B referred agent A', async () => {
      const base = makeQuote();
      const quote = makeQuote({
        priceTier: 'WHOLESALE', fxMarkup: D(1), wholesaleMinMarginPercent: D(1),
        items: [{ ...base.items[0], unitPrice: D('10.5'), lineTotal: D(21), listUnitPrice: D(12) }],
      });
      prisma.checkoutQuote.findUnique.mockResolvedValue(quote);
      tx.user.findUnique.mockResolvedValue({ referredByAgent: { id: 'agB', userId: 'agent-b-user', isActive: true } });
      await service.createFromQuote('u1', 'q1', meta);
      const data = tx.order.create.mock.calls[0][0].data;
      expect(data.priceTier).toBe('WHOLESALE');
      expect(data.agentId).toBeNull();
      expect(tx.user.findUnique).not.toHaveBeenCalled();
      // السعر المجمّد في العرض يُنسخ كما هو
      expect(data.items.create[0].unitPrice.toString()).toBe('10.5');
      expect(data.items.create[0].listUnitPrice.toString()).toBe('12');
      // حدّ الشراء الخاص بالجملة يصل إلى الطلب كما جُمّد
      expect(data.fxMarkup.toString()).toBe('1');
      expect(data.wholesaleMinMarginPercent.toString()).toBe('1');
    });

    it('a wholesale quote is refused (and expired) when the agent is no longer eligible', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote({ priceTier: 'WHOLESALE' }));
      prisma.checkoutQuote.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      const wholesale = { termsFor: jest.fn().mockResolvedValue(null) };
      const svc = new OrdersService(prisma, crypto, outbox, audit, reference, undefined, wholesale as any);
      await expect(svc.createFromQuote('u1', 'q1', meta)).rejects.toMatchObject({ response: { error: 'WHOLESALE_NOT_ELIGIBLE' } });
      expect(tx.order.create).not.toHaveBeenCalled();
      expect(prisma.checkoutQuote.updateMany.mock.calls[0][0].data).toEqual({ status: 'EXPIRED' });

      // still eligible → the order is made
      wholesale.termsFor.mockResolvedValue({ agentId: 'ag1' });
      await svc.createFromQuote('u1', 'q1', meta);
      expect(tx.order.create).toHaveBeenCalled();
    });

    it('a retail quote never asks for wholesale eligibility', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote());
      const wholesale = { termsFor: jest.fn() };
      await new OrdersService(prisma, crypto, outbox, audit, reference, undefined, wholesale as any).createFromQuote('u1', 'q1', meta);
      expect(wholesale.termsFor).not.toHaveBeenCalled();
    });

    it('credits nobody when the referring agent was deactivated, or is the customer', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote());
      tx.user.findUnique.mockResolvedValueOnce({ referredByAgent: { id: 'ag1', userId: 'agent-user', isActive: false } });
      await service.createFromQuote('u1', 'q1', meta);
      expect(tx.order.create.mock.calls[0][0].data.agentId).toBeNull();

      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote());
      tx.user.findUnique.mockResolvedValueOnce({ referredByAgent: { id: 'ag1', userId: 'u1', isActive: true } });
      await service.createFromQuote('u1', 'q1', meta);
      expect(tx.order.create.mock.calls[1][0].data.agentId).toBeNull();
    });

    it('creates an order copying frozen values and emits an event', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote());

      const res = await service.createFromQuote('u1', 'q1', meta);

      const data = tx.order.create.mock.calls[0][0].data;
      expect(data.total.toString()).toBe('20');
      expect(data.currency).toBe('USD');
      expect(data.status).toBe(OrderStatus.PENDING_PAYMENT);
      expect(data.orderNumber).toBe('ORD-1');
      expect(tx.checkoutQuote.updateMany).toHaveBeenCalled();
      expect(outbox.emit).toHaveBeenCalledWith(tx, expect.objectContaining({ eventType: 'order.created' }));
      expect(prisma.order.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'o1' } }));
      expect(res.items).toBeDefined();
    });

    it('increments coupon usage when the quote carried a coupon', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote({ couponId: 'c1' }));
      await service.createFromQuote('u1', 'q1', meta);
      // زيادة شرطية واحدة في قاعدة البيانات، لا زيادة عمياء
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      const sql = tx.$executeRaw.mock.calls[0][0].join('?');
      expect(sql).toContain('"usedCount" = "usedCount" + 1');
      expect(sql).toContain('"maxUses" IS NULL OR "usedCount" < "maxUses"');
      expect(tx.order.create).toHaveBeenCalled();
    });

    it('refuses the order when the coupon ran out between pricing and checkout', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote({ couponId: 'c1' }));
      tx.$executeRaw.mockResolvedValueOnce(0);
      await expect(service.createFromQuote('u1', 'q1', meta)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'COUPON_EXHAUSTED' }),
      });
      expect(tx.order.create).not.toHaveBeenCalled();
    });

    it('re-counts the customer\'s uses under the coupon lock', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote({ couponId: 'c1' }));
      tx.coupon.findUniqueOrThrow.mockResolvedValue({ maxUsesPerUser: 1 });
      tx.order.count = jest.fn().mockResolvedValue(1);
      await expect(service.createFromQuote('u1', 'q1', meta)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'COUPON_ALREADY_USED' }),
      });
      expect(tx.order.count.mock.calls[0][0].where).toEqual(expect.objectContaining({ userId: 'u1', couponId: 'c1' }));
      expect(tx.order.create).not.toHaveBeenCalled();
    });

    it('throws when the quote does not exist', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(null);
      await expect(service.createFromQuote('u1', 'q1', meta)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects a quote owned by another account', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote({ userId: 'other' }));
      await expect(service.createFromQuote('u1', 'q1', meta)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('returns the existing order when a consumed quote already produced one', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote({ status: QuoteStatus.CONSUMED }));
      prisma.order.findUnique.mockResolvedValueOnce({ id: 'o9' }); // the existing-order lookup
      prisma.order.findUnique.mockResolvedValueOnce(makeOrder({ id: 'o9' })); // findOne

      const res = await service.createFromQuote('u1', 'q1', meta);
      expect(res).toBeDefined();
      expect(tx.order.create).not.toHaveBeenCalled();
    });

    it('rejects a consumed quote with no order behind it', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote({ status: QuoteStatus.CONSUMED }));
      prisma.order.findUnique.mockResolvedValue(null);
      await expect(service.createFromQuote('u1', 'q1', meta)).rejects.toThrow(/no longer valid/);
    });

    it('rejects a non-active quote', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote({ status: QuoteStatus.CANCELLED }));
      await expect(service.createFromQuote('u1', 'q1', meta)).rejects.toThrow(/no longer valid/);
    });

    it('expires and rejects an active quote past its deadline', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(
        makeQuote({ status: QuoteStatus.ACTIVE, expiresAt: new Date(Date.now() - 1000) }),
      );
      await expect(service.createFromQuote('u1', 'q1', meta)).rejects.toThrow(/has expired/);
      expect(prisma.checkoutQuote.update).toHaveBeenCalledWith({
        where: { id: 'q1' }, data: { status: QuoteStatus.EXPIRED },
      });
    });

    it('loses the race when the conditional claim updates nothing', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuote());
      tx.checkoutQuote.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.createFromQuote('u1', 'q1', meta)).rejects.toThrow(/already been used or expired/);
      expect(tx.order.create).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('throws when the order is missing', async () => {
      prisma.order.findUnique.mockResolvedValue(null);
      await expect(service.findOne('o1', 'u1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects an order owned by another account', async () => {
      prisma.order.findUnique.mockResolvedValue(makeOrder({ userId: 'other' }));
      await expect(service.findOne('o1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('masks sensitive inputs and hides providerRef for the owner view', async () => {
      const res: any = await service.findOne('o1', 'u1');
      const item = res.items[0];
      expect(item.inputs.find((i: any) => i.fieldKey === 'pin').value).toBe('••••');
      expect(item.inputs.find((i: any) => i.fieldKey === 'player').value).toBe('ABC');
      expect(item.results[0].providerRef).toBeUndefined();
      expect(item.results[0].hasValue).toBe(true);
      expect(item.results[0].revealed).toBe(false);
    });

    it('exposes providerRef for the admin (no user) view', async () => {
      const res: any = await service.findOne('o1');
      expect(res.items[0].results[0].providerRef).toBe('REF1');
    });
  });

  describe('findAllForUser', () => {
    it('fetches limit+1 rows and returns a cursor page', async () => {
      const rows = Array.from({ length: 3 }, (_, i) => ({ id: `o${i}`, createdAt: new Date(2026, 0, i + 1) }));
      prisma.order.findMany.mockResolvedValue(rows);
      const res = await service.findAllForUser('u1', { limit: 2, order: 'desc' } as any);
      expect(prisma.order.findMany.mock.calls[0][0].take).toBe(3);
      expect(res.data).toHaveLength(2);
      expect(res.meta.hasMore).toBe(true);
    });

    it('applies a status filter when supplied', async () => {
      await service.findAllForUser('u1', { limit: 20, order: 'desc', status: 'PAID' } as any);
      expect(prisma.order.findMany.mock.calls[0][0].where).toEqual(
        expect.objectContaining({ userId: 'u1', status: 'PAID' }),
      );
    });
  });

  describe('findAllAdmin', () => {
    it('builds a search filter and computes per-order margin', async () => {
      prisma.order.findMany.mockResolvedValue([
        {
          id: 'o1', createdAt: new Date('2026-01-01'), fxRate: D(1), user: { id: 'u2', country: null },
          items: [{ unitPrice: D(10), unitCost: D(4), quantity: 2 }],
        },
      ]);
      const res = await service.findAllAdmin({ limit: 20, order: 'desc', search: 'foo', userId: 'u2' } as any);
      const where = prisma.order.findMany.mock.calls[0][0].where;
      expect(where.userId).toBe('u2');
      expect(where.OR).toBeDefined();
      // margin = (10/1 - 4) * 2 = 12
      expect(res.data[0].marginBase.toString()).toBe('12');
    });

    it('filters by gateway, customer country and a date range, and returns the note and country', async () => {
      prisma.order.findMany.mockResolvedValue([
        {
          id: 'o1', createdAt: new Date('2026-10-19'), fxRate: D(1), adminNote: 'VIP',
          user: { id: 'u1', country: 'MR' }, items: [],
        },
      ]);
      const res: any = await service.findAllAdmin(
        { limit: 20, order: 'desc', gateway: 'MANUAL', country: 'MR', from: '2026-10-01', to: '2026-10-19' } as any,
      );
      const args = prisma.order.findMany.mock.calls[0][0];
      expect(args.where.payments).toEqual({ some: { gateway: 'MANUAL' } });
      expect(args.where.user).toEqual({ country: 'MR' });
      // a bare `to` date covers that whole day
      expect(args.where.createdAt).toEqual({ gte: new Date('2026-10-01'), lt: new Date('2026-10-20T00:00:00.000Z') });
      expect(args.include.user.select.country).toBe(true);
      expect(res.data[0]).toMatchObject({ adminNote: 'VIP', country: 'MR' });
    });

    it('takes a full timestamp as an inclusive end and leaves dates out when absent', async () => {
      prisma.order.findMany.mockResolvedValue([]);
      await service.findAllAdmin({ limit: 20, order: 'desc', to: '2026-10-19T12:00:00Z' } as any);
      expect(prisma.order.findMany.mock.calls[0][0].where.createdAt).toEqual({ lte: new Date('2026-10-19T12:00:00Z') });
      await service.findAllAdmin({ limit: 20, order: 'desc' } as any);
      const where = prisma.order.findMany.mock.calls[1][0].where;
      expect(where).not.toHaveProperty('createdAt');
      expect(where).not.toHaveProperty('payments');
      expect(where).not.toHaveProperty('user');
    });

    it('keeps the search when paging with a cursor', async () => {
      prisma.order.findMany.mockResolvedValue([]);
      const cursor = Buffer.from(`${new Date('2026-10-19').toISOString()}|o9`).toString('base64url');
      await service.findAllAdmin({ limit: 20, order: 'desc', search: 'PTN', cursor } as any);
      const where = prisma.order.findMany.mock.calls[0][0].where;
      expect(where.OR).toHaveLength(4); // the search, not the cursor
      expect(where.AND[0].OR).toHaveLength(2); // the cursor
    });
  });

  describe('revealResult', () => {
    const item = (over: Partial<any> = {}) => ({
      id: 'i1', status: 'DELIVERED',
      order: { userId: 'u1' },
      results: [{ resultType: 'CODE', valueEnc: 'enc-code', deliveredAt: new Date('2026-01-01') }],
      ...over,
    });

    it('throws when the order item is missing', async () => {
      prisma.orderItem.findUnique.mockResolvedValue(null);
      await expect(service.revealResult('i1', 'u1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects a reveal on another account’s order', async () => {
      prisma.orderItem.findUnique.mockResolvedValue(item({ order: { userId: 'other' } }));
      await expect(service.revealResult('i1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('rejects an item that has not been delivered', async () => {
      prisma.orderItem.findUnique.mockResolvedValue(item({ status: 'PROCESSING' }));
      await expect(service.revealResult('i1', 'u1')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('marks results viewed, audits, and returns decrypted values', async () => {
      prisma.orderItem.findUnique.mockResolvedValue(item());
      const res = await service.revealResult('i1', 'u1');
      expect(tx.orderResult.updateMany).toHaveBeenCalledWith({
        where: { orderItemId: 'i1', viewedAt: null }, data: { viewedAt: expect.any(Date) },
      });
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'orders.reveal_result' }));
      expect(res[0].value).toBe('dec:enc-code');
    });
  });

  describe('syncStatus', () => {
    it('returns untouched for a terminal-ish status', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: 'PENDING_PAYMENT', items: [] });
      const res = await service.syncStatus('o1');
      expect(tx.order.update).not.toHaveBeenCalled();
      expect(res.status).toBe('PENDING_PAYMENT');
    });

    it('returns untouched when the derived status matches', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({
        id: 'o1', status: 'PROCESSING', items: [{ status: 'PENDING' }],
      });
      const res = await service.syncStatus('o1');
      expect(tx.order.update).not.toHaveBeenCalled();
      expect(res.status).toBe('PROCESSING');
    });

    it('transitions, bumps version, sets completedAt and emits when derived differs', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({
        id: 'o1', userId: 'u1', status: 'PROCESSING', items: [{ status: 'DELIVERED' }],
      });
      tx.order.update.mockResolvedValue({ id: 'o1', status: 'COMPLETED' });
      await service.syncStatus('o1');
      const data = tx.order.update.mock.calls[0][0].data;
      expect(data.status).toBe('COMPLETED');
      expect(data.version).toEqual({ increment: 1 });
      expect(data.completedAt).toBeInstanceOf(Date);
      expect(outbox.emit).toHaveBeenCalledWith(tx, expect.objectContaining({ eventType: 'order.completed' }));
    });

    it.each([
      ['PAID', ['DELIVERED'], 'COMPLETED'],
      ['FAILED', ['DELIVERED'], 'COMPLETED'],
      ['FAILED', ['DELIVERED', 'FAILED'], 'PARTIALLY_COMPLETED'],
    ])('steps %s through PROCESSING when the reconciler delivers (%j → %s), instead of throwing', async (from, items, to) => {
      tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', userId: 'u1', status: from, items: items.map((status) => ({ status })) });
      tx.order.update.mockResolvedValue({ id: 'o1', status: to });
      await service.syncStatus('o1');
      expect(tx.order.update.mock.calls.map((c: any[]) => c[0].data.status)).toEqual(['PROCESSING', to]);
      expect(outbox.emit).toHaveBeenCalledWith(tx, expect.objectContaining({ eventType: `order.${to.toLowerCase()}` }));
    });

    it('locks the order and re-reads it before deriving its status', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: 'PROCESSING', items: [{ status: 'PENDING' }] });
      await service.syncStatus('o1');
      expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('"orders"'), 'o1');
      expect(tx.$queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(tx.order.findUniqueOrThrow.mock.invocationCallOrder[0]);
    });

    it('never moves an order out of REFUNDED or CANCELLED, whatever its items say', async () => {
      for (const status of ['REFUNDED', 'CANCELLED']) {
        tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status, items: [{ status: 'DELIVERED' }] });
        expect((await service.syncStatus('o1')).status).toBe(status);
      }
      expect(tx.order.update).not.toHaveBeenCalled();
      expect(outbox.emit).not.toHaveBeenCalled();
    });

    it('rejects an illegal derived transition', async () => {
      // PAID cannot derive to COMPLETED directly (PAID -> PROCESSING/REFUNDED/CANCELLED)
      tx.order.findUniqueOrThrow.mockResolvedValue({
        id: 'o1', userId: 'u1', status: 'COMPLETED', items: [{ status: 'FAILED' }],
      });
      await expect(service.syncStatus('o1')).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('cancelUnpaid', () => {
    it('cancels the order, its items, releases the coupon and audits', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: 'PENDING_PAYMENT', couponId: 'c1' });
      tx.order.update.mockResolvedValue({ id: 'o1', status: 'CANCELLED' });
      await service.cancelUnpaid('o1', 'fraud', 'admin1');
      expect(tx.orderItem.updateMany).toHaveBeenCalled();
      expect(tx.coupon.update).toHaveBeenCalledWith({
        where: { id: 'c1' }, data: { usedCount: { decrement: 1 } },
      });
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'orders.cancel' }));
      // تحت قفل الطلب، ويُخبَر الزبون كما في الإلغاء التلقائي
      expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('"orders"'), 'o1');
      expect(outbox.emit).toHaveBeenCalledWith(tx, expect.objectContaining({
        eventType: 'order.cancelled', payload: expect.objectContaining({ orderId: 'o1', status: 'CANCELLED' }),
      }));
    });

    it('refuses a paid order: its money goes back through a refund', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: 'PAID', couponId: null });
      await expect(service.cancelUnpaid('o1', 'reason')).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'ORDER_NOT_CANCELLABLE' }),
      });
      expect(tx.order.update).not.toHaveBeenCalled();
    });

    it('refuses while a transfer for the order waits for review', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: 'PENDING_PAYMENT', couponId: null });
      // AUTHORIZED، أو INITIATED أُرفق إيصاله: الفحص المشترك نفسه
      tx.$queryRaw.mockResolvedValue([{ id: 'pay1' }]);
      await expect(service.cancelUnpaid('o1', 'reason')).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'PAYMENT_UNDER_REVIEW' }),
      });
      // قالب SQL الموسوم: يُعاد تركيبه لقراءة النص والقيم
      const [strings, ...params] = tx.$queryRaw.mock.calls[0];
      const sql = Prisma.sql(strings, ...params);
      expect(sql.sql).toContain("'payment_proof'");
      expect(sql.sql).toContain("'AUTHORIZED'");
      expect(tx.order.update).not.toHaveBeenCalled();
    });

    it('skips the coupon release when there is no coupon', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: 'PENDING_PAYMENT', couponId: null });
      tx.order.update.mockResolvedValue({ id: 'o1', status: 'CANCELLED' });
      await service.cancelUnpaid('o1', 'reason');
      expect(tx.coupon.update).not.toHaveBeenCalled();
    });

    it('rejects an illegal cancel transition', async () => {
      tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'o1', status: 'COMPLETED', couponId: null });
      await expect(service.cancelUnpaid('o1', 'reason')).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('expireUnpaid', () => {
    it('returns 0 without a transaction when nothing is stale', async () => {
      prisma.order.findMany.mockResolvedValue([]);
      const res = await service.expireUnpaid(30);
      expect(res).toBe(0);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    const stale = [
      { id: 'a', userId: 'u1', couponId: 'c1' },
      { id: 'b', userId: 'u2', couponId: 'c1' },
      { id: 'c', userId: 'u3', couponId: null },
    ];

    beforeEach(() => {
      prisma.order.findMany.mockResolvedValue(stale.map(({ id }) => ({ id })));
      tx.$queryRaw = jest.fn().mockResolvedValue(stale.map(({ id }) => ({ id })));
      tx.order.findMany = jest.fn().mockResolvedValue(stale);
      tx.order.updateMany = jest.fn().mockResolvedValue({ count: 3 });
    });

    it('cancels the batch, gives each order its coupon use back and tells each customer', async () => {
      const res = await service.expireUnpaid(30);

      expect(tx.order.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['a', 'b', 'c'] } } }));
      expect(tx.orderItem.updateMany).toHaveBeenCalled();
      // one use back per order that held the coupon, none for the order without one
      expect(tx.coupon.update).toHaveBeenCalledTimes(2);
      expect(outbox.emit).toHaveBeenCalledTimes(3);
      expect(outbox.emit).toHaveBeenCalledWith(tx, expect.objectContaining({ eventType: 'order.cancelled', payload: expect.objectContaining({ orderId: 'a', userId: 'u1' }) }));
      expect(res).toBe(3);
    });

    it('never expires an order under review, nor one whose payment moved inside the window', async () => {
      await service.expireUnpaid(30);

      const where = prisma.order.findMany.mock.calls[0][0].where;
      expect(where.payments).toEqual({
        none: { OR: [{ gateway: 'MANUAL', status: 'AUTHORIZED' }, { updatedAt: { gte: expect.any(Date) } }] },
      });
      // and the same guard again at write time, under the row locks
      expect(tx.order.findMany.mock.calls[0][0].where).toEqual(expect.objectContaining({ payments: where.payments }));
    });

    it('never expires an order whose customer attached a transfer receipt', async () => {
      prisma.$queryRaw.mockResolvedValue([{ id: 'pay-proof' }]);
      await service.expireUnpaid(30);

      const where = prisma.order.findMany.mock.calls[0][0].where;
      expect(where.payments.none.OR).toContainEqual({ id: { in: ['pay-proof'] } });
      // and the same guard again at write time, under the row locks
      expect(tx.order.findMany.mock.calls[0][0].where).toEqual(expect.objectContaining({ payments: where.payments }));
    });

    it('cancels nothing when every order was paid while the sweep waited for the locks', async () => {
      tx.$queryRaw.mockResolvedValue([]);
      tx.order.findMany.mockResolvedValue([]);

      await expect(service.expireUnpaid(30)).resolves.toBe(0);
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      expect(outbox.emit).not.toHaveBeenCalled();
    });
  });

  describe('closeSupplierOrder', () => {
    // البند عند المورّد منذ ساعة: أقدم من مهلة الإغلاق
    const hourAgo = () => new Date(Date.now() - 60 * 60_000);
    beforeEach(() => {
      tx.order.findUnique = jest.fn().mockResolvedValue({ id: 'o1', status: 'PROCESSING', items: [{ id: 'i1', status: 'PROCESSING', attemptCount: 2, fulfilledByProviderId: 'prov-1', updatedAt: hourAgo() }] });
      tx.providerCall = {
        findFirst: jest.fn().mockResolvedValue({ id: 'call-1', providerId: 'prov-1', endpoint: 'fulfil', success: true, createdAt: hourAgo() }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({}),
      };
      jest.spyOn(service, 'syncStatus').mockResolvedValue({} as any);
      jest.spyOn(service, 'findOneAdmin').mockResolvedValue({ id: 'o1' } as any);
    });

    it('under the order lock: closes the supplier order, fails the item, audits, then re-derives the order', async () => {
      await service.closeSupplierOrder('o1', 'i1', 'admin1', ' أكّد المورّد ');

      expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('"orders"'), 'o1');
      expect(tx.$queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(tx.order.findUnique.mock.invocationCallOrder[0]);
      expect(tx.providerCall.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          providerId: 'prov-1', orderItemId: 'i1', endpoint: 'status', success: false, errorCode: 'supplier_closed_by_staff', attemptNo: 2,
        }),
      });
      expect(tx.orderItem.updateMany).toHaveBeenCalledWith({
        where: { id: 'i1', status: 'PROCESSING' },
        data: { status: 'FAILED', claimedAt: null, lastError: 'supplier_closed_by_staff: أكّد المورّد' },
      });
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
        actorId: 'admin1', action: 'orders.close_supplier_order', entityType: 'OrderItem', entityId: 'i1',
      }));
      expect(tx.providerCall.updateMany).toHaveBeenCalledWith({ where: { orderItemId: 'i1', openOrder: true }, data: { openOrder: false } });
      expect(service.syncStatus).toHaveBeenCalledWith('o1');
    });

    it('closes the open supplier order row and records the close against its supplier, not the last row\'s', async () => {
      tx.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(args.where.openOrder
        ? { id: 'call-open', providerId: 'prov-open', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: null, responseBody: null, createdAt: hourAgo(), checks: 0, notFoundCount: 0 }
        : { providerId: 'prov-last', endpoint: 'status', success: true }));
      await service.closeSupplierOrder('o1', 'i1', 'admin1');
      expect(tx.providerCall.updateMany).toHaveBeenCalledWith({ where: { orderItemId: 'i1', openOrder: true }, data: { openOrder: false } });
      expect(tx.providerCall.create.mock.calls[0][0].data.providerId).toBe('prov-open');
    });

    it('with no supplier call on record (worker crashed after the claim) it only fails the item', async () => {
      tx.order.findUnique.mockResolvedValue({ id: 'o1', status: 'PROCESSING', items: [{ id: 'i1', status: 'PROCESSING', attemptCount: 1, fulfilledByProviderId: null, updatedAt: hourAgo() }] });
      tx.providerCall.findFirst.mockResolvedValue(null);
      await service.closeSupplierOrder('o1', 'i1', 'admin1');
      expect(tx.providerCall.create).not.toHaveBeenCalled();
      expect(tx.orderItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'FAILED', claimedAt: null, lastError: 'supplier_closed_by_staff' } }));
    });

    it('refuses (409 ITEM_TOO_RECENT) an item sent to the supplier less than 10 minutes ago: it may still answer', async () => {
      tx.order.findUnique.mockResolvedValue({
        id: 'o1', status: 'PROCESSING',
        items: [{ id: 'i1', status: 'PROCESSING', attemptCount: 1, fulfilledByProviderId: 'prov-1', updatedAt: new Date(Date.now() - 4 * 60_000) }],
      });
      await expect(service.closeSupplierOrder('o1', 'i1', 'admin1')).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ error: 'ITEM_TOO_RECENT' }),
      });
      expect(tx.providerCall.create).not.toHaveBeenCalled();
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('closes an open supplier order left on a FAILED item without touching the item, once it is old enough', async () => {
      const openRow = (createdAt: Date) => ({
        id: 'call-open', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: null,
        responseBody: null, createdAt, checks: 0, notFoundCount: 0, openOrder: true, tracked: true, errorCode: null,
      });
      tx.order.findUnique.mockResolvedValue({ id: 'o1', status: 'FAILED', items: [{ id: 'i1', status: 'FAILED', attemptCount: 1, updatedAt: new Date() }] });
      tx.providerCall.findFirst.mockResolvedValue(openRow(new Date(Date.now() - 2 * 60_000)));
      await expect(service.closeSupplierOrder('o1', 'i1', 'admin1')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ITEM_TOO_RECENT' }) });

      tx.providerCall.findFirst.mockResolvedValue(openRow(hourAgo()));
      await service.closeSupplierOrder('o1', 'i1', 'admin1');
      expect(tx.providerCall.updateMany).toHaveBeenCalledWith({ where: { orderItemId: 'i1', openOrder: true }, data: { openOrder: false } });
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });

    it('puts the closed supplier order under a 72-hour watch', async () => {
      await service.closeSupplierOrder('o1', 'i1', 'admin1');
      const watched = tx.providerCall.updateMany.mock.calls.find((c: any[]) => c[0].where.id === 'call-1');
      expect(watched[0].data).toMatchObject({ tracked: true, watchUntil: expect.any(Date) });
      // «المورّد أكّد عدم التنفيذ» لا يوسم سطر الشراء: بقاء طلبه «قيد التنفيذ» تنبيه عاجل في المراقبة
      expect(watched[0].data).not.toHaveProperty('errorCode');
    });

    it('closes an open order left on a REFUNDED item (close only, the item keeps its state), so it stops being polled', async () => {
      tx.order.findUnique.mockResolvedValue({ id: 'o1', status: 'REFUNDED', items: [{ id: 'i1', status: 'REFUNDED', attemptCount: 1, updatedAt: new Date() }] });
      tx.providerCall.findFirst.mockResolvedValue({
        id: 'call-open', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: null,
        responseBody: null, createdAt: hourAgo(), checks: 0, notFoundCount: 0, openOrder: true, tracked: true, errorCode: null,
      });
      await service.closeSupplierOrder('o1', 'i1', 'admin1');
      expect(tx.providerCall.updateMany).toHaveBeenCalledWith({ where: { orderItemId: 'i1', openOrder: true }, data: { openOrder: false } });
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });

    it('clears the "order not found" pin of a FAILED item, keeping the same key and the watch', async () => {
      tx.order.findUnique.mockResolvedValue({ id: 'o1', status: 'FAILED', items: [{ id: 'i1', status: 'FAILED', attemptCount: 2, updatedAt: new Date() }] });
      // لا طلب مفتوح؛ آخر طلب حرّره «غير موجود» وما زال تحت المراقبة
      tx.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(
        args.where.errorCode === 'order_not_found' ? { id: 'call-rel', providerId: 'prov-1' } : null,
      ));
      await service.closeSupplierOrder('o1', 'i1', 'admin1', 'أكّد المورّد');
      expect(tx.providerCall.updateMany).toHaveBeenCalledWith({ where: { id: 'call-rel' }, data: { errorCode: 'order_not_found_unpinned' } });
      expect(tx.providerCall.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        endpoint: 'status', success: true, errorCode: 'supplier_pin_cleared_by_staff',
      }) });
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'orders.clear_supplier_pin' }));
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });

    it('refuses an item that is not with the supplier, and an unknown order or item', async () => {
      tx.order.findUnique.mockResolvedValue({ id: 'o1', status: 'PROCESSING', items: [{ id: 'i1', status: 'FAILED' }] });
      tx.providerCall.findFirst.mockResolvedValue(null);
      await expect(service.closeSupplierOrder('o1', 'i1', 'admin1')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ITEM_NOT_IN_FLIGHT' }) });
      await expect(service.closeSupplierOrder('o1', 'nope', 'admin1')).rejects.toBeInstanceOf(NotFoundException);
      tx.order.findUnique.mockResolvedValue(null);
      await expect(service.closeSupplierOrder('o1', 'i1', 'admin1')).rejects.toBeInstanceOf(NotFoundException);
      expect(tx.providerCall.create).not.toHaveBeenCalled();
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('deliverManually', () => {
    const paidOrder = (over: Partial<any> = {}) => ({
      id: 'o1', status: 'PAID', items: [{ id: 'i1', status: 'PENDING' }, { id: 'i2', status: 'PENDING' }], ...over,
    });

    beforeEach(() => {
      crypto.encrypt = jest.fn((v: string) => `enc:${v}`);
      tx.order.findUnique = jest.fn().mockResolvedValue(paidOrder());
      tx.orderResult.createMany = jest.fn().mockResolvedValue({ count: 1 });
      jest.spyOn(service, 'syncStatus').mockResolvedValue({} as any);
      jest.spyOn(service, 'findOneAdmin').mockResolvedValue({ id: 'o1' } as any);
    });

    it('stores each code encrypted, marks the item DELIVERED and audits without the codes', async () => {
      await service.deliverManually('o1', 'i1', { values: [' CODE-1 ', 'CODE-2'] }, 'admin1');

      expect(tx.order.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PROCESSING' }) }));
      expect(tx.orderItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'i1', status: { in: ['PENDING', 'PROCESSING', 'FAILED'] } },
        data: expect.objectContaining({ status: 'DELIVERED' }),
      }));
      const rows = tx.orderResult.createMany.mock.calls[0][0].data;
      expect(rows.map((r: any) => r.valueEnc)).toEqual(['enc:CODE-1', 'enc:CODE-2']);
      expect(rows[0]).toEqual(expect.objectContaining({ orderItemId: 'i1', resultType: 'code', providerRef: 'manual' }));
      const entry = audit.record.mock.calls[0][1];
      expect(entry.action).toBe('orders.fulfil_manual');
      expect(JSON.stringify(entry)).not.toContain('CODE-1');
      expect(service.syncStatus).toHaveBeenCalledWith('o1'); // the last item completes the order
    });

    it('refuses an unpaid order, a cancelled one and an item of another order', async () => {
      tx.order.findUnique.mockResolvedValueOnce(paidOrder({ status: 'PENDING_PAYMENT' }));
      await expect(service.deliverManually('o1', 'i1', { values: ['X'] }, 'a')).rejects.toThrow('not paid yet');
      tx.order.findUnique.mockResolvedValueOnce(paidOrder({ status: 'CANCELLED' }));
      await expect(service.deliverManually('o1', 'i1', { values: ['X'] }, 'a')).rejects.toThrow('cannot be delivered');
      await expect(service.deliverManually('o1', 'other', { values: ['X'] }, 'a')).rejects.toThrow('not part of the order');
      expect(tx.orderResult.createMany).not.toHaveBeenCalled();
    });

    it('refuses (409 SUPPLIER_ORDER_OPEN) while a supplier order for the item is open, and writes nothing', async () => {
      tx.providerCall.findFirst.mockResolvedValue({
        id: 'call-1', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: null,
        responseBody: null, createdAt: new Date(), checks: 0, notFoundCount: 0, openOrder: true,
      });
      await expect(service.deliverManually('o1', 'i1', { values: ['X'] }, 'a')).rejects.toMatchObject({
        status: 409, response: expect.objectContaining({ error: 'SUPPLIER_ORDER_OPEN' }),
      });
      // تحت قفل الطلب
      expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('"orders"'), 'o1');
      expect(tx.orderResult.createMany).not.toHaveBeenCalled();
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('deliver-and-close: closes the open supplier order without a new key, records the decision and the note, then delivers', async () => {
      tx.providerCall.findFirst.mockResolvedValue({
        id: 'call-1', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: null,
        responseBody: { order_id: 'GD-9' }, createdAt: new Date(Date.now() - 20 * 60_000), checks: 2, notFoundCount: 0, openOrder: true, tracked: true, errorCode: null,
      });
      tx.staffNotification = { updateMany: jest.fn().mockResolvedValue({ count: 1 }) };

      await service.deliverManually('o1', 'i1', { values: ['CODE-1'] }, 'admin1', { note: 'المورّد سلّم الكود عبر الدعم' });

      expect(tx.providerCall.updateMany).toHaveBeenCalledWith({ where: { orderItemId: 'i1', openOrder: true }, data: { openOrder: false } });
      // يبقى تحت المراقبة 72 ساعة: إن سلّم المورّد بعدُ تُحجز أكواده
      const watched = tx.providerCall.updateMany.mock.calls.find((c: any[]) => c[0].where.id === 'call-1')[0];
      // موسوم «سلّم وأغلق»: المراقبة لا تعدّ بقاء طلبه نفسه «قيد التنفيذ» شراءً ثانيًا
      expect(watched.data).toMatchObject({ tracked: true, watchUntil: expect.any(Date), errorCode: 'closed_staff_delivered' });
      expect(watched.data.watchUntil.getTime() - Date.now()).toBeGreaterThan(71 * 3_600_000);
      // لا success:false (لا تجديد للمفتاح): نفّذ المورّد الطلب
      expect(tx.providerCall.updateMany.mock.calls.some((c: any[]) => c[0].data.success === false)).toBe(false);
      expect(tx.providerCall.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        orderItemId: 'i1', endpoint: 'status', success: true, errorCode: 'supplier_order_closed_staff_delivered',
        requestBody: expect.objectContaining({ closedBy: 'admin1', note: 'المورّد سلّم الكود عبر الدعم', ref: 'GD-9' }),
      }) });
      const actions = audit.record.mock.calls.map((c: any[]) => c[1].action);
      expect(actions).toEqual(['orders.close_supplier_order_and_deliver', 'orders.fulfil_manual']);
      expect(JSON.stringify(audit.record.mock.calls)).not.toContain('CODE-1');
      // تنبيه «طلب مورّد لم يُحسم» يُغلق
      expect(tx.staffNotification.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ dedupeKey: 'supplier.unresolved:i1' }),
      }));
      expect(tx.orderItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'DELIVERED', claimedAt: null }),
      }));
      expect(tx.orderResult.createMany).toHaveBeenCalled();
    });

    it('deliver-and-close is refused (409 ITEM_TOO_RECENT) within 10 minutes of the purchase intent, and writes nothing', async () => {
      tx.providerCall.findFirst.mockResolvedValue({
        id: 'call-1', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: null,
        responseBody: null, createdAt: new Date(Date.now() - 3 * 60_000), checks: 0, notFoundCount: 0, openOrder: true, tracked: true, errorCode: null,
      });
      await expect(service.deliverManually('o1', 'i1', { values: ['X'] }, 'a', { note: 'نفّذه المورّد' })).rejects.toMatchObject({
        status: 409, response: expect.objectContaining({ error: 'ITEM_TOO_RECENT' }),
      });
      expect(tx.providerCall.updateMany).not.toHaveBeenCalled();
      expect(tx.orderResult.createMany).not.toHaveBeenCalled();
    });

    it('every deliver-and-close raises an urgent owner notice (no codes in it)', async () => {
      const staff = { notify: jest.fn().mockResolvedValue(null) };
      service = new OrdersService(prisma, crypto, outbox, audit, reference, staff as any);
      jest.spyOn(service, 'syncStatus').mockResolvedValue({} as any);
      jest.spyOn(service, 'findOneAdmin').mockResolvedValue({ id: 'o1' } as any);
      tx.order.findUnique.mockResolvedValue(paidOrder({ orderNumber: 'PTN-7', items: [{ id: 'i1', status: 'FAILED', productNameAr: 'بطاقة', quantity: 1, attemptCount: 1 }] }));
      tx.providerCall.findFirst.mockResolvedValue({
        id: 'call-1', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: null,
        responseBody: { order_id: 'GD-9' }, createdAt: new Date(Date.now() - 20 * 60_000), checks: 0, notFoundCount: 0, openOrder: true, tracked: true, errorCode: null,
      });
      prisma.provider = { findUnique: jest.fn().mockResolvedValue({ name: 'GamesDrop', code: 'gamesdrop' }) };
      prisma.user = { findUnique: jest.fn().mockResolvedValue({ fullName: 'سارة' }) };

      await service.deliverManually('o1', 'i1', { values: ['SECRET-CODE'] }, 'admin1', { note: 'نفّذه المورّد' });

      expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
        type: 'supplier.closed_by_manual_delivery', priority: 'URGENT', dedupeKey: 'supplier.closed_by_manual_delivery:i1', link: '/orders/o1',
      }));
      expect(staff.notify.mock.calls[0][0].title).toContain('PTN-7');
      expect(staff.notify.mock.calls[0][0].body).toContain('GD-9');
      expect(JSON.stringify(staff.notify.mock.calls)).not.toContain('SECRET-CODE');
    });

    it('deliver-and-close without an open supplier order is a plain manual delivery', async () => {
      await service.deliverManually('o1', 'i1', { values: ['CODE-1'] }, 'admin1', { note: 'لا شيء مفتوح' });
      expect(tx.providerCall.create).not.toHaveBeenCalled();
      expect(audit.record.mock.calls.map((c: any[]) => c[1].action)).toEqual(['orders.fulfil_manual']);
    });

    it('treats a last supplier purchase that was accepted and never settled (older rows) as open too', async () => {
      tx.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(args.where.openOrder ? null : {
        id: 'call-old', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: null,
        requestBody: { idempotencyKey: 'k' }, responseBody: { order_id: 'GD-1' }, createdAt: new Date(), checks: 0, notFoundCount: 0, openOrder: false,
      }));
      await expect(service.deliverManually('o1', 'i1', { values: ['X'] }, 'a')).rejects.toMatchObject({ status: 409 });
      // سطر حسم بعد الشراء (status): لا طلب مفتوح
      tx.providerCall.findFirst.mockImplementation((args: any) => Promise.resolve(args.where.openOrder ? null : {
        id: 'call-st', providerId: 'prov-1', endpoint: 'status', success: false, idempotencyKey: null,
        requestBody: null, responseBody: null, createdAt: new Date(), checks: 0, notFoundCount: 0, openOrder: false,
      }));
      await service.deliverManually('o1', 'i1', { values: ['X'] }, 'a');
      expect(tx.orderResult.createMany).toHaveBeenCalled();
    });

    it('refuses to deliver the same item twice', async () => {
      tx.order.findUnique.mockResolvedValue(paidOrder({ status: 'PROCESSING' }));
      tx.orderItem.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.deliverManually('o1', 'i1', { values: ['X'] }, 'a')).rejects.toThrow('already delivered');
      expect(tx.orderResult.createMany).not.toHaveBeenCalled();
      expect(tx.order.update).not.toHaveBeenCalled(); // already PROCESSING: no transition
    });
  });

  describe('revealHeldResults', () => {
    const held = [
      { id: 'h1', resultType: 'code', valueEnc: 'enc:LATE-1', providerRef: 'GD-9', reason: 'after_manual', createdAt: new Date() },
    ];
    beforeEach(() => {
      prisma.orderItem.findFirst = jest.fn().mockResolvedValue({ id: 'i1', heldResults: held });
      tx.supplierHeldResult = { updateMany: jest.fn().mockResolvedValue({ count: 1 }) };
    });

    it('decrypts the held codes for staff, stamps who revealed them and audits the count only', async () => {
      const out = await service.revealHeldResults('o1', 'i1', 'admin1');
      expect(out).toEqual([expect.objectContaining({ id: 'h1', value: 'dec:enc:LATE-1', providerRef: 'GD-9', reason: 'after_manual' })]);
      expect(prisma.orderItem.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'i1', orderId: 'o1' } }));
      expect(tx.supplierHeldResult.updateMany).toHaveBeenCalledWith({
        where: { orderItemId: 'i1', revealedAt: null }, data: { revealedAt: expect.any(Date), revealedById: 'admin1' },
      });
      const entry = audit.record.mock.calls[0][1];
      expect(entry).toEqual(expect.objectContaining({ action: 'orders.reveal_held_result', entityId: 'i1', after: { orderId: 'o1', count: 1 } }));
      expect(JSON.stringify(entry)).not.toContain('LATE-1');
    });

    it('404s for an item of another order, or one with nothing held', async () => {
      prisma.orderItem.findFirst.mockResolvedValueOnce(null);
      await expect(service.revealHeldResults('o1', 'i1', 'a')).rejects.toBeInstanceOf(NotFoundException);
      prisma.orderItem.findFirst.mockResolvedValueOnce({ id: 'i1', heldResults: [] });
      await expect(service.revealHeldResults('o1', 'i1', 'a')).rejects.toBeInstanceOf(NotFoundException);
      expect(audit.record).not.toHaveBeenCalled();
    });
  });

  describe('deliverFromStock', () => {
    const order = (items: any[], status = 'PAID') => ({ id: 'o1', status, items });
    const item = (over: Partial<any> = {}) => ({
      id: 'i1', productId: 'p1', quantity: 2, status: 'PENDING', product: { delivery: 'MANUAL' }, ...over,
    });

    beforeEach(() => {
      tx.$queryRaw = jest.fn().mockResolvedValue([
        { id: 'c1', codeEnc: 'enc:A', serialEnc: null },
        { id: 'c2', codeEnc: 'enc:B', serialEnc: 'enc:S' },
      ]);
      tx.order.findUniqueOrThrow.mockResolvedValue({ status: 'PAID' });
      tx.productCode = { updateMany: jest.fn().mockResolvedValue({ count: 2 }) };
      tx.orderResult.createMany = jest.fn().mockResolvedValue({ count: 3 });
      jest.spyOn(service, 'syncStatus').mockResolvedValue({} as any);
    });

    it('delivers an item from stock: claims the codes, copies them as results, completes the item', async () => {
      prisma.order.findUnique.mockResolvedValue(order([item()]));

      expect(await service.deliverFromStock('o1')).toBe(1);
      expect(tx.order.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PROCESSING' }) }));
      expect(tx.productCode.updateMany.mock.calls[0][0]).toMatchObject({
        where: { id: { in: ['c1', 'c2'] } }, data: { isUsed: true, orderItemId: 'i1' },
      });
      const results = tx.orderResult.createMany.mock.calls[0][0].data;
      expect(results.map((r: any) => [r.resultType, r.valueEnc])).toEqual([['code', 'enc:A'], ['code', 'enc:B'], ['serial', 'enc:S']]);
      expect(service.syncStatus).toHaveBeenCalledWith('o1');
    });

    it('leaves an item whose stock is short, rather than half-delivering it', async () => {
      prisma.order.findUnique.mockResolvedValue(order([item({ quantity: 3 })]));

      expect(await service.deliverFromStock('o1')).toBe(0);
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
      expect(service.syncStatus).not.toHaveBeenCalled();
    });

    it('skips provider items, delivered items, and orders that are not paid', async () => {
      prisma.order.findUnique.mockResolvedValue(order([item({ product: { delivery: 'AUTO_PROVIDER' } }), item({ id: 'i2', status: 'DELIVERED' })]));
      expect(await service.deliverFromStock('o1')).toBe(0);
      expect(tx.$queryRaw).not.toHaveBeenCalled();

      prisma.order.findUnique.mockResolvedValue(order([item()], 'PENDING_PAYMENT'));
      expect(await service.deliverFromStock('o1')).toBe(0);
      prisma.order.findUnique.mockResolvedValue(order([item()], 'REFUNDED'));
      expect(await service.deliverFromStock('o1')).toBe(0);
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    it('hands out nothing when the order was refunded after it was first read', async () => {
      prisma.order.findUnique.mockResolvedValue(order([item()]));
      // تحت قفل الطلب: صار مسترجعًا
      tx.order.findUniqueOrThrow.mockResolvedValue({ status: 'REFUNDED' });

      expect(await service.deliverFromStock('o1')).toBe(0);
      expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('"orders"'), 'o1');
      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });

    it('hands out no stock code to an item whose supplier order is still open', async () => {
      prisma.order.findUnique.mockResolvedValue(order([item()]));
      tx.providerCall.findFirst.mockResolvedValue({
        id: 'call-1', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: null,
        responseBody: null, createdAt: new Date(), checks: 0, notFoundCount: 0, openOrder: true,
      });

      expect(await service.deliverFromStock('o1')).toBe(0);
      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });

    it('does not hand out codes for an item someone else just delivered', async () => {
      prisma.order.findUnique.mockResolvedValue(order([item()]));
      tx.orderItem.updateMany.mockResolvedValueOnce({ count: 0 });

      expect(await service.deliverFromStock('o1')).toBe(0);
      expect(tx.productCode.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('attention', () => {
    it('lists failed and late deliveries, waiting transfers and duplicate payments, with how long each has waited', async () => {
      const paidAt = new Date(Date.now() - 42 * 60_000);
      prisma.order.findMany = jest.fn()
        .mockResolvedValueOnce([{ id: 'o1', orderNumber: 'PTN-1', paidAt, items: [{ lastError: 'no_provider' }] }])
        .mockResolvedValueOnce([{ id: 'o2', orderNumber: 'PTN-2', paidAt }]);
      prisma.order.count = jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(1);
      prisma.payment = {
        findMany: jest.fn()
          .mockResolvedValueOnce([{ id: 'p1', amount: 40, currency: 'MRU', updatedAt: paidAt, order: { id: 'o3' } }])
          .mockResolvedValueOnce([{ id: 'p2', gateway: 'STRIPE', amount: 40, currency: 'MRU', createdAt: paidAt, order: { id: 'o4' } }]),
        count: jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(1),
        groupBy: jest.fn().mockResolvedValue([]),
      };

      // التحويلات قيد المراجعة بالشرط المشترك (transfer-review.ts): مُبلغ عنها، أو INITIATED بإيصال
      prisma.$queryRaw.mockResolvedValueOnce([{ id: 'p1' }]);

      const res = await service.attention(15);

      expect(res.total).toBe(4);
      expect(res.failed.items[0]).toEqual(expect.objectContaining({ id: 'o1', minutes: 42, error: 'no_provider' }));
      expect(res.lateDelivery.items[0].minutes).toBe(42);
      expect(res.waitingTransfers.items[0]).toEqual(expect.objectContaining({ paymentId: 'p1', minutes: 42 }));
      expect(res.duplicatePayments.items[0]).toEqual(expect.objectContaining({ paymentId: 'p2', gateway: 'STRIPE' }));
      // a waiting transfer counts only after the threshold
      const transferWhere = prisma.payment.findMany.mock.calls[0][0].where;
      expect(transferWhere).toEqual({ id: { in: ['p1'] } });
      const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
      expect(strings.join('?')).toContain('"updatedAt" <');
      const cutoff = values.find((v: unknown) => v instanceof Date) as Date;
      expect(cutoff.getTime()).toBeLessThanOrEqual(Date.now() - 15 * 60_000 + 1000);
      expect(JSON.stringify(values)).toContain('payment_proof');
    });

    it('marks a waiting transfer whose receipt was uploaded but whose reference never came', async () => {
      const at = new Date(Date.now() - 20 * 60_000);
      prisma.order.findMany = jest.fn().mockResolvedValue([]);
      prisma.order.count = jest.fn().mockResolvedValue(0);
      prisma.$queryRaw.mockResolvedValueOnce([{ id: 'p1' }, { id: 'p2' }]);
      prisma.payment = {
        findMany: jest.fn()
          .mockResolvedValueOnce([
            { id: 'p1', status: 'AUTHORIZED', amount: 40, currency: 'MRU', updatedAt: at, order: { id: 'o1' } },
            { id: 'p2', status: 'INITIATED', amount: 40, currency: 'MRU', updatedAt: at, order: { id: 'o2' } },
          ])
          .mockResolvedValueOnce([]),
        count: jest.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(0),
        groupBy: jest.fn().mockResolvedValue([]),
      };

      const res = await service.attention(15);

      expect(res.waitingTransfers.count).toBe(2);
      expect(res.waitingTransfers.items.map((p) => [p.paymentId, p.awaitingReference])).toEqual([['p1', false], ['p2', true]]);
    });

    it('lists items left with the supplier for over 30 minutes, flagging an unconfirmed purchase', async () => {
      const old = new Date(Date.now() - 95 * 60_000);
      prisma.order.findMany = jest.fn().mockResolvedValue([]);
      prisma.order.count = jest.fn().mockResolvedValue(0);
      prisma.payment = { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0), groupBy: jest.fn().mockResolvedValue([]) };
      prisma.orderItem.findMany.mockResolvedValue([
        { id: 'i1', productNameAr: 'شدات', updatedAt: old, order: { id: 'o1' }, providerCalls: [{ responseBody: { order_id: 'unconfirmed:K1' }, provider: { name: 'GamesDrop' } }] },
        { id: 'i2', productNameAr: 'بطاقة', updatedAt: old, order: { id: 'o2' }, providerCalls: [] },
      ]);
      prisma.orderItem.count.mockResolvedValue(2);

      const res = await service.attention(15);

      expect(res.total).toBe(2);
      expect(res.stuckSupplier.count).toBe(2);
      expect(res.stuckSupplier.items[0]).toEqual(expect.objectContaining({ itemId: 'i1', minutes: 95, unconfirmed: true, provider: 'GamesDrop', order: { id: 'o1' } }));
      expect(res.stuckSupplier.items[1]).toEqual(expect.objectContaining({ itemId: 'i2', unconfirmed: false, provider: null }));
      const where = prisma.orderItem.findMany.mock.calls[0][0].where;
      expect(where.status).toBe('PROCESSING');
      // ومنها بند بقي عند المورّد بعد استرجاع سُوّي عبر البوابة: لا يُنسى
      expect(where.order.is.status.in).toEqual(expect.arrayContaining(['PAID', 'PROCESSING', 'REFUNDED']));
      expect(where.updatedAt.lt.getTime()).toBeLessThanOrEqual(Date.now() - 30 * 60_000 + 1000);
      // ولا يُعدّ الطلب نفسه مرتين في «تأخّر التسليم»
      const lateWhere = prisma.order.findMany.mock.calls[1][0].where;
      expect(JSON.stringify(lateWhere.items)).toContain('PROCESSING');
    });

    it('lists wallet top-ups waiting for review past the threshold, with the customer and the amount', async () => {
      const at = new Date(Date.now() - 33 * 60_000);
      prisma.order.findMany = jest.fn().mockResolvedValue([]);
      prisma.order.count = jest.fn().mockResolvedValue(0);
      prisma.payment = { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0), groupBy: jest.fn().mockResolvedValue([]) };
      prisma.walletTopup.findMany.mockResolvedValue([
        { id: 't1', number: 'TP-1', amount: D(500), currency: 'MRU', accountMethod: 'Bankily', submittedAt: at, updatedAt: at, user: { fullName: 'A', phone: '+222' } },
      ]);
      prisma.walletTopup.count.mockResolvedValue(1);

      const res = await service.attention(15);

      expect(res.total).toBe(1);
      expect(res.walletTopups.count).toBe(1);
      expect(res.walletTopups.items[0]).toEqual(expect.objectContaining({ id: 't1', number: 'TP-1', minutes: 33, method: 'Bankily' }));
      const where = prisma.walletTopup.findMany.mock.calls[0][0].where;
      expect(where.status).toBe('UNDER_REVIEW');
      expect(where.updatedAt.lt.getTime()).toBeLessThanOrEqual(Date.now() - 15 * 60_000 + 1000);
    });

    it('also lists an order settled twice before the guard existed, but not its first payment or one already refunded', async () => {
      prisma.order.findMany = jest.fn().mockResolvedValue([]);
      prisma.order.count = jest.fn().mockResolvedValue(0);
      prisma.payment = {
        groupBy: jest.fn().mockResolvedValue([{ orderId: 'o9' }]),
        findMany: jest.fn()
          // the settled payments of the order taken twice, oldest first
          .mockResolvedValueOnce([
            { id: 'first', orderId: 'o9', status: 'CAPTURED' },
            { id: 'second', orderId: 'o9', status: 'CAPTURED' },
            { id: 'third', orderId: 'o9', status: 'REFUNDED' },
          ])
          .mockResolvedValue([]),
        count: jest.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(1),
      };

      const res = await service.attention(15);

      const duplicateWhere = prisma.payment.findMany.mock.calls[2][0].where;
      expect(duplicateWhere.OR).toEqual([{ failureCode: 'duplicate_payment', status: 'FAILED' }, { id: { in: ['second'] } }]);
      expect(res.duplicatePayments.count).toBe(1);
    });
  });

  describe('findOneAdmin', () => {
    it('exposes the reported transfer and review, never a raw gateway payload', async () => {
      prisma.order.findUnique.mockResolvedValue({
        ...makeOrder(),
        user: { id: 'u1', email: 'a@b.c', fullName: 'A', phone: null },
        payments: [{ id: 'p1', gateway: 'MANUAL', status: 'AUTHORIZED', rawResponse: { transfer: { reference: 'TX1' }, secret: 'x' } }],
        refunds: [],
      });
      const res: any = await service.findOneAdmin('o1');
      expect(res.user.email).toBe('a@b.c');
      expect(res.payments[0]).toEqual(expect.objectContaining({ transfer: { reference: 'TX1' }, review: null }));
      expect(res.payments[0].rawResponse).toBeUndefined();
      expect(JSON.stringify(res)).not.toContain('secret');
      // not paid yet: nothing to refund
      expect(res.refundable).toBe('0');
    });

    it('says which manual payments carry a receipt, so a receipt uploaded without a reference can be reviewed', async () => {
      prisma.order.findUnique.mockResolvedValue({
        ...makeOrder(),
        user: { id: 'u1', email: 'a@b.c', fullName: 'A', phone: null },
        payments: [
          { id: 'p1', gateway: 'MANUAL', status: 'INITIATED', rawResponse: null },
          { id: 'p2', gateway: 'MANUAL', status: 'FAILED', rawResponse: null },
          { id: 'p3', gateway: 'WALLET', status: 'FAILED', rawResponse: null },
        ],
        refunds: [],
      });
      const newer = new Date('2026-12-02T10:00:00Z');
      const older = new Date('2026-12-01T10:00:00Z');
      prisma.upload.findMany.mockResolvedValue([
        { id: 'r2', paymentId: 'p1', size: 2048, createdAt: newer },
        { id: 'r1', paymentId: 'p1', size: 1024, createdAt: older },
      ]);
      const res: any = await service.findOneAdmin('o1');
      expect(prisma.upload.findMany).toHaveBeenCalledWith({
        where: { paymentId: { in: ['p1', 'p2'] }, kind: 'payment_proof' },
        orderBy: { createdAt: 'desc' },
        select: { id: true, paymentId: true, size: true, createdAt: true },
      });
      // كل إيصالات الدفعة، الأحدث أولًا (هو الحالي)، دون بايتات الصورة
      expect(res.payments[0].proofs).toEqual([
        { id: 'r2', size: 2048, createdAt: newer },
        { id: 'r1', size: 1024, createdAt: older },
      ]);
      expect(res.payments[1].proofs).toEqual([]);
      expect(res.payments.map((p: any) => [p.id, p.hasProof])).toEqual([['p1', true], ['p2', false], ['p3', false]]);
    });

    it('shows the open supplier order of a waiting item (provider, since, unconfirmed, staff note), never the raw reply', async () => {
      const since = new Date('2026-12-18T10:00:00Z');
      prisma.order.findUnique.mockResolvedValue({
        ...makeOrder(),
        items: [{ ...makeOrder().items[0], id: 'i1', status: 'PROCESSING' }],
        payments: [], refunds: [],
      });
      prisma.providerCall = {
        findFirst: jest.fn().mockResolvedValue({
          id: 'call-1', providerId: 'prov-1', endpoint: 'fulfil', success: true, idempotencyKey: 'k', requestBody: null,
          responseBody: null, createdAt: since, checks: 3, notFoundCount: 0, openOrder: true, tracked: true, errorCode: null,
        }),
        findUnique: jest.fn().mockResolvedValue({ responseBody: { needsStaff: 'راجع المورّد', pin: 'SECRET-PIN' } }),
      };
      prisma.provider = { findUnique: jest.fn().mockResolvedValue({ name: 'GamesDrop', code: 'gamesdrop' }) };

      const res: any = await service.findOneAdmin('o1');

      expect(res.items[0].supplierOrder).toEqual({
        open: true, provider: 'GamesDrop', since, unconfirmed: true, ref: null, checks: 3, needsStaff: 'راجع المورّد',
      });
      expect(JSON.stringify(res)).not.toContain('SECRET-PIN');
    });

    it('says how much can still be refunded, after refunds that were not rejected', async () => {
      prisma.order.findUnique.mockResolvedValue({
        ...makeOrder(),
        total: new Prisma.Decimal('40'),
        payments: [{ id: 'p1', gateway: 'MANUAL', status: 'PARTIALLY_REFUNDED', rawResponse: null }],
        refunds: [
          { id: 'r1', amount: new Prisma.Decimal('10'), status: 'PROCESSED' },
          { id: 'r2', amount: new Prisma.Decimal('5'), status: 'REQUESTED' },
          { id: 'r3', amount: new Prisma.Decimal('30'), status: 'REJECTED' },
        ],
      });
      const res: any = await service.findOneAdmin('o1');
      expect(res.refundable).toBe('25');
      expect(res.refundGateway).toBe('MANUAL');
    });

    it('throws NotFound for an unknown order', async () => {
      prisma.order.findUnique.mockResolvedValue(null);
      await expect(service.findOneAdmin('nope')).rejects.toThrow('Order not found');
    });
  });
});

describe('guideOf', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { guideOf } = require('../../src/modules/orders/orders.service');

  it("returns a product's how-to guide, or null when it has none", () => {
    const guide = { after: [{ ar: 'ادخل إلى apple.com/redeem' }] };
    expect(guideOf({ region: 'US', guide })).toEqual(guide);
    expect(guideOf({ region: 'US' })).toBeNull();
    expect(guideOf(null)).toBeNull();
    expect(guideOf(undefined)).toBeNull();
    expect(guideOf([1, 2])).toBeNull();
    expect(guideOf({ guide: 'text' })).toBeNull();
  });
});
