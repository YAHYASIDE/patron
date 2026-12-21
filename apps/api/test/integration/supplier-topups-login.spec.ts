import { readFileSync } from 'fs';
import { join } from 'path';

import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { ReferenceService } from '../../src/common/reference/reference.service';
import { PricingService } from '../../src/modules/catalog/pricing.service';
import { QuotesService } from '../../src/modules/orders/quotes.service';
import { FazerCardsAdapter, type FazerOffers } from '../../src/modules/providers/adapters/fazercards.adapter';
import { SupplierTopupsService } from '../../src/modules/providers/supplier-topups.service';

/**
 * قاعدة المالك على Postgres حقيقي: «لا تفعّل المنتجات التي تتطلب كلمات المرور أو رموز الدخول». استيراد الشحن
 * ينشئ عرض بيانات الدخول مخفيًا، والمزامنة (اختفاء العرض ثم عودته) لا تُظهره، وترحيل الإخفاء يُخفي ما أُضيف
 * قبل القاعدة، وعرض السعر يرفضه ولو أُظهر بطريقة ما.
 */
describe('Supplier top-ups: products that ask for a password stay hidden (Postgres)', () => {
  let prisma: PrismaService;
  let quotes: QuotesService;
  let userId: string;
  let categories: Record<string, FazerOffers>;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const pricing = new PricingService(prisma, { get: () => undefined } as any);
    quotes = new QuotesService(prisma, pricing, new CryptoService({ getOrThrow: () => 'a'.repeat(64) } as any), new ReferenceService(prisma));
  });

  afterAll(() => prisma.$disconnect());

  const plain = (name: string): FazerOffers => ({ name, offers: [{ id: 'o1', name: `${name} 60`, price: 5 }], fields: [{ key: 'player_id', label: 'Player ID' }] });

  beforeEach(async () => {
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    await prisma.category.create({ data: { slug: 'games', nameAr: 'ألعاب', nameEn: 'Games' } });
    await prisma.provider.create({ data: { code: 'fazercards', name: 'FazerCards', baseUrl: 'https://supplier.test', apiKeyEnc: 'x' } });
    userId = (await prisma.user.create({ data: { phone: '+22222000077', fullName: 'زبون', phoneVerifiedAt: new Date() } })).id;
    categories = {
      'c-login': {
        name: 'Love and Deepspace Login',
        offers: [{ id: 'o1', name: 'Love and Deepspace 60 Diamonds', price: 5 }],
        fields: [{ key: 'email', label: 'Email', type: 'email' }, { key: 'password', label: 'Password', type: 'password' }],
      },
      'c-plain-1': plain('Alpha Quest'),
      'c-plain-2': plain('Beta Arena'),
      'c-plain-3': plain('Gamma Legends'),
      'c-plain-4': plain('Delta Heroes'),
      'c-plain-5': plain('Epsilon Saga'),
    };
  });

  const service = () => {
    const adapter = Object.create(FazerCardsAdapter.prototype) as FazerCardsAdapter;
    adapter.listCategories = jest.fn(() => Promise.resolve(Object.entries(categories).map(([id, c]) => ({ kind: 'tu' as const, id, name: c.name }))));
    adapter.readOffers = jest.fn((_creds, _kind, id: string) => Promise.resolve(categories[id]));
    const registry = { credentialsFor: jest.fn(() => Promise.resolve({ adapter, creds: {}, code: 'fazercards' })) };
    const svc = new SupplierTopupsService(prisma, registry as never, { notify: jest.fn() } as never);
    svc.fazerGapMs = 0;
    svc.chunkPauseMs = 0;
    return svc;
  };
  const loginProduct = () => prisma.product.findFirstOrThrow({ where: { game: { nameEn: { contains: 'Login' } } }, include: { game: true } });
  const quote = (productId: string, inputs: Array<{ key: string; value: string }>) =>
    quotes.create(userId, { currency: 'USD', items: [{ productId, quantity: 1, inputs }] } as any);
  const migration = () => readFileSync(join(__dirname, '../../prisma/migrations/20261219500000_hide_secret_login_products/migration.sql'), 'utf8')
    .split(/;\s*\n/).map((s) => s.trim()).filter((s) => s.replace(/--.*$/gm, '').trim());

  it('imports it hidden, the sync never shows it again, and the quote refuses it', async () => {
    const svc = service();
    expect(await svc.run('manual')).toMatchObject({ created: 6 });
    const login = await loginProduct();
    expect(login).toMatchObject({ isActive: false, metadata: expect.objectContaining({ ownerHidden: true }) });
    expect(login.game).toMatchObject({ isActive: false });
    const others = await prisma.product.findMany({ where: { id: { not: login.id } }, include: { game: true } });
    expect(others).toHaveLength(5);
    expect(others.every((p) => p.isActive && p.game?.isActive)).toBe(true);

    // العرض يختفي عند المورّد (قراءة كاملة يُعتمد عليها) ثم يعود: لا تُظهره المزامنة
    const back = categories['c-login'];
    delete categories['c-login'];
    expect(await svc.run('manual')).toMatchObject({ suppliers: { fazercards: expect.objectContaining({ goneApplied: true }) } });
    categories['c-login'] = back;
    await svc.run('manual');
    expect(await loginProduct()).toMatchObject({ isActive: false, metadata: expect.objectContaining({ ownerHidden: true }) });

    // لو أُظهر بطريقة ما: عرض السعر يرفضه برسالة عامة، والمنتج العادي يُباع
    await prisma.product.update({ where: { id: login.id }, data: { isActive: true } });
    await expect(quote(login.id, [{ key: 'email', value: 'me@x.io' }, { key: 'password', value: 'pw-123456' }, { key: 'login_consent', value: 'yes' }]))
      .rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE', message: `Product ${login.id} is unavailable` }) });
    expect(await prisma.quoteItemInput.count()).toBe(0);
    const q = await quote(others[0].id, [{ key: 'player_id', value: 'PLAYER1' }]);
    expect(q.items[0].productId).toBe(others[0].id);
  });

  it('the data migration hides what was imported before the rule (no delete), and leaves a sensitive server id alone', async () => {
    await service().run('manual');
    const login = await loginProduct();
    // حالة الإنتاج قبل القاعدة: المنتج ولعبته ظاهران بلا علامة
    await prisma.product.update({ where: { id: login.id }, data: { isActive: true, metadata: { supplierTopup: { group: 'g' } } } });
    await prisma.game.update({ where: { id: login.gameId! }, data: { isActive: true } });
    // لعبة رقم خادمها معلّم حساسًا فقط (bf-mongil-star-dive): ليست كلمة مرور
    const server = await prisma.product.findFirstOrThrow({ where: { game: { nameEn: 'Alpha Quest' } } });
    await prisma.game.update({
      where: { id: server.gameId! },
      data: { inputSchema: [{ key: 'player_id', labelAr: 'معرّف اللاعب', labelEn: 'Player ID', type: 'text', required: true, sensitive: false },
        { key: 'server_id', labelAr: 'رقم الخادم', labelEn: 'Server ID', type: 'text', required: true, sensitive: true }] },
    });
    const before = await prisma.product.count();

    for (const sql of migration()) await prisma.$executeRawUnsafe(sql);

    const hidden = await loginProduct();
    expect(hidden).toMatchObject({ isActive: false, deletedAt: null, metadata: { supplierTopup: { group: 'g' }, ownerHidden: true } });
    expect(hidden.game).toMatchObject({ isActive: false, deletedAt: null });
    expect(await prisma.product.count()).toBe(before);
    expect(await prisma.product.count({ where: { isActive: true } })).toBe(5);
    expect(await prisma.product.findUniqueOrThrow({ where: { id: server.id }, include: { game: true } })).toMatchObject({ isActive: true, game: { isActive: true } });
  });

  it('a new offer of a game that has a logo takes the logo as its image', async () => {
    const svc = service();
    await svc.run('manual');
    const game = await prisma.game.findFirstOrThrow({ where: { nameEn: 'Alpha Quest' } });
    const logo = 'https://is1-ssl.mzstatic.com/image/thumb/test/alpha.png/512x512bb.jpg';
    await prisma.game.update({ where: { id: game.id }, data: { logoUrl: logo } });
    categories['c-plain-1'].offers.push({ id: 'o2', name: 'Alpha Quest 120', price: 9 });
    await svc.run('manual');
    const products = await prisma.product.findMany({ where: { gameId: game.id }, orderBy: { createdAt: 'asc' }, select: { imageUrl: true } });
    expect(products).toHaveLength(2);
    expect(products[0].imageUrl).toBeNull(); // ما أُنشئ قبل الشعار يبقى كما هو (الترحيل يملؤه)
    expect(products[1].imageUrl).toBe(logo);
  });
});
