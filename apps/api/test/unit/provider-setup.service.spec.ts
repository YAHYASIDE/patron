import { randomUUID } from 'crypto';
import { ProviderSetupService, connectionProblem, hiddenOnlyByCapStop } from '../../src/modules/providers/provider-setup.service';
import { Prisma } from '@prisma/client';
import { GamesDropAdapter } from '../../src/modules/providers/adapters/gamesdrop.adapter';
import { ProviderHttpError } from '../../src/modules/providers/adapters/base-http.adapter';

describe('ProviderSetupService', () => {
  let prisma: any;
  let registry: any;
  let crypto: any;
  let engine: any;
  let adapter: any;
  let service: ProviderSetupService;
  const token = `shop-${randomUUID()}`;

  beforeEach(() => {
    adapter = {
      code: 'gamesdrop',
      getBalance: jest.fn().mockResolvedValue({ balance: 50, currency: 'USD' }),
      searchCatalog: jest.fn().mockResolvedValue({
        total: 2,
        offers: [
          { sku: '101', productName: 'PUBG Mobile', offerName: '60 UC', price: 0.99, currency: 'USD', inStock: true, needsPlayerId: true, needsServer: false },
          { sku: '102', productName: 'PUBG Mobile', offerName: '325 UC', price: 4.9, currency: 'USD', inStock: true, needsPlayerId: true, needsServer: false },
        ],
      }),
      testOrder: jest.fn(),
    };
    const provider = { id: 'prov-1', code: 'gamesdrop', name: 'GamesDrop', isActive: true, extraConfig: { countryCode: 'MR' }, lowBalanceAlert: null, _count: { products: 0 } };
    prisma = {
      provider: {
        findUnique: jest.fn().mockResolvedValue(provider),
        create: jest.fn().mockResolvedValue(provider),
        update: jest.fn().mockResolvedValue(provider),
      },
      product: { findUnique: jest.fn().mockResolvedValue({ id: 'p1' }), update: jest.fn() },
      productProvider: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        upsert: jest.fn().mockResolvedValue({ id: 'link-1' }),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
        delete: jest.fn(),
      },
      auditLog: { create: jest.fn() },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    registry = {
      getAdapter: jest.fn().mockReturnValue(adapter),
      credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: { apiKey: token }, code: 'gamesdrop' }),
    };
    crypto = { encrypt: jest.fn((v: string) => `enc(${v.length})`) };
    engine = { spentToday: jest.fn().mockResolvedValue(12.5) };
    service = new ProviderSetupService(prisma, registry, crypto, engine);
  });

  describe('استيراد فئات ناقصة لعلامة يبيعها المتجر', () => {
    const pubg = {
      id: 'p-60', sku: 'TOP-PUBG-60', nameAr: 'ببجي موبايل 60 شدة', nameEn: 'PUBG Mobile 60 UC', type: 'GAME_TOPUP',
      imageUrl: 'https://store/art/top-pubg-60.svg', categoryId: 'cat-games', gameId: 'game-pubg', currency: 'USD',
      maxPerOrder: 10, etaMinutes: 15, game: { slug: 'pubg', nameAr: 'ببجي موبايل', nameEn: 'PUBG Mobile' },
    };
    const row = (sku: string, patch: Record<string, unknown> = {}) => ({
      sku, productId: '7', productName: 'PUBG Mobile UC', offerName: `${sku} UC`, price: 0.9, currency: 'USD',
      inStock: true, needsPlayerId: true, needsServer: false, countryCompatibility: 'allowed', ...patch,
    });

    beforeEach(() => {
      Object.setPrototypeOf(adapter, GamesDropAdapter.prototype);
      prisma.productProvider.findMany = jest.fn().mockImplementation((q: { select: Record<string, unknown> }) =>
        Promise.resolve(q.select.product ? [{ providerSku: '101', product: pubg }] : [{ providerSku: '101' }]));
      adapter.searchCatalog.mockResolvedValue({
        total: 4,
        offers: [
          row('101'), // المرساة: مرتبطة بمنتجنا
          row('202', { price: 4.5 }),
          row('303', { productId: '8', productName: 'PUBG PC' }), // منتج آخر لا نبيعه
          row('404', { countryCompatibility: 'blocked' }),
        ],
      });
      prisma.product.findMany = jest.fn().mockResolvedValue([]);
      prisma.product.create = jest.fn();
      prisma.currency = { findUnique: jest.fn().mockResolvedValue({ isActive: true, decimals: 0, roundingStep: new Prisma.Decimal(1) }) };
      prisma.fxRate = { findFirst: jest.fn().mockImplementation((q: { where: { quoteCurrency: string } }) =>
        Promise.resolve({ rate: new Prisma.Decimal(q.where.quoteCurrency === 'MRU' ? 40 : 133) })) };
    });

    it('يعرض العلامات التي نبيعها عبر المورّد مع كلمة البحث', async () => {
      await expect(service.draftBrands('prov-1')).resolves.toEqual([
        { key: 'g-pubg', label: 'ببجي موبايل', linked: 1, search: 'PUBG Mobile' },
      ]);
    });

    it('يعاين بلد الحساب فقط دون كتابة، ثم يحفظ مسودة مخفية بلعبة العلامة وصورتها', async () => {
      const plan = await service.previewDrafts('prov-1', 'g-pubg');
      expect(adapter.searchCatalog).toHaveBeenCalledWith(expect.anything(), { search: 'PUBG Mobile', page: 1, strict: true });
      expect(plan).toMatchObject({ anchors: 1, excluded: 1, duplicates: 0 });
      expect(plan.offers).toEqual([expect.objectContaining({
        offerId: '202', cost: 4.5, sell: 4.95, maxCost: 4.64, local: { MRU: '198', DZD: '659' },
      })]);
      expect(prisma.product.create).not.toHaveBeenCalled();

      await expect(service.saveDrafts('prov-1', 'g-pubg', plan.fingerprint, 'owner')).resolves.toEqual({ created: 1 });
      expect(prisma.product.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        sku: 'GD-202', isActive: false, delivery: 'MANUAL', sellPrice: 4.95, costPrice: 4.5,
        gameId: 'game-pubg', categoryId: 'cat-games', type: 'GAME_TOPUP', imageUrl: pubg.imageUrl,
        providers: { create: { providerId: 'prov-1', providerSku: '202', providerCost: 4.64, isActive: false } },
      }) });
    });

    it('لا يحفظ عند اختلاف بصمة المعاينة، ويرفض علامة لا نبيعها', async () => {
      await expect(service.saveDrafts('prov-1', 'g-pubg', 'a'.repeat(64), 'owner')).rejects.toThrow('تغيّرت');
      await expect(service.previewDrafts('prov-1', 'g-freefire')).rejects.toThrow('غير مرتبطة');
      expect(prisma.product.create).not.toHaveBeenCalled();
    });
  });

  it('connect stores the token encrypted and never returns it', async () => {
    prisma.provider.findUnique.mockResolvedValueOnce(null);
    const res = await service.connect({ code: 'gamesdrop', apiKey: ` ${token} `, countryCode: 'MR', dailyLimit: 100 }, 'owner');

    expect(crypto.encrypt).toHaveBeenCalledWith(token);
    expect(prisma.provider.create.mock.calls[0][0].data).toMatchObject({
      code: 'gamesdrop', baseUrl: 'https://partner.gamesdrop.io', apiKeyEnc: `enc(${token.length})`,
      extraConfig: { countryCode: 'MR', dailyLimit: 100 },
    });
    expect(JSON.stringify(res)).not.toContain(token);
    expect(res).toMatchObject({ connected: true, balance: { balance: 50, currency: 'USD' }, spentToday: 12.5 });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'providers.connect' }) });
  });

  it('Bulk Epin: مفتاح واحد مشفّر، عنوان الـAPI الموثّق، ولا سر ولا علامة تجربة', async () => {
    prisma.provider.findUnique.mockResolvedValueOnce(null);
    const res = await service.connect({ code: 'bulkepin', apiKey: ` ${token} `, dailyLimit: 20, lowBalanceAlert: 10 }, 'owner');
    expect(crypto.encrypt).toHaveBeenCalledWith(token);
    const data = prisma.provider.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      code: 'bulkepin', name: 'Bulk Epin', baseUrl: 'https://bulkepin.com/api/public/v1', apiKeyEnc: `enc(${token.length})`,
      extraConfig: { dailyLimit: 20 }, lowBalanceAlert: 10,
    });
    expect(data).not.toHaveProperty('apiSecretEnc');
    expect(data.extraConfig).not.toHaveProperty('sandbox');
    expect(JSON.stringify(res)).not.toContain(token);
  });

  it('catalog passes the supplier paging flag through (Bulk Epin counts products, not offers)', async () => {
    adapter.searchCatalog.mockResolvedValueOnce({ total: 30, offers: [], hasMore: true });
    expect(await service.catalog('prov-1', { category: 'giftcards', page: 1 })).toEqual({ total: 30, hasMore: true, offers: [] });
  });

  it('ربط FazerCards فوق صف الـseed القديم يصحّح العنوان المُخمَّن إلى العنوان الموثّق، ولا يحفظ سريًا', async () => {
    prisma.provider.findUnique.mockResolvedValueOnce({ id: 'prov-f', code: 'fazercards', baseUrl: 'https://api.fazercards.com/v1', extraConfig: {} });
    await service.connect({ code: 'fazercards', apiKey: ` ${token} `, dailyLimit: 20 }, 'owner');
    const data = prisma.provider.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ baseUrl: 'https://api.fzr.cards/api/v2', apiKeyEnc: `enc(${token.length})`, extraConfig: { dailyLimit: 20 } });
    expect(data).not.toHaveProperty('apiSecretEnc');
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'providers.reconnect' }) });
  });

  describe('ربط Reloadly (معرّف + مفتاح سري)', () => {
    const secret = `sec-${randomUUID()}`;

    it('يحفظ المعرّف والسري مشفّرين مع وضع التجربة، ولا يعيد أيًّا منهما', async () => {
      prisma.provider.findUnique.mockResolvedValueOnce(null);
      const res = await service.connect({ code: 'reloadly', apiKey: ` ${token} `, apiSecret: ` ${secret} `, sandbox: true, dailyLimit: 20 }, 'owner');

      expect(crypto.encrypt).toHaveBeenCalledWith(token);
      expect(crypto.encrypt).toHaveBeenCalledWith(secret);
      expect(prisma.provider.create.mock.calls[0][0].data).toMatchObject({
        code: 'reloadly', name: 'Reloadly', baseUrl: 'https://topups.reloadly.com',
        apiKeyEnc: `enc(${token.length})`, apiSecretEnc: `enc(${secret.length})`,
        extraConfig: { sandbox: true, dailyLimit: 20 },
      });
      expect(JSON.stringify(res)).not.toContain(token);
      expect(JSON.stringify(res)).not.toContain(secret);
      expect(res).not.toHaveProperty('apiSecretEnc');
    });

    it('إلغاء وضع التجربة عند إعادة الربط يعيد الخادم الحقيقي', async () => {
      prisma.provider.findUnique.mockResolvedValueOnce({ id: 'prov-r', code: 'reloadly', extraConfig: { sandbox: true } });
      await service.connect({ code: 'reloadly', apiKey: token, apiSecret: secret }, 'owner');
      expect(prisma.provider.update.mock.calls[0][0].data.extraConfig).toMatchObject({ sandbox: false });
    });

    it('بلا مفتاح سري: 400 واضح ولا حفظ', async () => {
      const err = await service.connect({ code: 'reloadly', apiKey: token }, 'owner').catch((e) => e);
      expect(err.getStatus()).toBe(400);
      expect(err.getResponse()).toMatchObject({ error: 'API_SECRET_REQUIRED' });
      expect(prisma.provider.create).not.toHaveBeenCalled();
      expect(prisma.provider.update).not.toHaveBeenCalled();
    });

    it('GamesDrop لا يحفظ سريًا ولا علامة تجربة', async () => {
      prisma.provider.findUnique.mockResolvedValueOnce(null);
      await service.connect({ code: 'gamesdrop', apiKey: token, apiSecret: secret, sandbox: true }, 'owner');
      const data = prisma.provider.create.mock.calls[0][0].data;
      expect(data).not.toHaveProperty('apiSecretEnc');
      expect(data.extraConfig).not.toHaveProperty('sandbox');
    });

    it('رفض Reloadly للمفاتيح يظهر بسببه ورمزه', async () => {
      adapter.getBalance.mockRejectedValue(new ProviderHttpError('Reloadly auth failed', 401, { errorCode: 'INVALID_CREDENTIALS' }, false));
      const res = await service.status('prov-1');
      expect(res.problem).toEqual({ reason: 'invalid_token', code: 'INVALID_CREDENTIALS' });
    });
  });

  it('a token GamesDrop refuses shows as not connected', async () => {
    adapter.getBalance.mockRejectedValue(new Error('401'));
    const res = await service.status('prov-1');
    expect(res).toMatchObject({ connected: false, balance: null, problem: { reason: 'unexpected', code: null } });
    expect(prisma.provider.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isHealthy: false }) }));
  });

  it('status says why GamesDrop refused, without ever echoing the token', async () => {
    adapter.getBalance.mockRejectedValue(
      new ProviderHttpError('GamesDropAdapter 401', 401, { error: { code: 'INVALID_TOKEN', message: token } }, false),
    );
    const res = await service.status('prov-1');
    expect(res.problem).toEqual({ reason: 'invalid_token', code: 'INVALID_TOKEN' });
    expect(JSON.stringify(res)).not.toContain(token);
  });

  it('a connected supplier has no problem', async () => {
    const res = await service.status('prov-1');
    expect(res).toMatchObject({ connected: true, problem: null });
  });

  describe('connectionProblem', () => {
    it.each([
      [new ProviderHttpError('x', 401, { error: { code: 'INVALID_TOKEN' } }, false), { reason: 'invalid_token', code: 'INVALID_TOKEN' }],
      [new ProviderHttpError('x', 200, { error: 'INVALID_TOKEN' }, false), { reason: 'invalid_token', code: 'INVALID_TOKEN' }],
      [new ProviderHttpError('x', 403, '<html>blocked</html>', false), { reason: 'forbidden', code: '403' }],
      [new ProviderHttpError('Timed out after 15000ms', null, null, true), { reason: 'timeout', code: null }],
      [new ProviderHttpError('fetch failed', null, null, true), { reason: 'unreachable', code: null }],
      [new ProviderHttpError('x', 503, { error: { code: 'SERVICE_UNAVAILABLE' } }, true), { reason: 'supplier_error', code: 'SERVICE_UNAVAILABLE' }],
      [new ProviderHttpError('x', 400, { error: { code: 'not a <code>' } }, false), { reason: 'unexpected', code: '400' }],
      [new Error('boom'), { reason: 'unexpected', code: null }],
    ])('%#: %o', (err, expected) => {
      expect(connectionProblem(err)).toEqual(expected);
    });
  });

  it('catalog search marks offers already linked to a product', async () => {
    prisma.productProvider.findMany.mockResolvedValueOnce([{ providerSku: '102', productId: 'p9' }]);
    const res = await service.catalog('prov-1', { search: 'PUBG' });
    expect(adapter.searchCatalog).toHaveBeenCalledWith({ apiKey: token }, { search: 'PUBG' });
    expect(res.offers.map((o) => o.linkedProductId)).toEqual([null, 'p9']);
  });

  it('a new link starts with automatic delivery OFF', async () => {
    await service.link('prov-1', { productId: 'p1', providerSku: '101', providerCost: 0.99 }, 'owner');
    expect(prisma.productProvider.upsert.mock.calls[0][0].create).toMatchObject({ isActive: false, providerCost: 0.99 });
    expect(prisma.product.update).not.toHaveBeenCalled();
  });

  it('auto delivery on switches the product to the supplier; off puts it back to manual', async () => {
    prisma.productProvider.findUnique.mockResolvedValue({ id: 'link-1', productId: 'p1', provider: { isActive: true } });
    prisma.productProvider.count.mockResolvedValueOnce(1);
    await service.setAuto('link-1', true, 'owner');
    expect(prisma.productProvider.update).toHaveBeenCalledWith({ where: { id: 'link-1' }, data: { isActive: true } });
    expect(prisma.product.update).toHaveBeenLastCalledWith({ where: { id: 'p1' }, data: { delivery: 'AUTO_PROVIDER' } });

    prisma.productProvider.count.mockResolvedValueOnce(0);
    await service.setAuto('link-1', false, 'owner');
    expect(prisma.product.update).toHaveBeenLastCalledWith({ where: { id: 'p1' }, data: { delivery: 'MANUAL' } });
  });

  it('re-enabling auto delivery clears the «charged above the cap» stop for that supplier only', async () => {
    prisma.productProvider.findUnique.mockResolvedValue({ id: 'link-1', productId: 'p1', providerId: 'prov-1', provider: { isActive: true } });
    await service.setAuto('link-1', true, 'owner');
    // الأول: علامة «اختفى» التي وضعها الاستيراد تزول بقرار المالك؛ الثاني: علامة تجاوز الحد
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
    expect(prisma.$executeRaw.mock.calls[0].slice(1)).toEqual(['prov-1', 'p1']);
    expect(prisma.$executeRaw.mock.calls[1].slice(1)).toEqual(['supplierCapStop', 'prov-1', 'p1', 'supplierCapStop']);
    prisma.$executeRaw.mockClear();
    await service.setAuto('link-1', false, 'owner');
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRaw.mock.calls[0][0].join('?')).toContain('supplierLinkGone');
  });

  it('unlinking remembers the supplier on the product so the top-ups import never relinks it', async () => {
    prisma.productProvider.findUnique.mockResolvedValue({ id: 'link-1', productId: 'p1', providerId: 'prov-be', providerSku: 'topups:c:o', provider: { isActive: true } });
    prisma.productProvider.delete = jest.fn().mockResolvedValue({});
    await service.unlink('link-1', 'owner');
    const call = prisma.$executeRaw.mock.calls.find((c: unknown[]) => (c[0] as string[]).join('?').includes('supplierUnlinked'));
    expect(call).toBeDefined();
    expect(call.slice(1)).toEqual(['prov-be', expect.stringContaining('topups:c:o'), 'p1']);
  });

  it('re-enabling shows the product again only when this stop alone hid it', async () => {
    prisma.productProvider.findUnique.mockResolvedValue({ id: 'link-1', productId: 'p1', providerId: 'prov-1', provider: { isActive: true } });
    prisma.productProvider.count.mockResolvedValue(1);
    prisma.product.findUnique.mockResolvedValueOnce({ isActive: false, metadata: { supplierCapStop: { 'prov-1': { hidProduct: true } } } });
    await service.setAuto('link-1', true, 'owner');
    expect(prisma.product.update).toHaveBeenLastCalledWith({ where: { id: 'p1' }, data: { delivery: 'AUTO_PROVIDER', isActive: true } });

    // أخفاه المالك بنفسه أيضًا: يبقى مخفيًا
    prisma.product.findUnique.mockResolvedValueOnce({ isActive: false, metadata: { supplierCapStop: { 'prov-1': { hidProduct: true } }, ownerHidden: true } });
    await service.setAuto('link-1', true, 'owner');
    expect(prisma.product.update).toHaveBeenLastCalledWith({ where: { id: 'p1' }, data: { delivery: 'AUTO_PROVIDER' } });
  });

  it('hiddenOnlyByCapStop: only this supplier\'s hiding mark, no other stop', () => {
    const mark = { hidProduct: true };
    expect(hiddenOnlyByCapStop({ supplierCapStop: { p: mark } }, 'p')).toBe(true);
    expect(hiddenOnlyByCapStop({ supplierCapStop: { p: { cap: 1 } } }, 'p')).toBe(false);
    expect(hiddenOnlyByCapStop({ supplierCapStop: { p: mark, q: mark } }, 'p')).toBe(false);
    expect(hiddenOnlyByCapStop({ supplierCapStop: { p: mark }, priceJumpStop: { at: 'x' } }, 'p')).toBe(false);
    expect(hiddenOnlyByCapStop(null, 'p')).toBe(false);
  });

  it('links show why the engine stopped a link (charged above the cap)', async () => {
    prisma.productProvider.findMany.mockResolvedValueOnce([{
      id: 'l1', productId: 'p1', providerSku: 'topups:a:b', providerCost: '8', isActive: false,
      product: { id: 'p1', nameAr: 'ببجي', sku: 'PUBG-60', sellPrice: '10', currency: 'USD', delivery: 'MANUAL',
        metadata: { supplierCapStop: { 'prov-1': { at: '2026-12-18T10:00:00Z', orderNumber: 'PTN-1', unitPrice: 9.5, cap: 8 }, other: { cap: 1 } } } },
    }]);
    const [l] = await service.links('prov-1');
    expect(l.capStop).toEqual({ at: '2026-12-18T10:00:00Z', orderNumber: 'PTN-1', unitPrice: 9.5, cap: 8, hidProduct: false });
  });

  it('auto delivery cannot be switched on while the supplier is off', async () => {
    prisma.productProvider.findUnique.mockResolvedValue({ id: 'link-1', productId: 'p1', provider: { isActive: false } });
    await expect(service.setAuto('link-1', true, 'owner')).rejects.toMatchObject({ response: { error: 'PROVIDER_INACTIVE' } });
  });

  it('margin is computed only when the shop and supplier currencies match', async () => {
    prisma.provider.findUnique.mockResolvedValue({ extraConfig: { currency: 'USD' } });
    prisma.productProvider.findMany.mockResolvedValue([
      { id: 'a', productId: 'p1', providerSku: '101', providerCost: '0.99', isActive: true, product: { nameAr: 'أ', sku: 'A', sellPrice: '1.50', currency: 'USD', delivery: 'AUTO_PROVIDER' } },
      { id: 'b', productId: 'p2', providerSku: '102', providerCost: '4.90', isActive: false, product: { nameAr: 'ب', sku: 'B', sellPrice: '200', currency: 'MRU', delivery: 'MANUAL' } },
    ]);
    const [a, b] = await service.links('prov-1');
    expect(a).toMatchObject({ margin: 0.51, autoDelivery: true });
    expect(b).toMatchObject({ margin: null, autoDelivery: false });
    // عملة المورّد تُقرأ مرة واحدة، لا مع كل رابط
    expect(prisma.provider.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.productProvider.findMany.mock.calls[0][0]).not.toHaveProperty('include.provider');
  });

  it('after linking, only the new link is loaded back, not every link of the supplier', async () => {
    prisma.productProvider.findMany.mockResolvedValue([
      { id: 'link-1', productId: 'p1', providerSku: '101', providerCost: '0.99', isActive: false, product: { nameAr: 'أ', sku: 'A', sellPrice: '1.50', currency: 'USD', delivery: 'MANUAL' } },
    ]);
    const row = await service.link('prov-1', { productId: 'p1', providerSku: '101', providerCost: 0.99 } as any, 'owner');
    expect(row).toMatchObject({ id: 'link-1', providerSku: '101' });
    expect(prisma.productProvider.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { providerId: 'prov-1', id: 'link-1' } }));
  });

  it('the test order reports the outcome without echoing any code', async () => {
    adapter.testOrder.mockResolvedValue({ status: 'DELIVERED', providerRef: '42', results: [{ resultType: 'code', value: 'TEST_KEY_X' }], raw: {} });
    const res = await service.testOrder('prov-1', 'owner');
    expect(res).toEqual({ ok: true, status: 'DELIVERED', providerRef: '42' });
    adapter.testOrder.mockResolvedValue({ status: 'FAILED', errorCode: 'invalid_token', errorMessage: 'bad token', retryable: false, raw: {} });
    expect(await service.testOrder('prov-1', 'owner')).toMatchObject({ ok: false, error: 'invalid_token' });
  });

  describe('تفعيل كل المتوفّر من GamesDrop', () => {
    const link = (id: string, patch: Record<string, unknown> = {}, product: Record<string, unknown> = {}) => ({
      id, providerSku: id.replace('link-', ''), providerCost: '1.03', isActive: false, ...patch,
      product: {
        id: `p-${id}`, sku: `SKU-${id}`, nameAr: `منتج ${id}`, isActive: false, delivery: 'MANUAL', sellPrice: '1.10',
        currency: 'USD', discountPercent: null, prices: [], ...product,
      },
    });

    beforeEach(() => {
      Object.setPrototypeOf(adapter, GamesDropAdapter.prototype);
      adapter.quoteOffer = jest.fn((_c: unknown, sku: string) =>
        Promise.resolve(({
          '1': { ok: true, price: 1, currency: 'USD' },
          '2': { ok: true, price: 1.2, currency: 'USD' },
          '3': { ok: false, reason: 'out_of_stock' },
          '5': { ok: true, price: 1, currency: 'USD' },
        } as Record<string, unknown>)[sku] ?? { ok: false, reason: 'not_found' }));
      const all = [
        link('link-1'),
        link('link-2'), // سعر المورّد فوق أقصى تكلفة
        link('link-3'), // نفد
        link('link-4', { isActive: true }, { isActive: true, delivery: 'AUTO_PROVIDER' }), // مفعّل من قبل
        link('link-5', {}, { prices: [{ id: 'price-5', currencyCode: 'MRU', sellPrice: '30' }] }), // سعره بالأوقية لا يغطي التكلفة
      ];
      prisma.productProvider.findMany = jest.fn((q: { where: { id?: { in: string[] } } }) =>
        Promise.resolve(q.where.id ? all.filter((l) => q.where.id!.in.includes(l.id)) : all));
      prisma.fxRate = { findMany: jest.fn().mockResolvedValue([{ quoteCurrency: 'MRU', rate: new Prisma.Decimal(39.8) }]) };
      prisma.currency = { findMany: jest.fn().mockResolvedValue([{ code: 'MRU', decimals: 2, roundingStep: new Prisma.Decimal(1) }]) };
      prisma.productPrice = { update: jest.fn() };
      service.retryDelaysMs = [0, 0];
    });

    it('checks each link at today\'s supplier price without buying, and says why each one is not ready', async () => {
      const plan = await service.activationPlan('prov-1');
      expect(Object.fromEntries(plan.items.map((i) => [i.linkId, i.status]))).toEqual({
        'link-1': 'ready', 'link-2': 'raise', 'link-3': 'out_of_stock', 'link-4': 'already', 'link-5': 'raise',
      });
      expect(plan.counts).toEqual({ ready: 1, raise: 2, out_of_stock: 1, already: 1 });
      // الأسعار التي سيضعها التفعيل تظهر للمالك قبل التأكيد
      expect(plan.items.find((i) => i.linkId === 'link-2')?.raise).toEqual({ sellPrice: 1.32, maxCost: 1.24, fixed: [] });
      expect(plan.items.find((i) => i.linkId === 'link-5')?.raise).toEqual({
        sellPrice: 1.1, maxCost: 1.03, fixed: [{ id: 'price-5', currencyCode: 'MRU', from: 30, to: 44 }],
      });
      expect(adapter.quoteOffer).toHaveBeenCalledTimes(4); // المفعّل من قبل لا يُسأل عنه
      // آلاف المفاتيح والبطاقات لا تُسأل عنها واحدًا واحدًا داخل الطلب: يفحصها الكتالوج اليومي
      expect(prisma.productProvider.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { providerId: 'prov-1', product: { deletedAt: null, NOT: { category: { slug: { in: ['pc-keys', 'intl-cards'] } } } } },
      }));
      expect(prisma.productProvider.update).not.toHaveBeenCalled();
      expect(prisma.product.update).not.toHaveBeenCalled();
    });

    it('a locked selling price is never raised by activation: left to the owner as "locked"', async () => {
      const all = [link('link-2', {}, { metadata: { priceLocked: { at: 'x', by: 'owner' } } })];
      prisma.productProvider.findMany = jest.fn(() => Promise.resolve(all));
      const plan = await service.activationPlan('prov-1');
      expect(plan.items[0]).toMatchObject({ status: 'locked', raise: null, priceLocked: true });
    });

    it('shows and switches on only the ready ones, with an audit entry', async () => {
      expect(await service.activateAvailable('prov-1', ['link-1'], 'owner')).toEqual({ activated: 1, raised: 0, skipped: [] });
      expect(prisma.productProvider.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ id: { in: ['link-1'] } }),
      }));
      expect(prisma.productProvider.update).toHaveBeenCalledTimes(1);
      expect(prisma.productProvider.update).toHaveBeenCalledWith({ where: { id: 'link-1' }, data: { isActive: true } });
      expect(prisma.product.update).toHaveBeenCalledWith({ where: { id: 'p-link-1' }, data: { delivery: 'AUTO_PROVIDER', isActive: true } });
      expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ action: 'providers.activate_available', after: { activated: 1, skus: ['SKU-link-1'], skipped: 0, raised: [] } }),
      }));
    });

    it('a supplier price above the most we pay raises our price (never lowers it), then switches it on', async () => {
      const res = await service.activateAvailable('prov-1', ['link-1', 'link-2', 'link-3'], 'owner');
      expect(res).toMatchObject({ activated: 2, raised: 1 });
      expect(res.skipped.map((x) => x.status)).toEqual(['out_of_stock']);
      expect(prisma.productProvider.update).toHaveBeenCalledWith({ where: { id: 'link-2' }, data: { isActive: true, providerCost: 1.24 } });
      expect(prisma.product.update).toHaveBeenCalledWith({
        where: { id: 'p-link-2' }, data: { delivery: 'AUTO_PROVIDER', isActive: true, sellPrice: 1.32, costPrice: 1.2 },
      });
    });

    it('a fixed ouguiya price that no longer covers the supplier is raised to the same 10% floor', async () => {
      await service.activateAvailable('prov-1', ['link-5'], 'owner');
      expect(prisma.productPrice.update).toHaveBeenCalledWith({ where: { id: 'price-5' }, data: { sellPrice: 44 } });
    });

    it('a jump of more than three times our price is not raised automatically: the owner reviews it', async () => {
      adapter.quoteOffer.mockImplementation(() => Promise.resolve({ ok: true, price: 5, currency: 'USD' }));
      const res = await service.activateAvailable('prov-1', ['link-1'], 'owner');
      expect(res).toMatchObject({ activated: 0, skipped: [{ status: 'price_rose' }] });
      expect(prisma.product.update).not.toHaveBeenCalled();
    });

    it('activation lifts the daily watch freeze and closes its notice', async () => {
      const staff = { resolve: jest.fn() };
      service = new ProviderSetupService(prisma, registry, crypto, engine, staff as any);
      service.retryDelaysMs = [0, 0];
      prisma.product.findUnique.mockResolvedValue({ metadata: { autoFrozen: { at: 'x' }, keep: 1 } });
      await service.activateAvailable('prov-1', ['link-1'], 'owner');
      expect(prisma.product.update).toHaveBeenCalledWith({
        where: { id: 'p-link-1' }, data: { delivery: 'AUTO_PROVIDER', isActive: true, metadata: { keep: 1 } },
      });
      expect(staff.resolve).toHaveBeenCalledWith('supplier.product_frozen:p-link-1');
    });

    it('nothing ready: no write at all', async () => {
      adapter.quoteOffer.mockImplementation(() => Promise.resolve({ ok: false, reason: 'out_of_stock' }));
      expect((await service.activateAvailable('prov-1', ['link-1'], 'owner')).activated).toBe(0);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('refuses while the supplier is switched off', async () => {
      prisma.provider.findUnique.mockResolvedValue({ isActive: false });
      await expect(service.activateAvailable('prov-1', ['link-1'], 'owner')).rejects.toMatchObject({ response: { error: 'PROVIDER_INACTIVE' } });
    });

    it('a supplier that keeps not answering for one offer leaves only that one off, with the reason', async () => {
      adapter.quoteOffer.mockImplementation((_c: unknown, sku: string) =>
        sku === '1'
          ? Promise.reject(new ProviderHttpError('GamesDropAdapter 429', 429, { error: 'TOO_MANY_REQUESTS' }, true))
          : Promise.resolve({ ok: true, price: 1, currency: 'USD' }));
      const plan = await service.activationPlan('prov-1');
      expect(plan.items.find((i) => i.linkId === 'link-1')).toMatchObject({ status: 'error', detail: 'TOO_MANY_REQUESTS' });
      expect(plan.items.find((i) => i.linkId === 'link-2')?.status).toBe('ready');
      expect(adapter.quoteOffer.mock.calls.filter(([, sku]: [unknown, string]) => sku === '1')).toHaveLength(3); // سؤال + إعادتان
    });

    it('a supplier that answers on the retry counts as answered', async () => {
      let first = true;
      adapter.quoteOffer.mockImplementation((_c: unknown, sku: string) => {
        if (sku === '1' && first) {
          first = false;
          return Promise.reject(new Error('busy'));
        }
        return Promise.resolve({ ok: true, price: 1, currency: 'USD' });
      });
      const plan = await service.activationPlan('prov-1');
      expect(plan.items.find((i) => i.linkId === 'link-1')?.status).toBe('ready');
    });

    it('never asks the supplier about more than two offers at once', async () => {
      let running = 0;
      let peak = 0;
      adapter.quoteOffer.mockImplementation(async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return { ok: true, price: 1, currency: 'USD' };
      });
      await service.activationPlan('prov-1');
      expect(peak).toBeLessThanOrEqual(2);
    });
  });
});
