import {
  CheckoutController, OrdersController, OrdersAdminController,
} from '../../src/modules/orders/orders.controller';

describe('Orders controllers', () => {
  let quotes: any;
  let orders: any;

  beforeEach(() => {
    quotes = {
      create: jest.fn().mockResolvedValue({ id: 'q1' }),
      findOne: jest.fn().mockResolvedValue({ id: 'q1' }),
    };
    orders = {
      createFromQuote: jest.fn().mockResolvedValue({ id: 'o1' }),
      findAllForUser: jest.fn().mockResolvedValue({ data: [] }),
      findAllAdmin: jest.fn().mockResolvedValue({ data: [] }),
      findOne: jest.fn().mockResolvedValue({ id: 'o1' }),
      revealResult: jest.fn().mockResolvedValue([{ value: 'x' }]),
      cancelUnpaid: jest.fn().mockResolvedValue({ id: 'o1' }),
      findOneAdmin: jest.fn().mockResolvedValue({ id: 'o1' }),
      deliverManually: jest.fn().mockResolvedValue({ id: 'o1' }),
      deliverFromStock: jest.fn().mockResolvedValue(2),
      closeSupplierOrder: jest.fn().mockResolvedValue({ id: 'o1' }),
    };
  });

  describe('CheckoutController', () => {
    let controller: CheckoutController;
    beforeEach(() => { controller = new CheckoutController(quotes, orders); });

    it('createQuote delegates with user, dto and ip', async () => {
      const dto: any = { items: [] };
      await controller.createQuote('u1', dto, '1.2.3.4');
      expect(quotes.create).toHaveBeenCalledWith('u1', dto, '1.2.3.4');
    });

    it('getQuote delegates with id and user', async () => {
      await controller.getQuote('u1', 'q1');
      expect(quotes.findOne).toHaveBeenCalledWith('q1', 'u1');
    });

    it('createOrder passes the quoteId with ip and user-agent metadata', async () => {
      const req: any = { headers: { 'user-agent': 'jest-agent' } };
      await controller.createOrder('u1', { quoteId: 'q1' } as any, req, '9.9.9.9');
      expect(orders.createFromQuote).toHaveBeenCalledWith('u1', 'q1', {
        ip: '9.9.9.9', userAgent: 'jest-agent',
      });
    });
  });

  describe('OrdersController', () => {
    let controller: OrdersController;
    beforeEach(() => { controller = new OrdersController(orders); });

    it('findMine delegates to findAllForUser', async () => {
      const query: any = { limit: 20 };
      await controller.findMine('u1', query);
      expect(orders.findAllForUser).toHaveBeenCalledWith('u1', query);
    });

    it('findOne delegates with id and user (ownership enforced downstream)', async () => {
      await controller.findOne('u1', 'o1');
      expect(orders.findOne).toHaveBeenCalledWith('o1', 'u1');
    });

    it('reveal delegates itemId and user', async () => {
      await controller.reveal('u1', 'item1');
      expect(orders.revealResult).toHaveBeenCalledWith('item1', 'u1');
    });
  });

  it('revealing held supplier codes is never cached and is rate limited', () => {
    const handler = OrdersAdminController.prototype.revealHeldResults;
    expect(Reflect.getMetadata('__headers__', handler)).toEqual([{ name: 'Cache-Control', value: 'private, no-store' }]);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(20);
  });

  describe('OrdersAdminController', () => {
    let controller: OrdersAdminController;
    beforeEach(() => { controller = new OrdersAdminController(orders); });

    it('findAll delegates to findAllAdmin', async () => {
      const query: any = { limit: 20 };
      await controller.findAll(query);
      expect(orders.findAllAdmin).toHaveBeenCalledWith(query);
    });

    it('findOne uses the staff view (any order, with customer and transfer details)', async () => {
      await controller.findOne('o1');
      expect(orders.findOneAdmin).toHaveBeenCalledWith('o1');
    });

    it('deliver passes the codes and the acting staff member', async () => {
      await controller.deliver('o1', 'i1', { values: ['CODE-1'] }, 'admin1');
      expect(orders.deliverManually).toHaveBeenCalledWith('o1', 'i1', { values: ['CODE-1'] }, 'admin1');
    });

    it('deliver-from-stock reports how many items went out, with the refreshed order', async () => {
      expect(await controller.deliverFromStock('o1', 'admin1')).toEqual({ delivered: 2, order: { id: 'o1' } });
      expect(orders.deliverFromStock).toHaveBeenCalledWith('o1', 'admin1');
    });

    it('close-supplier-order passes the item, the acting staff member and the note', async () => {
      await controller.closeSupplierOrder('o1', 'i1', 'admin1', 'أكّد المورّد');
      expect(orders.closeSupplierOrder).toHaveBeenCalledWith('o1', 'i1', 'admin1', 'أكّد المورّد');
    });

    it('deliver-closing-supplier-order passes the codes, the actor and the trimmed note', async () => {
      await controller.deliverClosingSupplierOrder('o1', 'i1', { values: ['CODE-1'], note: '  نفّذه المورّد  ' }, 'admin1');
      expect(orders.deliverManually).toHaveBeenCalledWith('o1', 'i1', { values: ['CODE-1'] }, 'admin1', { note: 'نفّذه المورّد' });
    });

    it('cancel passes the supplied reason and actor', async () => {
      await controller.cancel('o1', 'chargeback', 'admin1');
      expect(orders.cancelUnpaid).toHaveBeenCalledWith('o1', 'chargeback', 'admin1');
    });

    it('cancel falls back to a default reason when none is given', async () => {
      await controller.cancel('o1', undefined as any, 'admin1');
      expect(orders.cancelUnpaid).toHaveBeenCalledWith('o1', 'Cancelled by staff', 'admin1');
    });
  });
});
