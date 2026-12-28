import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DeliveryMode, Prisma, QuoteStatus } from '@prisma/client';
import { QuotesService } from '../../src/modules/orders/quotes.service';
import { SupplyFeasibilityService } from '../../src/modules/providers/supply-feasibility.service';
import { WholesaleService } from '../../src/modules/catalog/wholesale.service';

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

/** A product row as `priceItem` expects it back from prisma.product.findFirst. */
const makeProduct = (over: Partial<any> = {}) => ({
  id: 'p1',
  nameAr: 'منتج',
  nameEn: 'Product',
  maxPerOrder: 10,
  delivery: DeliveryMode.MANUAL,
  stockQty: null,
  costPrice: D(2),
  game: null,
  providers: [],
  ...over,
});

/** A persisted quote row as tx.checkoutQuote.create returns it. */
const makeQuoteRow = (over: Partial<any> = {}) => ({
  id: 'q1',
  userId: 'u1',
  status: QuoteStatus.ACTIVE,
  expiresAt: new Date(Date.now() + 15 * 60_000),
  items: [
    {
      id: 'qi1',
      inputs: [
        { fieldKey: 'player', fieldLabel: 'Player', value: 'ABC', isSensitive: false },
        { fieldKey: 'pin', fieldLabel: 'PIN', value: 'enc:1234', isSensitive: true },
      ],
    },
  ],
  ...over,
});

