import { PrismaClient } from '@prisma/client';
import { IntlAirtimeService } from '../../src/modules/providers/intl-airtime.service';
import { ReloadlyAdapter } from '../../src/modules/providers/adapters/reloadly.adapter';
import { ProductsService } from '../../src/modules/catalog/products.service';
import { QueryCatalogDto } from '../../src/modules/catalog/dto/catalog.dto';
import type { AirtimeOperator } from '../../src/modules/providers/intl-airtime';

/**
 * رصيد الهاتف للدول على Postgres حقيقي: الإضافة بالجملة مرتبطةً بـ Reloadly، وبوابة الظهور بحسب الرصيد
 * (للقسم ولكل منتج، ورموز PIN حتى أول تسليم)، واحترام ما أخفاه المالك أو حذفه، وقاعدة تغيّر السعر
 * المشتركة بكتابة محروسة لا تتضاعف بعد انقطاع، وقفل يمنع البوابة والمزامنة من العمل معًا.
 */
describe('International airtime from Reloadly (Postgres)', () => {
  const prisma = new PrismaClient();
  let providerId: string;
  let operators: AirtimeOperator[];
  let balance: number;

  beforeAll(() => prisma.$connect());
  afterAll(() => prisma.$disconnect());
  afterEach(() => jest.restoreAllMocks());

  const orange = (rate = 600): AirtimeOperator => ({
    operatorId: 300, name: 'Orange Senegal', country: { isoName: 'SN', name: 'Senegal' }, denominationType: 'RANGE',
    supportsLocalAmounts: true, localMinAmount: 100, localMaxAmount: 50_000, fx: { rate, currencyCode: 'XOF' }, senderCurrencyCode: 'USD',
  });
  const turkcell = (amounts = [220, 350]): AirtimeOperator => ({
    operatorId: 401, name: 'Turkcell Turkey Data', country: { isoName: 'TR', name: 'Turkey' }, denominationType: 'FIXED', data: true,
    supportsLocalAmounts: true, localFixedAmounts: amounts, fx: { rate: 34, currencyCode: 'TRY' }, senderCurrencyCode: 'USD',
  });
  const lebara: AirtimeOperator = {
    operatorId: 502, name: 'Lebara France PIN', country: { isoName: 'FR', name: 'France' }, denominationType: 'FIXED', pin: true,
    supportsLocalAmounts: false, fixedAmounts: [10, 20], fx: { rate: 0.92, currencyCode: 'EUR' }, senderCurrencyCode: 'USD',
  };
  const mattel: AirtimeOperator = {
    operatorId: 651, name: 'Mattel', country: { isoName: 'MR' }, denominationType: 'RANGE', localMinAmount: 50, localMaxAmount: 5000,
    fx: { rate: 39.8, currencyCode: 'MRU' }, senderCurrencyCode: 'USD',
  };

  beforeEach(async () => {
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    await prisma.currency.create({ data: { code: 'MRU', nameAr: 'أوقية', nameEn: 'Ouguiya', symbol: 'MRU', decimals: 0, roundingStep: 1 } });
    await prisma.fxRate.create({ data: { baseCurrency: 'USD', quoteCurrency: 'MRU', rate: 40, effectiveAt: new Date(Date.now() - 3600_000), source: 'test' } });
    providerId = (await prisma.provider.create({ data: { code: 'reloadly', name: 'Reloadly', baseUrl: 'https://x', apiKeyEnc: 'enc' } })).id;
    operators = [orange(), turkcell(), lebara, mattel];
    balance = 0;
  });

  const service = () => {
    const adapter = new ReloadlyAdapter();
    const read = jest.spyOn(adapter, 'read').mockImplementation((_c, _s, path: string) => {
      if (path === '/countries') return Promise.resolve([{ isoName: 'SN', callingCodes: ['+221'] }, { isoName: 'TR', callingCodes: ['+90'] }]) as never;
      // صفحتان من مشغّلَين: القراءة صفحةً صفحة
      const page = Number(/page=(\d+)/.exec(path)?.[1]);
      return Promise.resolve({ content: operators.slice((page - 1) * 2, page * 2), totalPages: 2 }) as never;
    });
    jest.spyOn(adapter, 'getBalance').mockImplementation(() => Promise.resolve({ balance, currency: 'USD' }));
    const registry = { credentialsFor: jest.fn(() => Promise.resolve({ adapter, creds: {}, code: 'reloadly' })) };
    const staff = {
      notify: jest.fn((n: { type: string; title: string; priority?: string }) => Promise.resolve(n && null)),
      resolve: jest.fn((key: string) => Promise.resolve(key && undefined)),
    };
    return { svc: new IntlAirtimeService(prisma as never, registry as never, staff as never), staff, read };
  };
  const nextDay = () => prisma.systemSetting.update({ where: { key: 'supplier.intl_airtime' }, data: { value: { at: '2026-01-01T00:00:00Z' } } });
  const product = (sku: string) => prisma.product.findUniqueOrThrow({ where: { sku }, include: { providers: true, prices: true } });
  const heldNotices = (staff: ReturnType<typeof service>['staff']) => staff.notify.mock.calls.filter(([n]) => n.type === 'supplier.intl_airtime.held');
  const changedOf = (r: unknown) => (r as { changed: number }).changed;

  it('adds every non-Mauritanian operator held until the balance can pay, then shows it, respecting owner hides and deletions', async () => {
    const { svc, staff, read } = service();
    const summary = await svc.run('boot');
    expect(summary).toMatchObject({ created: 10, countries: 3, gate: { open: false, reason: 'low_balance' }, complete: true });
    expect(read.mock.calls.filter(([, , p]) => (p as string).startsWith('/operators')).length).toBe(2);

    const orange1000 = await prisma.product.findUniqueOrThrow({ where: { sku: 'AIR-300-1000' }, include: { category: true, providers: true, game: true } });
    expect(orange1000).toMatchObject({
      nameAr: 'رصيد أورانج السنغال 1000 فرنك', type: 'GAME_TOPUP', delivery: 'AUTO_PROVIDER', isActive: false, maxPerOrder: 1,
    });
    expect(orange1000.category.slug).toBe('intl-airtime');
    expect(Number(orange1000.sellPrice)).toBe(1.84);
    expect(orange1000.providers[0]).toMatchObject({ providerId, providerSku: '300:1000', isActive: true });
    expect(Number(orange1000.providers[0].providerCost)).toBe(1.72);
    expect(orange1000.metadata).toMatchObject({ airtimeHeld: { reason: 'low_balance' }, cardBrand: { key: 'sn' }, area: { code: 'OP300' } });
    expect(orange1000.game).toMatchObject({ slug: 'air-sn' });
    expect((orange1000.game!.inputSchema as Array<{ regex: string }>)[0].regex).toContain('221');
    // رمز PIN: بطاقة تطلب رقم الخط، محجوبة حتى أول تسليم ناجح لرمز
    const pin = await prisma.product.findUniqueOrThrow({ where: { sku: 'AIR-502-USD10' }, include: { game: true } });
    expect(pin).toMatchObject({ type: 'GIFT_CARD', isActive: false, metadata: expect.objectContaining({ airtimeHeld: expect.objectContaining({ reason: 'pin_unverified' }) }) });
    expect(pin.game).toMatchObject({ slug: 'air-fr' });
    // موريتانيا ليست هنا
    expect(await prisma.product.count({ where: { sku: { startsWith: 'AIR-651-' } } })).toBe(0);

    // تنبيه واحد فقط مهما تكررت البوابة
    expect(heldNotices(staff)).toHaveLength(1);
    expect(heldNotices(staff)[0][0].title).toBe('قسم رصيد الدول جاهز: 10 منتجًا في 3 دولة، ويظهر للزبائن بعد شحن رصيد Reloadly بـ 10$ على الأقل');
    await svc.gate();
    await svc.run('schedule'); // في اليوم نفسه: البوابة وحدها
    expect(heldNotices(staff)).toHaveLength(1);

    // شُحن 25$: يظهر القسم إلا ما تتجاوز تكلفته نصف الرصيد (10000 ≈ 17$، 30000 ≈ 51$) ورموز PIN
    balance = 25;
    expect(changedOf(await svc.gate())).toBe(6);
    expect(await product('AIR-300-10000')).toMatchObject({ isActive: false, metadata: expect.objectContaining({ airtimeHeld: expect.objectContaining({ reason: 'low_balance' }) }) });
    expect((await product('AIR-300-30000')).isActive).toBe(false);
    expect((await product('AIR-300-5000')).isActive).toBe(true);
    expect((await product('AIR-502-USD10')).isActive).toBe(false);
    expect(staff.resolve).toHaveBeenCalledWith('supplier.intl_airtime.held');
    // رصيد يكفي: يظهر الغالي أيضًا؛ ثم ينزل الرصيد فيُحجب الغاليان وحدهما
    balance = 120;
    expect(changedOf(await svc.gate())).toBe(2);
    expect((await product('AIR-300-30000')).isActive).toBe(true);
    balance = 30;
    expect(changedOf(await svc.gate())).toBe(2);
    expect(await product('AIR-300-10000')).toMatchObject({ isActive: false, metadata: expect.objectContaining({ airtimeHeld: expect.objectContaining({ reason: 'cost_above_balance' }) }) });
    expect((await product('AIR-300-5000')).isActive).toBe(true);

    // رموز PIN: تسليم يدوي، أو تسليم عبر Reloadly بإيصال وحده، لا يثبت شيئًا؛ رمز سلّمه Reloadly فعلًا يثبت
    const user = await prisma.user.create({ data: { email: 'pin@test.local', fullName: 'T' } });
    const order = await prisma.order.create({
      data: { orderNumber: 'O-PIN-1', userId: user.id, status: 'COMPLETED', currency: 'USD', baseCurrency: 'USD', fxRate: 1, subtotal: 11, total: 11, totalBase: 11 },
    });
    const pinItem = (fulfilledByProviderId: string | null) => prisma.orderItem.create({
      data: {
        orderId: order.id, productId: pinId, productNameAr: 'x', productNameEn: 'x', quantity: 1, fulfilledByProviderId,
        unitPrice: 11, unitCost: 10, lineTotal: 11, status: 'DELIVERED', deliveredAt: new Date(),
      },
    });
    const pinId = (await product('AIR-502-USD10')).id;
    const manual = await pinItem(providerId);
    await prisma.orderResult.create({ data: { orderItemId: manual.id, resultType: 'code', valueEnc: 'enc', providerRef: 'manual' } });
    const receiptOnly = await pinItem(providerId);
    await prisma.orderResult.create({ data: { orderItemId: receiptOnly.id, resultType: 'receipt', valueEnc: 'enc', providerRef: '9002' } });
    const otherProvider = await pinItem(null);
    await prisma.orderResult.create({ data: { orderItemId: otherProvider.id, resultType: 'code', valueEnc: 'enc', providerRef: '9003' } });
    await svc.gate();
    expect((await product('AIR-502-USD10')).isActive).toBe(false);
    const real = await pinItem(providerId);
    await prisma.orderResult.create({ data: { orderItemId: real.id, resultType: 'code', valueEnc: 'enc', providerRef: '9004' } });
    await svc.gate();
    expect((await product('AIR-502-USD10')).isActive).toBe(true);
    // 20$ (حدّ شرائه 20.6) فوق نصف الرصيد (15): يبقى محجوبًا
    expect((await product('AIR-502-USD20')).isActive).toBe(false);

    // المالك أخفى منتجًا وحذف آخر؛ نفد الرصيد ثم عاد: المخفي يبقى مخفيًا، والمحذوف لا يعود
    await prisma.product.update({ where: { sku: 'AIR-300-500' }, data: { isActive: false } });
    await prisma.product.update({ where: { sku: 'AIR-300-1000' }, data: { deletedAt: new Date() } });
    balance = 3;
    await svc.gate();
    expect((await product('AIR-300-500')).metadata).not.toHaveProperty('airtimeHeld');
    expect(heldNotices(staff)).toHaveLength(2);
    balance = 120;
    await svc.gate();
    expect((await product('AIR-300-500')).isActive).toBe(false);
    await nextDay();
    expect(await svc.run('schedule')).toMatchObject({ created: 0 });
    expect(await product('AIR-300-1000')).toMatchObject({ deletedAt: expect.any(Date) });

    // المتجر يجمّع بالدولة ثم المشغّل
    const products = new ProductsService(prisma as never, {} as never);
    const countries = await products.cardBrands(Object.assign(new QueryCatalogDto(), { category: 'intl-airtime' }));
    expect(countries.data.map((c) => c.key).sort()).toEqual(['fr', 'sn', 'tr']);
    expect(await products.brandAreas('tr', 'intl-airtime')).toMatchObject({
      nameAr: 'تركيا', areas: [{ code: 'OP401', nameAr: 'تركسل — باقة إنترنت', count: 2 }],
    });
  });

  it('follows the shared price rule: raises on a cost rise, stops a locked price at cost, never lowers, pauses what is no longer offered', async () => {
    balance = 100;
    const { svc, staff } = service();
    await svc.run('boot');
    // المالك جمّد سعر منتج، ووضع سعرًا ثابتًا بالأوقية لآخر
    const locked = await product('AIR-300-5000');
    await prisma.product.update({ where: { id: locked.id }, data: { metadata: { ...(locked.metadata as object), priceLocked: { at: 'x', by: null } } } });
    const o1000 = await product('AIR-300-1000');
    await prisma.productPrice.create({ data: { productId: o1000.id, currencyCode: 'MRU', sellPrice: 80 } });

    // اليوم التالي: الفرنك أغلى بـ 25% (600 ← 480)، وتركسل حذف فئة 350
    operators = [orange(480), turkcell([220]), lebara, mattel];
    await nextDay();
    expect(await svc.run('schedule')).toMatchObject({ raised: 5, stopped: 1, gone: 1, created: 0 });

    const raised = await product('AIR-300-1000');
    expect(Number(raised.costPrice)).toBe(2.0834);
    expect(Number(raised.sellPrice)).toBeGreaterThanOrEqual(2.3);
    expect(Number(raised.sellPrice)).toBeLessThanOrEqual(2.31);
    // 80 أوقية × نسبة الرفع (≈ 1.25) مقرّبة لأعلى بوحدة كاملة
    expect(Number(raised.prices[0].sellPrice)).toBe(101);
    expect(raised.isActive).toBe(true);
    expect(Number(raised.providers[0].providerCost)).toBeGreaterThanOrEqual(2.0834);
    expect(Number(raised.providers[0].providerCost)).toBeLessThan(Number(raised.sellPrice));

    // السعر المجمّد لم يتغيّر، والتكلفة (10.4167) بلغته (9.17): يتوقف البيع، وتبقى علامة التجميد
    const l = await product('AIR-300-5000');
    expect(Number(l.sellPrice)).toBe(Number(locked.sellPrice));
    expect(l).toMatchObject({ isActive: false, metadata: expect.objectContaining({ lockedStop: expect.any(Object), priceLocked: expect.any(Object) }) });
    expect(await product('AIR-401-350')).toMatchObject({ isActive: false, metadata: expect.objectContaining({ airtimeGone: expect.any(Object) }) });
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.intl_airtime.prices', priority: 'HIGH' }));

    // تشغيل ثانٍ بلا تغيّر: لا رفع مرة أخرى
    await nextDay();
    expect(await svc.run('schedule')).toMatchObject({ raised: 0 });
    expect(Number((await product('AIR-300-1000')).prices[0].sellPrice)).toBe(101);

    // الفرنك رخص من جديد (600): تنبيه فقط، لا يُخفَّض سعر؛ والمجمّد يعود للبيع، وفئة تركسل رجعت
    operators = [orange(600), turkcell(), lebara, mattel];
    await nextDay();
    expect(await svc.run('schedule')).toMatchObject({ dropped: 5, resumed: 1, back: 1, raised: 0 });
    expect(Number((await product('AIR-300-1000')).sellPrice)).toBe(Number(raised.sellPrice));
    expect((await product('AIR-300-5000')).isActive).toBe(true);
    expect((await product('AIR-401-350')).isActive).toBe(true);

    // مشغّل اختفى من Reloadly كليًا: منتجاته تتوقف
    operators = [orange(600), lebara, mattel];
    await nextDay();
    await svc.run('schedule');
    expect(await prisma.product.count({ where: { sku: { startsWith: 'AIR-401-' }, isActive: false } })).toBe(2);
  });

  it('a vanished operator is paused even when Reloadly gift cards (gc: links) live in another category', async () => {
    balance = 100;
    const { svc } = service();
    await svc.run('boot');
    // بطاقة هدايا من Reloadly نفسه في قسم آخر: رمزها عند المورّد `gc:<productId>:<القيمة>` لا رقم مشغّل
    const cards = await prisma.category.create({ data: { slug: 'intl-cards', nameAr: 'بطاقات', nameEn: 'Cards' } });
    const card = await prisma.product.create({
      data: {
        sku: 'RL-GC-1', nameAr: 'بطاقة', nameEn: 'Card', type: 'GIFT_CARD', delivery: 'AUTO_PROVIDER', categoryId: cards.id, currency: 'USD', costPrice: 9, sellPrice: 11,
        providers: { create: { providerId, providerSku: 'gc:1234:10', providerCost: 10 } },
      },
    });
    // تركسل اختفى من Reloadly كليًا
    operators = [orange(), lebara, mattel];
    await nextDay();
    expect(await svc.run('schedule')).toMatchObject({ complete: true, gone: 2 });
    expect(await prisma.product.count({ where: { sku: { startsWith: 'AIR-401-' }, isActive: false } })).toBe(2);
    // البطاقة في قسمها لا تُمسّ
    expect(await prisma.product.findUniqueOrThrow({ where: { id: card.id } })).toMatchObject({ isActive: true });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: card.id } })).metadata).toBeNull();
  });

  it('an interrupted raise is rolled back whole, so the next run raises once (no compounding)', async () => {
    balance = 100;
    const { svc } = service();
    await svc.run('boot');
    const p = await product('AIR-300-1000');
    await prisma.productPrice.create({ data: { productId: p.id, currencyCode: 'MRU', sellPrice: 80 } });
    operators = [orange(480), turkcell(), lebara, mattel];
    await nextDay();

    // الانقطاع بعد كتابة سعر البيع والتكلفة وقبل الأسعار الثابتة: المعاملة كلها تُلغى
    const real = prisma.$transaction.bind(prisma) as (fn: (tx: unknown) => Promise<unknown>, o?: unknown) => Promise<unknown>;
    let crash = true;
    const tx = jest.spyOn(prisma, '$transaction').mockImplementation(((fn: (tx: unknown) => Promise<unknown>, o?: unknown) => real(async (tx) => {
      const proxy = new Proxy(tx as object, {
        get(t, k) {
          if (k === '$executeRaw' && crash) {
            return () => {
              crash = false;
              throw new Error('process died');
            };
          }
          return (t as Record<string | symbol, unknown>)[k];
        },
      });
      return fn(proxy);
    }, o)) as never);
    await expect(svc.run('schedule')).rejects.toThrow('process died');
    const after = await product('AIR-300-1000');
    expect(Number(after.sellPrice)).toBe(1.84);
    expect(Number(after.costPrice)).toBe(1.6667);
    expect(Number(after.prices[0].sellPrice)).toBe(80);
    tx.mockRestore();

    // القفل تحرّر رغم الانقطاع، والتشغيل التالي يرفع مرة واحدة فقط (قيم أورانج الست)
    expect(await svc.run('schedule')).toMatchObject({ raised: 6 });
    expect(Number((await product('AIR-300-1000')).prices[0].sellPrice)).toBe(101);
    await nextDay();
    await svc.run('schedule');
    expect(Number((await product('AIR-300-1000')).prices[0].sellPrice)).toBe(101);
  });

  it('price writes are guarded by the current row: changed, locked, deleted or inactive rows are never raised', async () => {
    balance = 100;
    const { svc } = service();
    await svc.run('boot');
    const ids = await Promise.all(['AIR-300-500', 'AIR-300-1000', 'AIR-300-3000', 'AIR-300-5000'].map(async (s) => (await product(s)).id));
    const fixed = await prisma.productPrice.create({ data: { productId: ids[3], currencyCode: 'MRU', sellPrice: 400, isActive: false } });
    // بعد القراءة: المالك غيّر سعر الأول، وجمّد الثاني، وحذف الثالث
    await prisma.product.update({ where: { id: ids[0] }, data: { sellPrice: 0.99 } });
    const m = (await product('AIR-300-1000')).metadata as object;
    await prisma.product.update({ where: { id: ids[1] }, data: { metadata: { ...m, priceLocked: { at: 'x', by: null } } } });
    await prisma.product.update({ where: { id: ids[2] }, data: { deletedAt: new Date() } });
    const raise = (id: string, from: number, fixedTo: Array<{ id: string; currencyCode: string; from: number; to: number }> = []) =>
      ({ productId: id, from, sellPrice: 99, cost: 50, fixed: fixedTo, limit: 60 });
    const done = await (svc as unknown as { writePrices: (pid: string, r: unknown[]) => Promise<Set<string>> }).writePrices(providerId, [
      raise(ids[0], 0.92), raise(ids[1], 1.84), raise(ids[2], 5.5), raise(ids[3], 9.17, [{ id: fixed.id, currencyCode: 'MRU', from: 400, to: 999 }]),
    ]);
    expect(done.size).toBe(1);
    expect(Number((await product('AIR-300-500')).sellPrice)).toBe(0.99);
    expect(Number((await product('AIR-300-1000')).sellPrice)).toBe(1.84);
    expect(Number((await product('AIR-300-3000')).sellPrice)).toBe(5.5);
    // الرابع رُفع، وسعره الثابت الموقوف لم يُمسّ
    expect(Number((await product('AIR-300-5000')).sellPrice)).toBe(99);
    expect(Number((await prisma.productPrice.findUniqueOrThrow({ where: { id: fixed.id } })).sellPrice)).toBe(400);
  });

  it('flags are set on the current row: a concurrent hold or price lock is never overwritten, and gate and sync never run together', async () => {
    const { svc } = service();
    await svc.run('boot'); // كل شيء محجوب (الرصيد صفر)
    const p = await product('AIR-401-350');
    // بين قراءة المزامنة وكتابتها: المالك جمّد السعر (والمنتج ما زال محجوبًا لنقص الرصيد)
    await prisma.product.update({ where: { id: p.id }, data: { metadata: { ...(p.metadata as object), priceLocked: { at: 'x', by: null } } } });
    const flags = svc as unknown as {
      setFlag: (ids: string[], k: string, i: object, w: string) => Promise<number>; clearFlag: (ids: string[], k: string) => Promise<number>;
    };
    await flags.setFlag([p.id], 'airtimeGone', { reason: 'not_offered' }, 'ours');
    await flags.clearFlag([p.id], 'airtimeGone');
    // رُفعت علامة الاختفاء، لكن الحجب والتجميد باقيان والمنتج مخفي
    expect(await product('AIR-401-350')).toMatchObject({
      isActive: false, metadata: expect.objectContaining({ airtimeHeld: expect.any(Object), priceLocked: expect.any(Object) }),
    });
    expect((await product('AIR-401-350')).metadata).not.toHaveProperty('airtimeGone');

    // قفل حيّ (عمل آخر جارٍ، ولو في عملية أخرى): البوابة والمزامنة تتخطّيان
    await prisma.systemSetting.create({ data: { key: 'supplier.intl_airtime.lock', value: { by: 'other' }, group: 'providers' } });
    balance = 100;
    expect(await svc.gate()).toEqual({ skipped: 'running' });
    expect(await svc.run('manual')).toEqual({ skipped: 'running' });
    expect((await product('AIR-401-350')).isActive).toBe(false);
    // قفل ميت (لم يُجدَّد منذ ساعة): يُؤخذ
    await prisma.$executeRaw`UPDATE system_settings SET "updatedAt" = now() - interval '2 hours' WHERE key = 'supplier.intl_airtime.lock'`;
    expect(changedOf(await svc.gate())).toBeGreaterThan(0);
    expect(await prisma.systemSetting.findUnique({ where: { key: 'supplier.intl_airtime.lock' } })).toBeNull();

    // بوابة ومزامنة متزامنتان: واحدة تعمل والأخرى تتخطّى
    await nextDay();
    const [a, b] = await Promise.all([svc.run('schedule'), svc.gate()]);
    expect([a, b].filter((x) => (x as { skipped?: string }).skipped === 'running')).toHaveLength(1);
  });

  it('an owner unlock of a locked-stop product resumes it in the same run as the raise; a locked cost is not recorded after an unlock', async () => {
    balance = 100;
    const { svc } = service();
    await svc.run('boot');
    const p = await product('AIR-300-5000');
    await prisma.product.update({ where: { id: p.id }, data: { metadata: { ...(p.metadata as object), priceLocked: { at: 'x', by: null } } } });
    operators = [orange(480), turkcell(), lebara, mattel];
    await nextDay();
    await svc.run('schedule');
    expect((await product('AIR-300-5000')).isActive).toBe(false);
    // المالك فكّ التجميد (الشارة تبقى كما هي حتى التشغيل التالي)، والتكلفة غلت مرة أخرى
    const stopped = await product('AIR-300-5000');
    const { priceLocked: _unlocked, ...rest } = stopped.metadata as Record<string, unknown>;
    void _unlocked;
    await prisma.product.update({ where: { id: p.id }, data: { metadata: rest as object } });
    operators = [orange(400), turkcell(), lebara, mattel];
    await nextDay();
    await svc.run('schedule');
    const after = await product('AIR-300-5000');
    expect(Number(after.sellPrice)).toBeGreaterThan(Number(stopped.sellPrice));
    expect(after.isActive).toBe(true);
    expect(after.metadata).not.toHaveProperty('lockedStop');

    // تكلفة حُسبت والسعر مجمّد لا تُكتب إن فُكّ التجميد في الأثناء (فيرى التشغيل التالي الغلاء ويرفع)
    const writeCosts = (svc as unknown as { writeCosts: (c: unknown[]) => Promise<void> }).writeCosts.bind(svc);
    await writeCosts([{ productId: p.id, cost: 99, locked: true }]);
    expect(Number((await product('AIR-300-5000')).costPrice)).toBe(Number(after.costPrice));
    await writeCosts([{ productId: p.id, cost: 99, locked: false }]);
    expect(Number((await product('AIR-300-5000')).costPrice)).toBe(99);
  });
});
