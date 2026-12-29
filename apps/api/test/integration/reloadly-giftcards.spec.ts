import { PrismaClient } from '@prisma/client';
import { ReloadlyGiftcardsService } from '../../src/modules/providers/reloadly-giftcards.service';
import { ReloadlyAdapter } from '../../src/modules/providers/adapters/reloadly.adapter';
import { ProviderSetupService } from '../../src/modules/providers/provider-setup.service';
import { RELOADLY_GIFTCARDS_KEY, RELOADLY_UNLINKED_KEY } from '../../src/modules/providers/reloadly-giftcards';

/**
 * ربط Reloadly كمورّد ثانٍ لبطاقات الهدايا على Postgres حقيقي: مطابقة الدولة والعملة والقيمة تمامًا، أولوية
 * ربط GamesDrop نفسها، لا مساس بسعر المنتج ولا تسليمه ولا ربط GamesDrop، تكرار التشغيل لا يكرّر شيئًا،
 * وما فكّه المالك أو أطفأه يبقى كما تركه.
 */
describe('Reloadly gift cards as a second supplier (Postgres)', () => {
  const prisma = new PrismaClient();
  let gdId: string;
  let rlId: string;
  let categoryId: string;
  let catalog: Array<Record<string, unknown>>;

  beforeAll(() => prisma.$connect());
  afterAll(() => prisma.$disconnect());
  afterEach(() => jest.restoreAllMocks());

  const apple = (over: Record<string, unknown> = {}) => ({
    productId: 500, productName: 'App Store & iTunes US', brand: { brandName: 'Apple' }, country: { isoName: 'US' },
    senderCurrencyCode: 'USD', recipientCurrencyCode: 'USD', fixedRecipientToSenderDenominationsMap: { '10': 10, '25': 25 },
    discountPercentage: 2, senderFee: 0.3, status: 'ACTIVE', ...over,
  });
  const psn = { ...apple(), productId: 700, productName: 'PlayStation Store US', brand: { brandName: 'PlayStation' } };

  beforeEach(async () => {
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    gdId = (await prisma.provider.create({ data: { code: 'gamesdrop', name: 'GamesDrop', baseUrl: 'https://g', apiKeyEnc: 'enc' } })).id;
    rlId = (await prisma.provider.create({ data: { code: 'reloadly', name: 'Reloadly', baseUrl: 'https://r', apiKeyEnc: 'enc' } })).id;
    categoryId = (await prisma.category.create({ data: { slug: 'gift-cards', nameAr: 'بطاقات', nameEn: 'Gift cards' } })).id;
    catalog = [apple(), psn];
  });

  const product = async (sku: string, nameEn: string, opts: { sell?: number; gdActive?: boolean; priority?: number; deleted?: boolean } = {}) => {
    const gdActive = opts.gdActive ?? true;
    const p = await prisma.product.create({
      data: {
        sku, nameAr: sku, nameEn, type: 'GIFT_CARD', categoryId, currency: 'USD', sellPrice: opts.sell ?? 27.75, costPrice: 25.2,
        delivery: gdActive ? 'AUTO_PROVIDER' : 'MANUAL', ...(opts.deleted && { deletedAt: new Date() }),
      },
    });
    await prisma.productProvider.create({
      data: { productId: p.id, providerId: gdId, providerSku: `gd-${sku}`, providerCost: 25.98, priority: opts.priority ?? 0, isActive: gdActive },
    });
    return p;
  };

  const service = () => {
    const adapter = new ReloadlyAdapter();
    const read = jest.spyOn(adapter, 'read').mockImplementation((_c, _s, path: string) => {
      const page = Number(/page=(\d+)/.exec(path)?.[1]);
      // صفحتان من عرض واحد
      return Promise.resolve({ content: catalog.slice(page - 1, page), totalPages: 2 }) as never;
    });
    jest.spyOn(adapter, 'getBalance').mockResolvedValue({ balance: 0, currency: 'USD' });
    const registry = { credentialsFor: jest.fn(() => Promise.resolve({ adapter, creds: {}, code: 'reloadly' })) };
    const staff = { notify: jest.fn((n: { title: string }) => Promise.resolve(n && null)) };
    return { svc: new ReloadlyGiftcardsService(prisma as never, registry as never, staff as never), staff, read, adapter };
  };
  const rlLinks = () => prisma.productProvider.findMany({ where: { providerId: rlId }, include: { product: { select: { sku: true } } } });

  it('links exact matches only, at the GamesDrop priority, without touching prices, delivery or the GamesDrop link', async () => {
    const a = await product('GC-APPLE-US-25', 'Apple Gift Card $25', { priority: 2 });
    await product('GC-APPLE-US-10', 'Apple Gift Card $10');
    await product('GC-APPLE-TR-25', 'Apple Gift Card 25 TRY'); // دولة وعملة أخرى
    await product('GC-APPLE-GB-25', 'Apple Gift Card $25 UK'); // دولة أخرى
    await product('GC-PSN-US-10', 'PlayStation Gift Card $10', { gdActive: false }); // المالك أطفأ التسليم الآلي
    await product('GC-APPLE-US-50', 'Apple Gift Card $50'); // قيمة لا يعرضها Reloadly
    await product('GC-PSN-US-25', 'PlayStation Gift Card $25', { deleted: true });
    await product('GC-PSN-US-25B', 'PlayStation Gift Card $25', { sell: 24 }); // لا ربح
    const before = await prisma.product.findUniqueOrThrow({ where: { id: a.id }, include: { providers: true } });

    const { svc, staff } = service();
    const summary = await svc.run('boot');
    expect(summary).toMatchObject({ complete: true, created: 2, matched: 3, noMargin: 1, totalLinked: 2 });

    const links = await rlLinks();
    expect(links.map((l) => [l.product.sku, l.providerSku, Number(l.providerCost), l.priority, l.isActive]).sort()).toEqual([
      // 10 × 0.98 + 0.3 = 10.1 → حدّ الشراء 10.1 × 1.03 = 10.41 (تحت سعر البيع)
      ['GC-APPLE-US-10', 'gc:500:10', 10.41, 0, true],
      ['GC-APPLE-US-25', 'gc:500:25', 25.55, 2, true],
    ]);

    const after = await prisma.product.findUniqueOrThrow({ where: { id: a.id }, include: { providers: { where: { providerId: gdId } } } });
    expect(after.sellPrice.toString()).toBe(before.sellPrice.toString());
    expect(after.costPrice?.toString()).toBe(before.costPrice?.toString());
    expect(after.delivery).toBe('AUTO_PROVIDER');
    expect(after.providers[0]).toMatchObject({ providerSku: 'gd-GC-APPLE-US-25', isActive: true, priority: 2 });
    expect(after.providers[0].providerCost.toString()).toBe(before.providers.find((l) => l.providerId === gdId)!.providerCost.toString());

    expect(staff.notify).toHaveBeenCalledTimes(1);
    expect(staff.notify.mock.calls[0][0].title).toBe('رُبط 2 منتجًا بـ Reloadly كمورّد ثانٍ؛ عند كل طلب يُشترى من الأرخص');
    const saved = await prisma.systemSetting.findUniqueOrThrow({ where: { key: RELOADLY_GIFTCARDS_KEY } });
    expect(saved.value).toMatchObject({ created: 2, source: 'boot' });

    // الإقلاع التالي في اليوم نفسه لا يعيد العمل؛ التشغيل اليدوي لا يكرّر شيئًا
    await expect(svc.run('schedule')).resolves.toEqual({ skipped: 'recent' });
    await expect(svc.run('manual')).resolves.toMatchObject({ created: 0, existing: 2, totalLinked: 2 });
    expect(await rlLinks()).toHaveLength(2);
    expect(staff.notify).toHaveBeenCalledTimes(1);
  });

  it('never relinks what the owner unlinked, keeps an owner-disabled link off, and updates only link costs', async () => {
    const a25 = await product('GC-APPLE-US-25', 'Apple Gift Card $25');
    const a10 = await product('GC-APPLE-US-10', 'Apple Gift Card $10');
    const { svc } = service();
    await svc.run('manual');
    const links = await rlLinks();
    const l10 = links.find((l) => l.productId === a10.id)!;
    const l25 = links.find((l) => l.productId === a25.id)!;

    // المالك يحذف ربط 10 من اللوحة، ويطفئ ربط 25
    const setup = new ProviderSetupService(prisma as never, {} as never, {} as never, {} as never);
    await setup.unlink(l10.id, (await prisma.user.create({ data: { email: 'o@test.local', fullName: 'O', passwordHash: 'x' } })).id);
    await prisma.productProvider.update({ where: { id: l25.id }, data: { isActive: false } });
    const tomb = await prisma.systemSetting.findUniqueOrThrow({ where: { key: RELOADLY_UNLINKED_KEY } });
    expect(tomb.value).toEqual({ productIds: [a10.id] });

    // تكلفة Reloadly ارتفعت: يتغيّر حدّ الشراء فقط
    catalog = [apple({ discountPercentage: 0 }), psn];
    const res = await svc.run('manual');
    expect(res).toMatchObject({ created: 0, costsUpdated: 1, ownerUnlinked: 1 });
    const now = await rlLinks();
    expect(now).toHaveLength(1);
    expect(now[0]).toMatchObject({ id: l25.id, isActive: false });
    expect(Number(now[0].providerCost)).toBe(26.06); // 25.3 × 1.03
    const p25 = await prisma.product.findUniqueOrThrow({ where: { id: a25.id } });
    expect(p25.sellPrice.toString()).toBe('27.75');
    expect(p25.costPrice?.toString()).toBe('25.2');
    // حذف التذكار مرتين لا يكرّر المعرّف
    await prisma.productProvider.create({ data: { productId: a10.id, providerId: rlId, providerSku: 'gc:500:10', providerCost: 10, isActive: false } });
    const again = await prisma.productProvider.findFirstOrThrow({ where: { productId: a10.id, providerId: rlId } });
    await setup.unlink(again.id, (await prisma.user.findFirstOrThrow()).id);
    expect((await prisma.systemSetting.findUniqueOrThrow({ where: { key: RELOADLY_UNLINKED_KEY } })).value).toEqual({ productIds: [a10.id] });
  });

  it('skips a Reloadly account that is not in USD and changes nothing', async () => {
    await product('GC-APPLE-US-25', 'Apple Gift Card $25');
    const { svc, adapter, read } = service();
    jest.spyOn(adapter, 'getBalance').mockResolvedValue({ balance: 50, currency: 'EUR' });
    await expect(svc.run('manual')).resolves.toMatchObject({ skipped: 'non_usd_account' });
    expect(read).not.toHaveBeenCalled();
    expect(await rlLinks()).toHaveLength(0);
  });

  it('does nothing without an active Reloadly provider', async () => {
    await prisma.provider.update({ where: { id: rlId }, data: { isActive: false } });
    await product('GC-APPLE-US-25', 'Apple Gift Card $25');
    await expect(service().svc.run('manual')).resolves.toEqual({ skipped: 'no_provider' });
  });
});