describe('QuotesService', () => {
  let prisma: any;
  let pricing: any;
  let crypto: any;
  let reference: any;
  let tx: any;
  let service: QuotesService;

  beforeEach(() => {
    tx = {
      checkoutQuote: { create: jest.fn().mockResolvedValue(makeQuoteRow()) },
    };
    prisma = {
      user: { findFirstOrThrow: jest.fn().mockResolvedValue({ id: 'u1', defaultCurrency: 'USD', phoneVerifiedAt: new Date() }) },
      product: { findFirst: jest.fn().mockResolvedValue(makeProduct()) },
      // MANUAL availability (catalog/availability.ts): no code stock, one supplier link
      productCode: { count: jest.fn().mockResolvedValue(100), groupBy: jest.fn().mockResolvedValue([]) },
      productProvider: {
        count: jest.fn().mockResolvedValue(1),
        groupBy: jest.fn().mockResolvedValue([{ productId: 'p1', _count: { _all: 1 } }]),
      },
      coupon: { findUnique: jest.fn() },
      order: { count: jest.fn().mockResolvedValue(0) },
      // لا دولة مفعّلة: كل عملة مقبولة كما قبل
      marketCountry: { findMany: jest.fn().mockResolvedValue([]) },
      checkoutQuote: {
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    pricing = {
      baseCurrency: 'USD',
      assertSupported: jest.fn().mockResolvedValue({ decimals: 2 }),
      priceProduct: jest.fn().mockResolvedValue({ amount: D(10), baseAmount: D(10) }),
      getRate: jest.fn().mockResolvedValue({ rate: D(1), id: 'fx1' }),
      convert: jest.fn().mockResolvedValue({ amount: D(5) }),
    };
    crypto = { encrypt: jest.fn((v: string) => `enc:${v}`) };
    reference = { quote: jest.fn().mockResolvedValue('Q-0001') };

    service = new QuotesService(prisma, pricing, crypto, reference);
  });

  const dto = (over: Partial<any> = {}): any => ({
    items: [{ productId: 'p1', quantity: 2 }],
    ...over,
  });

  describe('create', () => {
    describe('only the currencies of enabled countries', () => {
      beforeEach(() => prisma.marketCountry.findMany.mockResolvedValue([{ code: 'MR', currency: 'MRU', currencies: ['MRU'] }]));

      it('refuses a currency no enabled country uses, before pricing anything', async () => {
        await expect(service.create('u1', dto({ currency: 'USD' }))).rejects.toMatchObject({
          response: { error: 'CURRENCY_NOT_OFFERED' },
        });
        expect(pricing.assertSupported).not.toHaveBeenCalled();
        expect(tx.checkoutQuote.create).not.toHaveBeenCalled();
      });

      it("prices in the home country's currency when the customer's default is not offered", async () => {
        await service.create('u1', dto());
        expect(pricing.assertSupported).toHaveBeenCalledWith('MRU');
        expect(tx.checkoutQuote.create.mock.calls[0][0].data.currency).toBe('MRU');
      });

      it('accepts the offered currency', async () => {
        await service.create('u1', dto({ currency: 'mru' }));
        expect(tx.checkoutQuote.create.mock.calls[0][0].data.currency).toBe('MRU');
      });
    });

    it('refuses a customer whose WhatsApp number is not verified yet', async () => {
      prisma.user.findFirstOrThrow.mockResolvedValueOnce({ id: 'u1', defaultCurrency: 'USD', phoneVerifiedAt: null });
      await expect(service.create('u1', dto())).rejects.toMatchObject({
        response: { error: 'PHONE_NOT_VERIFIED' },
      });
      expect(pricing.assertSupported).not.toHaveBeenCalled();
    });

    it('freezes totals and builds the quote from priced items', async () => {
      const res = await service.create('u1', dto());

      expect(pricing.assertSupported).toHaveBeenCalledWith('USD');
      const data = tx.checkoutQuote.create.mock.calls[0][0].data;
      expect(data.subtotal.toString()).toBe('20'); // 10 * 2
      expect(data.total.toString()).toBe('20');
      expect(data.discount.toString()).toBe('0');
      expect(data.totalCostBase.toString()).toBe('4'); // costPrice 2 * qty 2
      expect(data.currency).toBe('USD');
      expect(data.fxRate.toString()).toBe('1');
      expect(data.totalBase.toString()).toBe('20');
      expect(data.quoteNumber).toBe('Q-0001');
      expect(res.secondsRemaining).toBeGreaterThan(0);
      expect(res.isExpired).toBe(false);
    });

    it('falls back to the user default currency when none is supplied', async () => {
      await service.create('u1', dto({ currency: undefined }));
      expect(pricing.assertSupported).toHaveBeenCalledWith('USD');
    });

    it('honours an explicit currency over the user default', async () => {
      pricing.getRate.mockResolvedValue({ rate: D(2), id: 'fx2' });
      await service.create('u1', dto({ currency: 'EUR' }));
      expect(pricing.assertSupported).toHaveBeenCalledWith('EUR');
      // totalBase = total / rate = 20 / 2
      expect(tx.checkoutQuote.create.mock.calls[0][0].data.totalBase.toString()).toBe('10');
    });

    it('masks sensitive input values in the presented quote', async () => {
      const res = await service.create('u1', dto());
      const inputs = res.items![0].inputs!;
      expect(inputs.find((i: any) => i.fieldKey === 'pin')!.value).toBe('••••');
      expect(inputs.find((i: any) => i.fieldKey === 'player')!.value).toBe('ABC');
    });

    it('applies a PERCENT coupon discount', async () => {
      prisma.coupon.findUnique.mockResolvedValue({
        id: 'c1', code: 'SAVE10', isActive: true, startsAt: null, expiresAt: null,
        maxUses: null, usedCount: 0, maxUsesPerUser: null, minOrderTotal: null,
        discountType: 'PERCENT', discountValue: D(10), maxDiscount: null, currency: null,
      });

      await service.create('u1', dto({ couponCode: 'save10' }));

      const data = tx.checkoutQuote.create.mock.calls[0][0].data;
      expect(data.discount.toString()).toBe('2'); // 20 * 10%
      expect(data.total.toString()).toBe('18');
      expect(data.couponId).toBe('c1');
      expect(prisma.coupon.findUnique).toHaveBeenCalledWith({ where: { code: 'SAVE10' } });
    });

    it('caps a PERCENT discount at the coupon maxDiscount', async () => {
      prisma.coupon.findUnique.mockResolvedValue({
        id: 'c1', isActive: true, startsAt: null, expiresAt: null,
        maxUses: null, usedCount: 0, maxUsesPerUser: null, minOrderTotal: null,
        discountType: 'PERCENT', discountValue: D(50), maxDiscount: D(3), currency: null,
      });

      await service.create('u1', dto({ couponCode: 'HALF' }));
      // 20 * 50% = 10, capped to 3
      expect(tx.checkoutQuote.create.mock.calls[0][0].data.discount.toString()).toBe('3');
    });

    it('applies a FIXED coupon converted from the base currency', async () => {
      pricing.convert.mockResolvedValue({ amount: D(5) });
      prisma.coupon.findUnique.mockResolvedValue({
        id: 'c1', isActive: true, startsAt: null, expiresAt: null,
        maxUses: null, usedCount: 0, maxUsesPerUser: null, minOrderTotal: null,
        discountType: 'FIXED', discountValue: D(5), maxDiscount: null, currency: null,
      });

      await service.create('u1', dto({ currency: 'EUR', couponCode: 'FIVE' }));
      // convertFrom routes base -> EUR through pricing.convert
      expect(pricing.convert).toHaveBeenCalled();
      expect(tx.checkoutQuote.create.mock.calls[0][0].data.discount.toString()).toBe('5');
    });

    it('never lets a discount exceed the subtotal', async () => {
      prisma.coupon.findUnique.mockResolvedValue({
        id: 'c1', isActive: true, startsAt: null, expiresAt: null,
        maxUses: null, usedCount: 0, maxUsesPerUser: null, minOrderTotal: null,
        discountType: 'FIXED', discountValue: D(999), maxDiscount: null, currency: null,
      });
      pricing.convert.mockResolvedValue({ amount: D(999) });

      await service.create('u1', dto({ currency: 'EUR', couponCode: 'BIG' }));
      // subtotal 20, cost 4: the coupon stops at the margin (16), so the total never falls below cost
      expect(tx.checkoutQuote.create.mock.calls[0][0].data.discount.toString()).toBe('16');
    });

    it('a coupon never sells below cost, in the quote currency too', async () => {
      prisma.coupon.findUnique.mockResolvedValue({
        id: 'c1', isActive: true, startsAt: null, expiresAt: null,
        maxUses: null, usedCount: 0, maxUsesPerUser: null, minOrderTotal: null,
        discountType: 'PERCENT', discountValue: D(10), maxDiscount: null, currency: null,
      });
      // sells 10 a unit; costs 9.5 a unit (base) → margin 1 for two units
      prisma.product.findFirst.mockResolvedValue(makeProduct({ costPrice: D(9.5) }));
      await service.create('u1', dto({ couponCode: 'WELCOME10' }));
      let data = tx.checkoutQuote.create.mock.calls[0][0].data;
      expect(data.discount.toString()).toBe('1'); // 10% would be 2
      expect(data.total.toString()).toBe('19');

      // in MRU at 40 per USD: subtotal 800, cost 9.5 × 2 × 40 = 760 → at most 40 off
      pricing.priceProduct.mockResolvedValue({ amount: D(400), baseAmount: D(10) });
      pricing.getRate.mockResolvedValue({ rate: D(40), id: 'fx-mru' });
      await service.create('u1', dto({ currency: 'MRU', couponCode: 'WELCOME10' }));
      data = tx.checkoutQuote.create.mock.calls[1][0].data;
      expect(data.discount.toString()).toBe('40');
      expect(data.total.toString()).toBe('760');
    });

    it('refuses a coupon on products that leave no margin, instead of using it up for nothing', async () => {
      prisma.coupon.findUnique.mockResolvedValue({
        id: 'c1', isActive: true, startsAt: null, expiresAt: null,
        maxUses: null, usedCount: 0, maxUsesPerUser: null, minOrderTotal: null,
        discountType: 'PERCENT', discountValue: D(10), maxDiscount: null, currency: null,
      });
      prisma.product.findFirst.mockResolvedValue(makeProduct({ costPrice: D(10) }));
      await expect(service.create('u1', dto({ couponCode: 'WELCOME10' }))).rejects.toMatchObject({
        response: { error: 'COUPON_NO_MARGIN' },
      });
      expect(tx.checkoutQuote.create).not.toHaveBeenCalled();
    });

    it('prefers the live provider cost over the catalog cost', async () => {
      prisma.product.findFirst.mockResolvedValue(
        makeProduct({
          delivery: DeliveryMode.AUTO_PROVIDER,
          providers: [{ providerId: 'prov1', providerCost: D(7) }],
        }),
      );

      await service.create('u1', dto());
      const data = tx.checkoutQuote.create.mock.calls[0][0].data;
      // totalCostBase = providerCost 7 * qty 2
      expect(data.totalCostBase.toString()).toBe('14');
      expect(data.items.create[0].plannedProviderId).toBe('prov1');
    });

    it('rejects an unavailable product, naming it so the store can drop it from the cart', async () => {
      prisma.product.findFirst.mockResolvedValue(null);
      await expect(service.create('u1', dto())).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.create('u1', dto())).rejects.toMatchObject({
        response: { error: 'PRODUCT_UNAVAILABLE', productId: 'p1', productNameAr: null },
      });
    });

    it('refuses a direct top-up whose game asks for no account field (nobody would know where to deliver)', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ sku: 'BF-TU-ABC', game: { inputSchema: [] }, nameAr: 'شحن MU' }));
      await expect(service.create('u1', dto())).rejects.toMatchObject({
        response: { error: 'PRODUCT_UNAVAILABLE', productId: 'p1' },
      });
      expect(tx.checkoutQuote.create).not.toHaveBeenCalled();
    });

    it('names the product and the reason for every item problem', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ maxPerOrder: 1, nameAr: 'ببجي 60' }));
      await expect(service.create('u1', dto())).rejects.toMatchObject({
        response: { error: 'MAX_PER_ORDER', max: 1, productId: 'p1', productNameAr: 'ببجي 60' },
      });

      prisma.product.findFirst.mockResolvedValue(makeProduct({ delivery: DeliveryMode.MANUAL, stockQty: 1, nameAr: 'ببجي 60' }));
      await expect(service.create('u1', dto())).rejects.toMatchObject({
        response: { error: 'OUT_OF_STOCK', available: 1, productId: 'p1', productNameAr: 'ببجي 60' },
      });

      prisma.product.findFirst.mockResolvedValue(
        makeProduct({ nameAr: 'ببجي 60', game: { inputSchema: [{ key: 'player', labelEn: 'Player', labelAr: 'معرّف اللاعب', required: true }] } }),
      );
      await expect(service.create('u1', dto({ items: [{ productId: 'p1', quantity: 1, inputs: [] }] }))).rejects.toMatchObject({
        response: { error: 'INPUT_MISSING', field: 'player', fieldLabelAr: 'معرّف اللاعب', productId: 'p1', productNameAr: 'ببجي 60' },
      });
    });

    it('lets errors that are not about the item through untouched', async () => {
      prisma.product.findFirst.mockRejectedValue(new Error('db down'));
      await expect(service.create('u1', dto())).rejects.toThrow('db down');
    });

    it('rejects a quantity above maxPerOrder', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ maxPerOrder: 1 }));
      await expect(service.create('u1', dto())).rejects.toThrow(/maximum 1 per order/);
    });
  });

  describe('assertAvailable (via create)', () => {
    it('rejects when CODE_POOL stock is insufficient', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ delivery: DeliveryMode.CODE_POOL }));
      prisma.productCode.count.mockResolvedValue(1); // need 2
      await expect(service.create('u1', dto())).rejects.toThrow(/Not enough stock/);
    });

    it('passes when CODE_POOL stock is sufficient', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ delivery: DeliveryMode.CODE_POOL }));
      prisma.productCode.count.mockResolvedValue(5);
      await expect(service.create('u1', dto())).resolves.toBeDefined();
    });

    it('rejects when no healthy AUTO_PROVIDER exists', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ delivery: DeliveryMode.AUTO_PROVIDER }));
      prisma.productProvider.count.mockResolvedValue(0);
      await expect(service.create('u1', dto())).rejects.toThrow(/temporarily unavailable/);
    });

    it('rejects a MANUAL product with a tracked stockQty below demand', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ delivery: DeliveryMode.MANUAL, stockQty: 1 }));
      await expect(service.create('u1', dto())).rejects.toThrow(/Not enough stock/);
    });

    it('refuses a MANUAL product with no supplier, no code stock and no self-delivery, naming it', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ nameAr: 'نتفليكس 25' }));
      prisma.productProvider.groupBy.mockResolvedValue([]);
      await expect(service.create('u1', dto())).rejects.toMatchObject({
        response: { error: 'PRODUCT_UNAVAILABLE', productId: 'p1', productNameAr: 'نتفليكس 25' },
      });
      expect(tx.checkoutQuote.create).not.toHaveBeenCalled();
      // the supplier link counts whatever its automatic-delivery switch says, if the supplier is active
      expect(prisma.productProvider.groupBy.mock.calls[0][0].where).toEqual({
        productId: { in: ['p1'] }, provider: { isActive: true },
      });
    });

    it('accepts a MANUAL product the owner delivers from code stock or by hand', async () => {
      prisma.productProvider.groupBy.mockResolvedValue([]);
      prisma.productCode.groupBy.mockResolvedValue([{ productId: 'p1', _count: { _all: 1 } }]);
      await expect(service.create('u1', dto())).resolves.toBeDefined();

      prisma.productCode.groupBy.mockResolvedValue([]);
      prisma.product.findFirst.mockResolvedValue(makeProduct({ selfDelivery: true }));
      await expect(service.create('u1', dto())).resolves.toBeDefined();
    });
  });

  describe('validateInputs (via create)', () => {
    const withGame = (schema: any) =>
      makeProduct({ game: { inputSchema: schema } });

    it('encrypts sensitive fields and stores plain ones', async () => {
      prisma.product.findFirst.mockResolvedValue(
        withGame([
          { key: 'player', labelEn: 'Player', required: true },
          { key: 'pin', labelEn: 'PIN', required: false, sensitive: true },
        ]),
      );

      await service.create('u1', dto({
        items: [{ productId: 'p1', quantity: 1, inputs: [
          { key: 'player', value: 'PLAYER1' },
          { key: 'pin', value: '9999' },
        ] }],
      }));

      const created = tx.checkoutQuote.create.mock.calls[0][0].data.items.create[0].inputs.create;
      expect(crypto.encrypt).toHaveBeenCalledWith('9999');
      expect(created.find((i: any) => i.fieldKey === 'pin').value).toBe('enc:9999');
      expect(created.find((i: any) => i.fieldKey === 'player').value).toBe('PLAYER1');
    });

    it('refuses any product whose game asks for a password or a login code (owner rule), with a generic reason', async () => {
      prisma.product.findFirst.mockResolvedValue(withGame([
        { key: 'email', labelEn: 'Email', type: 'email', required: true },
        { key: 'password', labelEn: 'Password', type: 'password', required: true },
        { key: 'login_consent', labelEn: 'Consent', type: 'consent', required: true, options: [{ value: 'yes' }] },
      ]));
      const inputs = [{ key: 'email', value: 'me@x.io' }, { key: 'password', value: 'pw123456' }, { key: 'login_consent', value: 'yes' }];
      await expect(service.create('u1', dto({ items: [{ productId: 'p1', quantity: 1, inputs }] })))
        .rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE', message: 'Product p1 is unavailable' }) });
      prisma.product.findFirst.mockResolvedValue(withGame([{ key: 'otp', labelEn: 'Login code', required: true }]));
      await expect(service.create('u1', dto({ items: [{ productId: 'p1', quantity: 1, inputs: [{ key: 'otp', value: '123456' }] }] })))
        .rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });
      expect(crypto.encrypt).not.toHaveBeenCalled();
      expect(tx.checkoutQuote.create).not.toHaveBeenCalled();
    });

    it('always encrypts a login email (consent schema), even without the sensitive flag', async () => {
      prisma.product.findFirst.mockResolvedValue(
        withGame([
          { key: 'email', labelEn: 'Email', type: 'email', required: true },
          { key: 'login_consent', labelEn: 'Consent', type: 'consent', required: true, options: [{ value: 'yes' }] },
        ]),
      );
      await service.create('u1', dto({
        items: [{ productId: 'p1', quantity: 1, inputs: [{ key: 'email', value: 'me@x.io' }, { key: 'login_consent', value: 'yes' }] }],
      }));
      const created = tx.checkoutQuote.create.mock.calls[0][0].data.items.create[0].inputs.create;
      expect(created.find((i: any) => i.fieldKey === 'email')).toMatchObject({ value: 'enc:me@x.io', isSensitive: true });
      expect(created.find((i: any) => i.fieldKey === 'login_consent')).toMatchObject({ value: 'yes', isSensitive: false });
    });

    it('refuses a login top-up without the consent tick', async () => {
      prisma.product.findFirst.mockResolvedValue(withGame([
        { key: 'email', labelEn: 'Email', type: 'email', required: true },
        { key: 'login_consent', labelEn: 'Consent', type: 'consent', required: true, options: [{ value: 'yes' }] },
      ]));
      await expect(service.create('u1', dto({ items: [{ productId: 'p1', quantity: 1, inputs: [{ key: 'email', value: 'me@x.io' }] }] })))
        .rejects.toThrow(/Missing required field: Consent/);
      await expect(service.create('u1', dto({ items: [{ productId: 'p1', quantity: 1, inputs: [{ key: 'email', value: 'me@x.io' }, { key: 'login_consent', value: 'no' }] }] })))
        .rejects.toThrow(/Choose one of the options for Consent/);
    });

    it('a subscription email the owner delivers to by hand stays readable (no login fields)', async () => {
      prisma.product.findFirst.mockResolvedValue(withGame([{ key: 'email', labelEn: 'Email', type: 'email', required: true }]));
      await service.create('u1', dto({ items: [{ productId: 'p1', quantity: 1, inputs: [{ key: 'email', value: 'me@x.io' }] }] }));
      const created = tx.checkoutQuote.create.mock.calls[0][0].data.items.create[0].inputs.create;
      expect(created[0]).toMatchObject({ value: 'me@x.io', isSensitive: false });
    });

    it('rejects a missing required field', async () => {
      prisma.product.findFirst.mockResolvedValue(
        withGame([{ key: 'player', labelEn: 'Player', required: true }]),
      );
      await expect(
        service.create('u1', dto({ items: [{ productId: 'p1', quantity: 1, inputs: [] }] })),
      ).rejects.toThrow(/Missing required field: Player/);
    });

    it('rejects a value that fails the field regex', async () => {
      prisma.product.findFirst.mockResolvedValue(
        withGame([{ key: 'player', labelEn: 'Player', required: true, regex: '^[0-9]+$' }]),
      );
      await expect(
        service.create('u1', dto({ items: [{ productId: 'p1', quantity: 1, inputs: [{ key: 'player', value: 'abc' }] }] })),
      ).rejects.toThrow(/Invalid format for Player/);
    });

    it('accepts only a listed option for a choice field', async () => {
      const network = { key: 'network', labelEn: 'Network', required: true, options: [{ value: 'bep20' }, { value: 'binance_uid' }] };
      prisma.product.findFirst.mockResolvedValue(withGame([network]));
      await expect(
        service.create('u1', dto({ items: [{ productId: 'p1', quantity: 1, inputs: [{ key: 'network', value: 'erc20' }] }] })),
      ).rejects.toThrow(/Choose one of the options for Network/);
    });
  });

  describe('resolveCoupon (via create)', () => {
    const baseCoupon = (over: Partial<any> = {}) => ({
      id: 'c1', isActive: true, startsAt: null, expiresAt: null,
      maxUses: null, usedCount: 0, maxUsesPerUser: null, minOrderTotal: null,
      discountType: 'PERCENT', discountValue: D(0), maxDiscount: null, currency: null,
      ...over,
    });

    it('rejects an unknown or inactive coupon', async () => {
      prisma.coupon.findUnique.mockResolvedValue(null);
      await expect(service.create('u1', dto({ couponCode: 'NOPE' }))).rejects.toThrow(/Invalid coupon/);

      prisma.coupon.findUnique.mockResolvedValue(baseCoupon({ isActive: false }));
      await expect(service.create('u1', dto({ couponCode: 'OFF' }))).rejects.toThrow(/Invalid coupon/);
    });

    it('rejects a coupon that has not started yet', async () => {
      prisma.coupon.findUnique.mockResolvedValue(baseCoupon({ startsAt: new Date(Date.now() + 60_000) }));
      await expect(service.create('u1', dto({ couponCode: 'SOON' }))).rejects.toThrow(/not active yet/);
    });

    it('rejects an expired coupon', async () => {
      prisma.coupon.findUnique.mockResolvedValue(baseCoupon({ expiresAt: new Date(Date.now() - 60_000) }));
      await expect(service.create('u1', dto({ couponCode: 'OLD' }))).rejects.toThrow(/has expired/);
    });

    it('rejects a fully redeemed coupon', async () => {
      prisma.coupon.findUnique.mockResolvedValue(baseCoupon({ maxUses: 5, usedCount: 5 }));
      await expect(service.create('u1', dto({ couponCode: 'GONE' }))).rejects.toThrow(/fully redeemed/);
    });

    it('rejects when the per-user limit is reached', async () => {
      prisma.coupon.findUnique.mockResolvedValue(baseCoupon({ maxUsesPerUser: 1 }));
      prisma.order.count.mockResolvedValue(1);
      await expect(service.create('u1', dto({ couponCode: 'ONCE' }))).rejects.toThrow(/already used this coupon/);
    });

    it('rejects when subtotal is below the minimum order total', async () => {
      prisma.coupon.findUnique.mockResolvedValue(baseCoupon({ minOrderTotal: D(100) }));
      pricing.convert.mockResolvedValue({ amount: D(100) }); // threshold 100 > subtotal 20
      await expect(service.create('u1', dto({ couponCode: 'MIN' }))).rejects.toThrow(/Minimum order total/);
    });
  });

  describe('supplier price check before accepting the order (SUPPLY_CHECK)', () => {
    let supply: { assertFeasible: jest.Mock };
    beforeEach(() => {
      supply = { assertFeasible: jest.fn().mockResolvedValue(undefined) };
      service = new QuotesService(prisma, pricing, crypto, reference, supply);
    });

    it('passes every priced line with its delivery mode and the FX rate (the purchase-guard inputs)', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ delivery: DeliveryMode.AUTO_PROVIDER }));
      pricing.getRate.mockResolvedValue({ rate: D(40), id: 'fx1' });
      await service.create('u1', dto());
      const [lines, ctx] = supply.assertFeasible.mock.calls[0];
      expect(lines).toEqual([
        expect.objectContaining({ productId: 'p1', productNameAr: 'منتج', delivery: DeliveryMode.AUTO_PROVIDER, quantity: 2 }),
      ]);
      expect(lines[0].unitPrice.toString()).toBe('10');
      expect(ctx.fxRate.toString()).toBe('40');
      // no coupon share: the purchase guard ignores it too; a retail quote has no wholesale cap terms
      expect(ctx).toEqual({ fxRate: ctx.fxRate, fxMarkup: null, wholesaleMinMarginPercent: null });
      // the check runs before anything is stored
      expect(supply.assertFeasible.mock.invocationCallOrder[0]).toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]);
    });

    it('a coupon that takes the whole margin (owner rule) does not make the order unsellable', async () => {
      // 10 $ a unit, supplier cost 9.09 $ now; a 15 % coupon capped at the margin (0.91 × 2)
      prisma.product.findFirst.mockResolvedValue(makeProduct({
        delivery: DeliveryMode.AUTO_PROVIDER, costPrice: D(9.09), providers: [{ providerId: 'gd', providerCost: D(9.09) }],
      }));
      prisma.coupon.findUnique.mockResolvedValue({
        id: 'c1', isActive: true, startsAt: null, expiresAt: null,
        maxUses: null, usedCount: 0, maxUsesPerUser: null, minOrderTotal: null,
        discountType: 'PERCENT', discountValue: D(15), maxDiscount: null, currency: null,
      });
      const live = { quoteMany: jest.fn().mockResolvedValue([{ ok: true, cost: 9.09, currency: 'USD' }]) };
      const registry = { candidatesFor: jest.fn().mockResolvedValue([{ providerId: 'gd', providerSku: '101', providerCost: '9.09', provider: { code: 'gamesdrop' } }]) };
      const notify = jest.fn();
      const real = new SupplyFeasibilityService(registry as any, live as any, { notify } as any);
      service = new QuotesService(prisma, pricing, crypto, reference, real);

      await service.create('u1', dto({ couponCode: 'SAVE15' }));
      const data = tx.checkoutQuote.create.mock.calls[0][0].data;
      expect(data.discount.toString()).toBe('1.82'); // the whole margin
      expect(notify).not.toHaveBeenCalled();
      expect(live.quoteMany).toHaveBeenCalledTimes(1);
    });

    it('التسليم المؤجَّل: السطر الذي لا يكفي له رصيد أي مورّد يُجمَّد «مؤجَّلًا» في العرض', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ delivery: DeliveryMode.AUTO_PROVIDER }));
      supply.assertFeasible.mockResolvedValue({ deferred: [true] });
      await service.create('u1', dto());
      const items = tx.checkoutQuote.create.mock.calls[0][0].data.items.create;
      expect(items[0].deferred).toBe(true);
    });

    it('بلا تأجيل: deferred = false', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ delivery: DeliveryMode.AUTO_PROVIDER }));
      await service.create('u1', dto());
      expect(tx.checkoutQuote.create.mock.calls[0][0].data.items.create[0].deferred).toBe(false);
    });

    it('a refusal (no supplier sells it at this price) stops the quote: nothing is stored', async () => {
      supply.assertFeasible.mockRejectedValue(new BadRequestException({ error: 'NO_SUPPLIER_AT_PRICE', productId: 'p1' }));
      await expect(service.create('u1', dto())).rejects.toMatchObject({ response: { error: 'NO_SUPPLIER_AT_PRICE', productId: 'p1' } });
      expect(tx.checkoutQuote.create).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('throws when the quote is missing', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(null);
      await expect(service.findOne('q1', 'u1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects access to another account’s quote', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuoteRow({ userId: 'other' }));
      await expect(service.findOne('q1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lazily expires an active-but-stale quote on read', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(
        makeQuoteRow({ status: QuoteStatus.ACTIVE, expiresAt: new Date(Date.now() - 1000) }),
      );
      const res = await service.findOne('q1', 'u1');
      expect(prisma.checkoutQuote.update).toHaveBeenCalledWith({
        where: { id: 'q1' }, data: { status: QuoteStatus.EXPIRED },
      });
      expect(res.status).toBe(QuoteStatus.EXPIRED);
      expect(res.isExpired).toBe(true);
    });

    it('returns a live quote without touching it', async () => {
      prisma.checkoutQuote.findUnique.mockResolvedValue(makeQuoteRow());
      const res = await service.findOne('q1', 'u1');
      expect(prisma.checkoutQuote.update).not.toHaveBeenCalled();
      expect(res.isExpired).toBe(false);
      expect(res.secondsRemaining).toBeGreaterThan(0);
    });
  });

  describe('expireStale', () => {
    it('returns 0 without a write when nothing is stale', async () => {
      prisma.checkoutQuote.findMany.mockResolvedValue([]);
      const count = await service.expireStale();
      expect(count).toBe(0);
      expect(prisma.checkoutQuote.updateMany).not.toHaveBeenCalled();
    });

    it('bulk-expires the stale batch and returns the updated count', async () => {
      prisma.checkoutQuote.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
      prisma.checkoutQuote.updateMany.mockResolvedValue({ count: 2 });
      const count = await service.expireStale(10);
      expect(prisma.checkoutQuote.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['a', 'b'] }, status: QuoteStatus.ACTIVE },
        data: { status: QuoteStatus.EXPIRED },
      });
      expect(count).toBe(2);
    });
  });

  describe('سعر الجملة للمندوب', () => {
    let wholesale: WholesaleService;
    let prismaW: any;
    const setting = (enabled: boolean) => ({ value: { enabled, marginPercent: 5, minMarginPercent: 1 } });
    const agentRow = { id: 'ag1', isActive: true, wholesaleEnabled: true, wholesaleMarginPercent: null };

    beforeEach(() => {
      // التكلفة 10 (رابط مورّد) وسعر الزبون 12
      prisma.product.findFirst.mockResolvedValue(makeProduct({ costPrice: D(10), providers: [{ providerId: 'pv1', providerCost: D(10) }] }));
      pricing.priceProduct.mockResolvedValue({ amount: D(12), baseAmount: D(12) });
      pricing.pricingContext = jest.fn().mockResolvedValue({ currency: { decimals: 2, roundingMode: 'HALF_UP', roundingStep: null }, rate: D(1), fxRateId: null, markup: D(1) });
      prismaW = {
        systemSetting: { findUnique: jest.fn().mockResolvedValue(setting(true)) },
        agent: { findUnique: jest.fn().mockResolvedValue(agentRow) },
        // روابط المورّدين النشطة: التكلفة أغلاها
        productProvider: { findMany: jest.fn().mockResolvedValue([{ providerCost: D(10) }]) },
      };
      wholesale = new WholesaleService(prismaW, pricing, { record: jest.fn() } as any);
      service = new QuotesService(prisma, pricing, crypto, reference, undefined, undefined, wholesale);
    });

    it('an agent gets the wholesale price, frozen on the quote with the retail price kept for reports', async () => {
      await service.create('u1', dto());
      const data = tx.checkoutQuote.create.mock.calls[0][0].data;
      expect(data.priceTier).toBe('WHOLESALE');
      const item = data.items.create[0];
      expect(item.unitPrice.toString()).toBe('10.5');
      expect(item.listUnitPrice.toString()).toBe('12');
      expect(item.lineTotal.toString()).toBe('21');
      expect(data.total.toString()).toBe('21');
      expect(data.totalCostBase.toString()).toBe('20');
      // حدّ الشراء في المحرّك يُجمَّد مع العرض
      expect(data.fxMarkup.toString()).toBe('1');
      expect(data.wholesaleMinMarginPercent.toString()).toBe('1');
      // unitPriceBase بسعر الصرف نفسه الذي يُحسب به totalBase
      expect(item.unitPriceBase.toString()).toBe('10.5');
      expect(data.totalBase.toString()).toBe('21');
    });

    it('the floor and the target use the dearest ACTIVE link, not only the planned one', async () => {
      prismaW.productProvider.findMany.mockResolvedValue([{ providerCost: D(10) }, { providerCost: D(11) }]);
      await service.create('u1', dto());
      expect(tx.checkoutQuote.create.mock.calls[0][0].data.items.create[0].unitPrice.toString()).toBe('11.55');
      expect(prismaW.productProvider.findMany.mock.calls[0][0].where).toEqual({ productId: 'p1', isActive: true, provider: { isActive: true } });
    });

    it('no line actually cheaper → a normal RETAIL quote (all payment methods, coupon allowed)', async () => {
      // أغلى رابط 11.9: الأرضية 12.019 ≥ سعر الزبون 12 → يبقى سعر الزبون
      prismaW.productProvider.findMany.mockResolvedValue([{ providerCost: D('11.9') }]);
      prisma.coupon.findUnique.mockResolvedValue({
        id: 'c1', code: 'SAVE10', isActive: true, discountType: 'PERCENT', discountValue: D(1), maxUses: null, usedCount: 0,
        maxUsesPerUser: null, minOrderTotal: null, maxDiscount: null, currency: null, startsAt: null, expiresAt: null,
      });
      await service.create('u1', dto({ couponCode: 'SAVE10' }));
      const data = tx.checkoutQuote.create.mock.calls[0][0].data;
      expect(data.priceTier).toBe('RETAIL');
      expect(data.items.create[0].listUnitPrice).toBeNull();
      expect(data.fxMarkup).toBeNull();
      expect(data.wholesaleMinMarginPercent).toBeNull();
      expect(data.couponId).toBe('c1');
    });

    it('the quote returned to the buyer carries no cost and no supplier routing', async () => {
      tx.checkoutQuote.create.mockResolvedValue(makeQuoteRow({
        totalCostBase: D(20), ipAddress: '1.2.3.4', fxRateId: 'fx1', couponId: 'c9', fxMarkup: D(1), wholesaleMinMarginPercent: D(1),
        items: [{ id: 'qi1', unitPrice: D('10.5'), unitCostBase: D(10), plannedProviderId: 'pv1', inputs: [] }],
      }));
      const res: any = await service.create('u1', dto());
      expect(res.totalCostBase).toBeUndefined();
      expect(res.items[0].unitCostBase).toBeUndefined();
      expect(res.items[0].plannedProviderId).toBeUndefined();
      expect(res.items[0].unitPrice.toString()).toBe('10.5');
      // الردّ المسلسَل كما يصل إلى المتصفح
      const wire = JSON.stringify(res);
      for (const k of ['unitCostBase', 'plannedProviderId', 'totalCostBase', 'ipAddress', 'fxRateId', 'couponId', 'fxMarkup', 'wholesaleMinMarginPercent']) {
        expect(wire).not.toContain(`"${k}"`);
      }
    });

    it('a customer (not an agent) gets the retail price for the same product', async () => {
      prismaW.agent.findUnique.mockResolvedValue(null);
      await service.create('u1', dto());
      const data = tx.checkoutQuote.create.mock.calls[0][0].data;
      expect(data.priceTier).toBe('RETAIL');
      expect(data.items.create[0].unitPrice.toString()).toBe('12');
      expect(data.items.create[0].listUnitPrice).toBeNull();
    });

    it('setting off, or the agent switch off → retail', async () => {
      prismaW.systemSetting.findUnique.mockResolvedValue(setting(false));
      await service.create('u1', dto());
      expect(tx.checkoutQuote.create.mock.calls[0][0].data.priceTier).toBe('RETAIL');

      const fresh = new WholesaleService({ ...prismaW, systemSetting: { findUnique: jest.fn().mockResolvedValue(setting(true)) }, agent: { findUnique: jest.fn().mockResolvedValue({ ...agentRow, wholesaleEnabled: false }) } } as any, pricing, {} as any);
      await new QuotesService(prisma, pricing, crypto, reference, undefined, undefined, fresh).create('u1', dto());
      expect(tx.checkoutQuote.create.mock.calls[1][0].data.priceTier).toBe('RETAIL');
      expect(tx.checkoutQuote.create.mock.calls[1][0].data.items.create[0].unitPrice.toString()).toBe('12');
    });

    it('refuses a coupon on a wholesale quote', async () => {
      await expect(service.create('u1', dto({ couponCode: 'SAVE10' }))).rejects.toMatchObject({
        response: { error: 'COUPON_NOT_FOR_WHOLESALE' },
      });
      expect(prisma.coupon.findUnique).not.toHaveBeenCalled();
      expect(tx.checkoutQuote.create).not.toHaveBeenCalled();
    });

    it('the supplier check gets the wholesale unit price (same purchase cap as the engine)', async () => {
      const supply = { assertFeasible: jest.fn().mockResolvedValue(undefined) };
      await new QuotesService(prisma, pricing, crypto, reference, supply as any, undefined, wholesale).create('u1', dto());
      expect(supply.assertFeasible.mock.calls[0][0][0].unitPrice.toString()).toBe('10.5');
      expect(supply.assertFeasible.mock.calls[0][1]).toMatchObject({ fxMarkup: D(1), wholesaleMinMarginPercent: D(1) });
    });

    it('unknown cost → the agent pays retail', async () => {
      prisma.product.findFirst.mockResolvedValue(makeProduct({ costPrice: D(0), providers: [] }));
      prismaW.productProvider.findMany.mockResolvedValue([]);
      await service.create('u1', dto());
      const item = tx.checkoutQuote.create.mock.calls[0][0].data.items.create[0];
      expect(item.unitPrice.toString()).toBe('12');
    });
  });
});
