import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import nock from 'nock';
import { randomUUID } from 'crypto';

import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { LiveQuoteService } from '../../src/modules/providers/live-quote.service';
import { resetDeferredGate } from '../../src/modules/catalog/deferred';
import { DeferredSettingsService } from '../../src/modules/catalog/deferred-settings.service';

const GD = 'https://partner.gamesdrop.test';
const RL_AUTH = 'https://auth.reloadly.com';
const RL = 'https://topups.reloadly.com';

/**
 * قاعدة المالك عبر HTTP كاملًا: قبل قبول الطلب تُقارن أسعار المورّدين الآن، فيُرفض قبل الدفع منتج
 * لا يبيعه أي مورّد بأقل مما سيدفعه الزبون (مع إشعار للمالك)، ولا يُرفض حين لا يجيب المورّد. وعند
 * التسليم يُشترى من الأرخص الآن وتُحفظ المقارنة مع الشراء. المورّدون موقوفون عند حدود HTTP (nock).
 */
const FUNDED = () => ({ balance: 1000, balanceCurrency: 'USD', balanceAt: new Date() });

describe('Supplier price comparison before accepting and at purchase (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let live: LiveQuoteService;
  let engine: ProviderEngine;
  let token: string;
  let userId: string;
  let productId: string;
  let gamesdropId: string;
  let reloadlyId: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: () => Promise.resolve({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    prisma = app.get(PrismaService);
    live = app.get(LiveQuoteService);
    engine = app.get(ProviderEngine);
    const crypto = app.get(CryptoService);

    await prisma.currency.upsert({
      where: { code: 'USD' }, update: {},
      create: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true },
    });
    for (const name of ['customer', 'super_admin']) {
      await prisma.role.upsert({ where: { name }, update: {}, create: { name, isSystem: true } });
    }
    const category = await prisma.category.create({ data: { slug: `lq-${Date.now()}`, nameAr: 'بطاقات', nameEn: 'Cards' } });
    productId = (await prisma.product.create({
      data: {
        sku: `LQ-${Date.now()}`, type: 'GIFT_CARD', delivery: 'AUTO_PROVIDER', nameAr: 'بطاقة مقارنة', nameEn: 'Compared card',
        costPrice: 8, sellPrice: 10, currency: 'USD', categoryId: category.id,
      },
    })).id;
    const provider = (code: string, baseUrl: string, extraConfig: object) =>
      prisma.provider.upsert({
        where: { code },
        // رصيد مقروء يكفي (شرط البيع دائمًا: supplier-balance.ts)؛ هذه الاختبارات عن مقارنة الأسعار
        update: { baseUrl, apiKeyEnc: crypto.encrypt(`${code}-key`), apiSecretEnc: crypto.encrypt(`${code}-secret`), extraConfig, isActive: true, isHealthy: true, ...FUNDED() },
        create: {
          code, name: code, baseUrl, apiKeyEnc: crypto.encrypt(`${code}-key`), apiSecretEnc: crypto.encrypt(`${code}-secret`),
          extraConfig, isActive: true, isHealthy: true, timeoutMs: 3000, ...FUNDED(),
        },
      });
    gamesdropId = (await provider('gamesdrop', GD, { countryCode: 'MR' })).id;
    reloadlyId = (await provider('reloadly', RL, {})).id;
    await prisma.productProvider.create({ data: { productId, providerId: gamesdropId, providerSku: '101', providerCost: 9, priority: 0 } });

    const phone = `+2223${String(Date.now()).slice(-7)}`;
    const res = await http().post('/auth/phone/start').send({ phone, fullName: 'زبون المقارنة' }).expect(200);
    token = res.body.accessToken;
    userId = (await prisma.user.update({ where: { phone }, data: { phoneVerifiedAt: new Date() } })).id;
  });

  afterAll(async () => {
    nock.cleanAll();
    await app.close();
  });

  beforeEach(() => live.clear());
  afterEach(() => nock.cleanAll());

  const http = () => request(app.getHttpServer());
  const quote = () =>
    http().post('/checkout/quotes').set('authorization', `Bearer ${token}`).send({ items: [{ productId, quantity: 1 }], currency: 'USD' });
  const findOne = (body: object, status = 200) =>
    nock(GD).post('/api/v1/offers/find-one').reply(status, { offerId: 101, currency: 'USD', canFulfillQuantity: true, countryCompatibility: 'allowed', isRequiredGameUserId: false, ...body });

  it('refuses before payment when every supplier asks more than the customer pays, and tells the owner', async () => {
    findOne({ price: 12 });
    const before = await prisma.checkoutQuote.count({ where: { userId } });

    const res = await quote().expect(400);
    expect(res.body).toMatchObject({
      error: 'NO_SUPPLIER_AT_PRICE', productId, productNameAr: 'بطاقة مقارنة', message: 'هذا المنتج غير متوفر الآن بهذا السعر، جرّب لاحقًا',
    });
    expect(await prisma.checkoutQuote.count({ where: { userId } })).toBe(before);
    const notice = await prisma.staffNotification.findFirstOrThrow({ where: { type: 'supplier.no_seller', entityId: productId } });
    expect(notice.title).toBe('منتج بطاقة مقارنة: لا يوجد مورّد يبيعه بأقل من سعر البيع الآن');
    expect(notice.dedupeKey).toMatch(new RegExp(`^supplier\\.no_seller:${productId}:\\d{4}-\\d{2}-\\d{2}$`));
  });

  it('accepts when a supplier sells it under the price now', async () => {
    findOne({ price: 8.2 });
    await quote().expect(201);
  });

  it('does not block the order when the supplier does not answer (the purchase guard stays)', async () => {
    nock(GD).post('/api/v1/offers/find-one').reply(503, {});
    await quote().expect(201);
  });

  it('buys from the cheapest supplier now at fulfilment and records the comparison', async () => {
    await prisma.productProvider.create({ data: { productId, providerId: reloadlyId, providerSku: '651:usd:7', providerCost: 9, priority: 1 } });
    const operator = { operatorId: 651, name: 'PIN card', country: { isoName: 'MR' }, pin: true, senderCurrencyCode: 'USD', denominationType: 'RANGE', minAmount: 1, maxAmount: 50 };
    nock(RL_AUTH).persist().post('/oauth/token').reply(200, { access_token: 'tok', expires_in: 3600 });
    nock(RL).persist().get('/operators/651').reply(200, operator);
    findOne({ price: 8.4 }).persist();
    const topup = nock(RL).post('/topups').reply(200, { transactionId: 9001, status: 'SUCCESSFUL', pinDetail: { code: 'PIN-777' }, balanceInfo: { cost: 7 } });
    const gdOrder = nock(GD).post('/api/v1/offers/create-order').reply(200, { orderId: 1, status: 'COMPLETED', key: 'GD-KEY' });

    const q = await quote().expect(201);
    const order = await http().post('/checkout/orders').set('authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID()).send({ quoteId: q.body.id }).expect(201);
    await prisma.wallet.upsert({
      where: { userId_currencyCode: { userId, currencyCode: 'USD' } },
      update: { balance: 100 },
      create: { userId, currencyCode: 'USD', balance: 100 },
    });
    await http().post('/payments').set('authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID())
      .send({ orderId: order.body.id, gateway: 'WALLET' }).expect(201);

    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId: order.body.id } });
    const result = await engine.fulfilItem(item.id);

    expect(result).toMatchObject({ status: 'DELIVERED', providerId: reloadlyId });
    expect(topup.isDone()).toBe(true);
    expect(gdOrder.isDone()).toBe(false); // the dearer supplier bought nothing
    const call = await prisma.providerCall.findFirstOrThrow({ where: { orderItemId: item.id, endpoint: 'fulfil' } });
    expect(call.providerId).toBe(reloadlyId);
    expect((call.requestBody as any).liveQuotes).toEqual({
      ranked: true,
      chosen: reloadlyId,
      quotes: [
        { providerId: gamesdropId, code: 'gamesdrop', cost: 8.4, verdict: 'fits' },
        { providerId: reloadlyId, code: 'reloadly', cost: 7, verdict: 'fits' },
      ],
    });
  });

  it('no supplier has the balance: sold as deferred (owner, 19 Dec 2026) — price still checked, card refused', async () => {
    const find = findOne({ price: 8.2 });
    await prisma.provider.updateMany({ where: { id: { in: [gamesdropId, reloadlyId] } }, data: { balance: 0, balanceCurrency: 'USD', balanceAt: new Date() } });
    resetDeferredGate();
    const listed = await http().get(`/catalog/products/${productId}`).expect(200);
    expect(listed.body).toMatchObject({ inStock: true, deferredDelivery: true });
    const q = await quote().expect(201);
    expect(q.body.items[0].deferred).toBe(true);
    // فحص السعر قراءة فقط، يبقى ولو لم يكفِ الرصيد
    expect(find.isDone()).toBe(true);
    const order = await http().post('/checkout/orders').set('authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID()).send({ quoteId: q.body.id }).expect(201);
    expect(order.body.items[0].deferred).toBe(true);
    const card = await http().post('/payments').set('authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID())
      .send({ orderId: order.body.id, gateway: 'STRIPE' }).expect(400);
    expect(card.body).toMatchObject({ error: 'DEFERRED_WALLET_OR_TRANSFER' });
  });

  it('deferred delivery switched off by the owner: refuses before payment, without asking prices, as before', async () => {
    const find = findOne({ price: 1 });
    const settings = app.get(DeferredSettingsService);
    await settings.setSettings({ enabled: false }, userId);
    await prisma.provider.updateMany({ where: { id: { in: [gamesdropId, reloadlyId] } }, data: { balance: 0, balanceCurrency: 'USD', balanceAt: new Date() } });
    const res = await quote().expect(400);
    expect(res.body).toMatchObject({ error: 'PRODUCT_UNAVAILABLE', reason: 'supplier_balance', productId, message: 'هذا المنتج غير متوفر حاليًا' });
    expect(find.isDone()).toBe(false);
    const listed = await http().get(`/catalog/products/${productId}`).expect(200);
    expect(listed.body.inStock).toBe(false);
    await settings.setSettings({ enabled: true }, userId);
  });
});
