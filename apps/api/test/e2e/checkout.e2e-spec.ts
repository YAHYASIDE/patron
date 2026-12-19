import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import nock from 'nock';
import { randomUUID } from 'crypto';

import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';

/**
 * Full path: register → quote → order → pay → fulfil → reveal.
 *
 * The provider is stubbed at the HTTP boundary rather than mocked in the
 * container, so adapter serialisation, timeouts and error mapping are exercised
 * exactly as they would be in production.
 */
describe('Checkout (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let engine: ProviderEngine;

  let token: string;
  let productId: string;
  let quoteId: string;
  let orderId: string;

  const PROVIDER_BASE = 'https://api.fazercards.test';
  // محوّل FazerCards يكلّم العنوان الموثّق دائمًا (لا baseUrl المخزَّن)، فيُعترض هناك
  const FZ = 'https://api.fzr.cards';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      // Neutralise the rate limiter: this full-path suite makes many quote,
      // order and payment calls from one IP in seconds, past the `strict`/
      // `expensive` tiers, which would 429 steps the flow depends on. Overriding
      // the injected storage always reports zero prior hits, so the guard admits
      // every request (the guard itself is built by APP_GUARD from its class and
      // is not overridable by token).
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: () => Promise.resolve({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = app.get(PrismaService);
    engine = app.get(ProviderEngine);

    // Encrypt the provider credential with the running app's key so the adapter
    // can actually decrypt it during fulfilment. The previous placeholder only
    // worked when TEST_PROVIDER_KEY_ENC was exported; unset (as in CI) it was an
    // undecryptable string that failed with "Invalid authentication tag length".
    const apiKeyEnc = app.get(CryptoService).encrypt('e2e-provider-api-key');
    await seed(prisma, PROVIDER_BASE, apiKeyEnc).then((ids) => { productId = ids.productId; });
    // الكتالوج يُقرأ عند التسعير وفحص الإمكان قبل الدفع وعند الشراء: سعر القطعة 8$ ومخزون متاح
    nock(FZ).persist().get('/api/v2/giftcards/cards').query({ category_id: 'gc_e2e' })
      .reply(200, { ok: true, offers: [{ card_id: 'card_10', name: '$10', price_usd: '8', stock: 50 }] });
  });

  afterAll(async () => {
    nock.cleanAll();
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  it('registers a customer and issues a token', async () => {
    const res = await http()
      .post('/auth/register')
      .send({ email: `e2e-${Date.now()}@test.local`, password: 'CorrectHorse1', fullName: 'E2E Buyer' })
      .expect(201);

    expect(res.body.accessToken).toBeDefined();
    expect(res.body.refreshToken).toBeDefined();
    token = res.body.accessToken;
  });

  it('refuses a quote until the WhatsApp number is verified, then verifies it with the relayed code', async () => {
    const refused = await http().post('/checkout/quotes').set('authorization', `Bearer ${token}`)
      .send({ items: [{ productId, quantity: 1 }], currency: 'USD' })
      .expect(403);
    expect(refused.body.error).toBe('PHONE_NOT_VERIFIED');

    const phone = `+2223${String(Date.now()).slice(-7)}`;
    const asked = await http().post('/auth/phone/request-code').set('authorization', `Bearer ${token}`)
      .send({ phone }).expect(200);
    expect(asked.body).toEqual({ status: 'SENT', phone });

    // the owner reads the code from their queue and sends it over WhatsApp;
    // the number reaches the account only once proven, so the code is found by where it went
    const relayed = await prisma.verificationToken.findFirstOrThrow({
      where: { purpose: 'PHONE_VERIFY', consumedAt: null, destination: phone },
    });
    const code = app.get(CryptoService).decrypt(relayed.codeEnc!);
    await http().post('/auth/phone/verify').set('authorization', `Bearer ${token}`).send({ code }).expect(200);
  });

  it('rejects an unauthenticated quote request', () =>
    http().post('/checkout/quotes').send({ items: [{ productId, quantity: 1 }] }).expect(401));

  it('creates a quote that is binding for 15 minutes', async () => {
    const res = await http()
      .post('/checkout/quotes')
      .set('authorization', `Bearer ${token}`)
      .send({ items: [{ productId, quantity: 1 }], currency: 'USD' })
      .expect(201);

    expect(res.body.secondsRemaining).toBeLessThanOrEqual(900);
    expect(res.body.secondsRemaining).toBeGreaterThan(880);
    expect(res.body.total).toBe('10');
    quoteId = res.body.id;
  });

  it('holds the quoted price even after the catalog price changes', async () => {
    await prisma.product.update({ where: { id: productId }, data: { sellPrice: 99 } });

    const res = await http()
      .get(`/checkout/quotes/${quoteId}`)
      .set('authorization', `Bearer ${token}`)
      .expect(200);

    expect(res.body.total).toBe('10');
    await prisma.product.update({ where: { id: productId }, data: { sellPrice: 10 } });
  });

  it('requires an Idempotency-Key to create an order', () =>
    http()
      .post('/checkout/orders')
      .set('authorization', `Bearer ${token}`)
      .send({ quoteId })
      .expect(400));

  it('creates the order', async () => {
    const res = await http()
      .post('/checkout/orders')
      .set('authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ quoteId })
      .expect(201);

    expect(res.body.status).toBe('PENDING_PAYMENT');
    orderId = res.body.id;
  });

  it('returns the same order for a replayed Idempotency-Key', async () => {
    const key = randomUUID();
    const quote = await createQuote(http(), token, productId);

    const first = await http().post('/checkout/orders')
      .set('authorization', `Bearer ${token}`).set('Idempotency-Key', key)
      .send({ quoteId: quote }).expect(201);

    const replay = await http().post('/checkout/orders')
      .set('authorization', `Bearer ${token}`).set('Idempotency-Key', key)
      .send({ quoteId: quote }).expect(201);

    expect(replay.body.id).toBe(first.body.id);
    expect(await prisma.order.count({ where: { quoteId: quote } })).toBe(1);
  });

  it('rejects a key reused with a different body', async () => {
    const key = randomUUID();
    const a = await createQuote(http(), token, productId);
    const b = await createQuote(http(), token, productId);

    await http().post('/checkout/orders')
      .set('authorization', `Bearer ${token}`).set('Idempotency-Key', key)
      .send({ quoteId: a }).expect(201);

    await http().post('/checkout/orders')
      .set('authorization', `Bearer ${token}`).set('Idempotency-Key', key)
      .send({ quoteId: b }).expect(409);
  });

  it('pays from the wallet and moves the order to PAID', async () => {
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    await prisma.wallet.upsert({
      where: { userId_currencyCode: { userId: order.userId, currencyCode: 'USD' } },
      update: { balance: 100 },
      create: { userId: order.userId, currencyCode: 'USD', balance: 100 },
    });

    await http().post('/payments')
      .set('authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID())
      .send({ orderId, gateway: 'WALLET' })
      .expect(201);

    const updated = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(updated.status).toBe('PAID');
  });

  it('refuses a second payment for an order already paid', () =>
    http().post('/payments')
      .set('authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID())
      .send({ orderId, gateway: 'WALLET' })
      .expect(400));

  it('fulfils via the provider and marks the item DELIVERED', async () => {
    nock(FZ).post('/api/v2/giftcards/order')
      .reply(200, { ok: true, order: { id: 'ord-1', kind: 'gift_card', status: 'completed', quantity: 1, cards: ['GIFT-CODE-1'] } });

    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId } });
    await engine.fulfilItem(item.id);

    const updated = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(updated.status).toBe('DELIVERED');
    expect(updated.deliveredAt).not.toBeNull();
  });

  it('does not expose the code in the order payload', async () => {
    const res = await http().get(`/orders/${orderId}`).set('authorization', `Bearer ${token}`).expect(200);
    expect(JSON.stringify(res.body)).not.toContain('GIFT-CODE-1');
    expect(res.body.items[0].results[0].revealed).toBe(false);
  });

  it('reveals the code through the audited endpoint', async () => {
    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId } });

    const res = await http().post(`/orders/items/${item.id}/reveal`)
      .set('authorization', `Bearer ${token}`).expect(200);

    expect(res.body[0].value).toBe('GIFT-CODE-1');

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'orders.reveal_result', entityId: item.id },
    });
    expect(audit).not.toBeNull();
  });

  it('refuses to reveal another customer’s code', async () => {
    const other = await http().post('/auth/register')
      .send({ email: `other-${Date.now()}@test.local`, password: 'CorrectHorse1', fullName: 'Other' })
      .expect(201);

    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId } });
    await http().post(`/orders/items/${item.id}/reveal`)
      .set('authorization', `Bearer ${other.body.accessToken}`)
      .expect(403);
  });

  it('denies admin reports to a customer token', () =>
    http().get('/admin/reports/dashboard').set('authorization', `Bearer ${token}`).expect(403));

  it('denies the sell-price lock to a customer token', () =>
    http().patch(`/admin/catalog/products/${productId}/price-lock`).set('authorization', `Bearer ${token}`)
      .send({ locked: true }).expect(403));

  it('serves health and metrics without authentication', async () => {
    await http().get('/health/live').expect(200);
    await http().get('/metrics').expect(200);
  });

  it('echoes the correlation id back to the caller', async () => {
    const res = await http().get('/health/live').set('x-correlation-id', 'trace-me').expect(200);
    expect(res.headers['x-correlation-id']).toBe('trace-me');
  });
});

