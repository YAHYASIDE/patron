import { randomUUID } from 'crypto';
import nock from 'nock';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { ProviderSetupService } from '../../src/modules/providers/provider-setup.service';
import { ProviderRegistry } from '../../src/modules/providers/provider-registry.service';
import { ReloadlyAdapter } from '../../src/modules/providers/adapters/reloadly.adapter';

/**
 * ربط Reloadly على Postgres حقيقي: المعرّف والمفتاح السري يُحفظان مشفّرين، ولا يظهر أيٌّ منهما
 * في رد اللوحة، ووضع التجربة يوجّه الرمز والرصيد إلى خادم التجربة.
 */
describe('Reloadly supplier setup (Postgres)', () => {
  let prisma: PrismaService;
  let crypto: CryptoService;
  let setup: ProviderSetupService;
  let ownerId: string;
  const clientId = `cid-${randomUUID()}`;
  const secret = `sec-${randomUUID()}`;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    crypto = new CryptoService({ getOrThrow: () => process.env.ENCRYPTION_KEY } as never);
    const adapter = new ReloadlyAdapter();
    const registry = new ProviderRegistry({ get: () => adapter } as never, prisma, crypto);
    registry.onModuleInit();
    const noop = { inc: () => undefined, startTimer: () => () => undefined };
    const engine = new ProviderEngine(
      prisma, registry, crypto,
      { providerCalls: noop, providerDuration: noop, providerFailovers: noop, fulfilmentAttempts: noop } as never,
      { withSpan: (_n: string, _a: unknown, fn: (s: unknown) => unknown) => fn({ setAttribute: () => undefined }) } as never,
    );
    setup = new ProviderSetupService(prisma, registry, crypto, engine);
  });

  afterAll(() => prisma.$disconnect());
  afterEach(() => nock.cleanAll());

  beforeEach(async () => {
    await prisma.currency.upsert({ where: { code: 'USD' }, update: {}, create: { code: 'USD', nameAr: 'USD', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    ownerId = (await prisma.user.create({ data: { email: `owner-${randomUUID()}@test.local`, fullName: 'Owner', passwordHash: 'x' } })).id;
  });

  it('connect keeps the client id and secret encrypted at rest and out of every answer (sandbox)', async () => {
    let audience: unknown;
    nock('https://auth.reloadly.com')
      .post('/oauth/token', (b: { audience?: unknown }) => { audience = b.audience; return true; })
      .reply(200, { access_token: 'tok', expires_in: 3600 });
    nock('https://topups-sandbox.reloadly.com').get('/accounts/balance').reply(200, { balance: 1000, currencyCode: 'USD' });

    const status = await setup.connect({ code: 'reloadly', apiKey: clientId, apiSecret: secret, sandbox: true, dailyLimit: 15 }, ownerId);

    expect(audience).toBe('https://topups-sandbox.reloadly.com');
    expect(status).toMatchObject({ code: 'reloadly', connected: true, sandbox: true, balance: { balance: 1000, currency: 'USD' }, dailyLimit: 15 });
    const text = JSON.stringify(status);
    expect(text).not.toContain(clientId);
    expect(text).not.toContain(secret);
    const row = await prisma.provider.findUniqueOrThrow({ where: { code: 'reloadly' } });
    expect(row.apiSecretEnc).not.toContain(secret);
    expect(crypto.decrypt(row.apiKeyEnc)).toBe(clientId);
    expect(crypto.decrypt(row.apiSecretEnc!)).toBe(secret);
    expect(await prisma.auditLog.count({ where: { action: 'providers.connect', userId: ownerId } })).toBe(1);
  });

  it('refuses to connect without a secret and stores nothing', async () => {
    await expect(setup.connect({ code: 'reloadly', apiKey: clientId }, ownerId)).rejects.toMatchObject({ status: 400 });
    expect(await prisma.provider.count({ where: { code: 'reloadly' } })).toBe(0);
  });

  it('a real network timeout on POST /topups leaves the order unconfirmed (never a second purchase)', async () => {
    const adapter = new ReloadlyAdapter();
    const creds = { baseUrl: 'https://topups.reloadly.com', apiKey: clientId, apiSecret: secret, timeoutMs: 500 };
    nock('https://auth.reloadly.com').post('/oauth/token').reply(200, { access_token: 'tok', expires_in: 3600 });
    nock('https://topups.reloadly.com')
      .get('/operators/651').reply(200, { operatorId: 651, country: { isoName: 'MR' }, fx: { rate: 39.8 }, supportsLocalAmounts: true })
      .post('/topups').delay(2000).reply(200, { transactionId: 1, status: 'SUCCESSFUL' });

    const out = await adapter.fulfil(
      { idempotencyKey: 'idem-t', providerSku: '651:100', quantity: 1, inputs: { phone: '22334455' }, reference: 'item-1', maxUnitCost: 3 },
      creds,
    );
    expect(out).toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-t' });
  });
});