// ─────────────── helpers ───────────────

async function createQuote(agent: request.Test | any, token: string, productId: string) {
  const res = await agent.post('/checkout/quotes')
    .set('authorization', `Bearer ${token}`)
    .send({ items: [{ productId, quantity: 1 }], currency: 'USD' });
  return res.body.id;
}

async function seed(prisma: PrismaService, providerBase: string, apiKeyEnc: string) {
  await prisma.currency.upsert({
    where: { code: 'USD' }, update: {},
    create: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true },
  });
  for (const name of ['customer', 'super_admin']) {
    await prisma.role.upsert({ where: { name }, update: {}, create: { name, isSystem: true } });
  }

  const category = await prisma.category.create({
    data: { slug: `e2e-${Date.now()}`, nameAr: 'فئة', nameEn: 'Category' },
  });
  const product = await prisma.product.create({
    data: {
      sku: `E2E-${Date.now()}`, type: 'GIFT_CARD', delivery: 'AUTO_PROVIDER',
      nameAr: 'بطاقة', nameEn: 'Gift Card', costPrice: 8, sellPrice: 10,
      currency: 'USD', categoryId: category.id,
    },
  });
  const provider = await prisma.provider.create({
    data: {
      code: 'fazercards', name: 'FazerCards', baseUrl: providerBase,
      // Ciphertext produced with the running app's ENCRYPTION_KEY; the adapter
      // only needs it to be decryptable, not meaningful.
      apiKeyEnc,
      isActive: true, isHealthy: true,
      // رصيد مقروء يكفي: شرط البيع دائمًا (supplier-balance.ts)
      balance: 1000, balanceCurrency: 'USD', balanceAt: new Date(),
    },
  });
  await prisma.productProvider.create({
    data: { productId: product.id, providerId: provider.id, providerSku: 'gc:gc_e2e:card_10', providerCost: 8 },
  });

  return { productId: product.id, providerId: provider.id };
}
