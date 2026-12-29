import { catalogTerms, escapeCatalogWord } from '../../src/modules/catalog/catalog-terms';
import { ProductsService, searchWords } from '../../src/modules/catalog/products.service';

describe('البحث الموحّد في الكتالوج', () => {
  it.each(['orido', 'oredoo', 'ooredoo', 'OrIdOo', 'أُورِيـدُو', 'اوريدو'])('يتعرّف على %s', (input) => {
    expect(catalogTerms(input)).toEqual([expect.objectContaining({ names: expect.arrayContaining(['Ooredoo']) })]);
    expect(JSON.stringify(searchWords(input))).toContain('"contains":"Ooredoo"');
  });

  it.each(['رصيد', 'رصيد الهاتف', 'رصيد هاتف', 'شحن رصيد الهاتف', 'mobile top up', 'crédit téléphone'])('يصل إلى الرصيد المحلي والدولي عند طلب %s', (input) => {
    const query = JSON.stringify(searchWords(input));
    expect(query).toContain('"intl-airtime"');
    expect(query).toContain('"mobile-topup"');
    expect(query).not.toContain('"contains":"هاتف"');
  });

  it.each([
    ['Orange Tunisie', 'Orange'], ['أورنج تونس', 'Orange'],
    ['orido tn', 'Ooredoo'], ['اوريدو تونسية', 'Ooredoo'],
  ])('يفصل مشغّل %s عن البلد ويشترط الاثنين', (input, operator) => {
    const terms = catalogTerms(input);
    expect(terms).toHaveLength(2);
    expect(terms[0].names).toContain(operator);
    expect(terms[1].names).toContain('Tunisia');
    expect(searchWords(input).AND).toHaveLength(2);
  });

  it.each(['إتصالات تونس', 'Tunisie Télécom', 'تونس تيليكوم'])('يربط %s باسم المشغّل الصحيح', (input) => {
    expect(catalogTerms(input)).toEqual([{ names: ['Tunisie Telecom', 'اتصالات تونس'] }]);
  });

  it('يدعم صيغة الجمع وأرقام القيمة العربية ويفصل الكلمات عن البدائل', () => {
    const q = catalogTerms('الشبكات التونسية ١٠');
    expect(q[0].phone).toBe(true);
    expect(q[1].names).toContain('Tunisia');
    expect(q[2].names).toContain('10');
    expect(catalogTerms('ببجي ۶۰')[1].names).toContain('60');
    expect(catalogTerms('تيكتوك')[0].names).toContain('TikTok');
  });

  it('يبقي البحث الإداري حرفيًا ويقيّد عدد الشروط ويتعامل مع المحارف الخاصة كنص', () => {
    expect(JSON.stringify(searchWords('orido', false))).not.toContain('Ooredoo');
    expect(escapeCatalogWord('50%_\\')).toBe('50\\%\\_\\\\');
    expect(catalogTerms('1 2 3 4 5 6 7 8 9')).toHaveLength(6);
    expect(catalogTerms('   ')).toHaveLength(0);
  });

  it('يفرض البلد والمشغّل والظهور والعملة فوق مرادفات البحث العام', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      product: { findMany, count: jest.fn().mockResolvedValue(0) },
      $transaction: (queries: Promise<unknown>[]) => Promise.all(queries),
    };
    const pricing = { assertSupported: jest.fn().mockResolvedValue(undefined), pricingContext: jest.fn().mockResolvedValue({}) };
    const service = new ProductsService(prisma as never, pricing as never);
    await service.findAllPublic({
      category: 'intl-airtime', area: 'OP123', brand: 'tn', search: 'orido تونس',
      currency: 'MRU', limit: 20, page: 1, skip: 0, order: 'asc',
    });
    expect(pricing.assertSupported).toHaveBeenCalledWith('MRU');
    const query = findMany.mock.calls[0][0];
    expect(query.where).toMatchObject({ isActive: true, deletedAt: null, category: { slug: 'intl-airtime' } });
    expect(query.where.AND).toHaveLength(4);
    expect(query.where.AND[0]).toEqual({ metadata: { path: ['cardBrand', 'key'], equals: 'tn' } });
    expect(query.where.AND[1]).toEqual({ metadata: { path: ['area', 'code'], equals: 'OP123' } });
    expect(query.where.AND[2].OR).toContainEqual({ metadata: { path: ['area', 'en'], string_contains: 'Ooredoo', mode: 'insensitive' } });
    expect(query.where.AND[3]).toEqual({ metadata: { path: ['cardBrand', 'key'], equals: 'tn' } });
    expect(query.include.prices.where).toEqual({ currencyCode: 'MRU', isActive: true });
  });

  it.each([
    ['Mali', 'ml'], ['مالي', 'ml'], ['Somalia', 'so'], ['Algérie', 'dz'], ['Tunisie', 'tn'], ['موريتانيا', 'mr'],
  ])('يشترط تطابق مفتاح البلد %s في قائمة الرصيد والتجميع والعدّ فقط', async (input, key) => {
    expect(searchWords(input, true, true).AND).toEqual([{ metadata: { path: ['cardBrand', 'key'], equals: key } }]);
    expect(JSON.stringify(searchWords(input))).not.toContain('metadata');
    const raw = jest.fn().mockResolvedValue([]);
    const service = new ProductsService({ $queryRaw: raw } as never, {} as never);
    await service.cardBrands({ category: 'intl-airtime', search: input, limit: 20, page: 1, skip: 0, order: 'asc' });
    expect(raw).toHaveBeenCalledTimes(2);
    for (const [, from] of raw.mock.calls) {
      expect(from.sql).toContain("p.metadata->'cardBrand'->>'key' = ?");
      expect(from.sql).not.toContain('ILIKE');
      expect(from.values).toContain(key);
    }
  });

  it('يحفظ اسم تونس الفرنسي ولا يبحث في تفاصيل الشبكات خارج رصيد الدول', () => {
    expect(catalogTerms('تونس')[0].names).toContain('Tunisie');
    expect(JSON.stringify(searchWords('orido'))).not.toContain('metadata');
    expect(JSON.stringify(searchWords('orido', true, true))).toContain('["area","ar"]');
  });

  it('يبحث في الشبكة وبلدها في استعلام التجميع والعدّ مع ربط النص كقيم', async () => {
    const raw = jest.fn().mockResolvedValue([]);
    const service = new ProductsService({ $queryRaw: raw } as never, {} as never);
    await service.cardBrands({ category: 'intl-airtime', search: 'orido تونس 10%', limit: 20, page: 1, skip: 0, order: 'asc' });
    expect(raw).toHaveBeenCalledTimes(2);
    for (const [, from] of raw.mock.calls) {
      expect(from.sql).toContain('p."deletedAt" IS NULL');
      expect(from.sql).toContain('p."isActive" = true');
      expect(from.sql).not.toContain('Ooredoo');
      expect(from.values).toEqual(expect.arrayContaining(['intl-airtime', '%Ooredoo%', 'tn', '%10\\%%']));
    }
  });
});

describe('اقتراحات متعددة اللغات', () => {
  it.each(['gata','جاتا','جتا','قراند','جراند','grand theft'])('يعرف %s باسم اللعبة الحقيقي', input => {
    expect(catalogTerms(input)[0].names).toContain('Grand Theft Auto');
    const query = JSON.stringify(searchWords(input));
    expect(query).toContain('Grand Theft Auto');
    expect(query).not.toContain('"contains":"GTA"');
  });
  it.each([['بطاقة ماستركارد','Mastercard'], ['carte visa','Visa'], ['اشتراك كلاود','Claude'], ['شات جي بي تي','ChatGPT'], ['spotify','Spotify']])('يفهم %s', (input, name) => {
    expect(catalogTerms(input).some(term => term.names.includes(name))).toBe(true);
  });
  it('اقتراح بداية الكلمة لا يعثر على Lagrange عند كتابة gran', () => {
    const query = JSON.stringify(searchWords('gran', true, false, true));
    expect(query).toContain('"startsWith":"gran"');
    expect(query).toContain('"contains":" gran"');
    expect(query).not.toContain('"contains":"gran"');
  });
});

describe('أسماء فيفا كما يكتبها الزبون', () => {
  it.each(['ea sports fc mobile', 'FIFA Mobile', 'فيفا موبايل'])('%s يبحث عن FC Mobile', (input) => {
    expect(catalogTerms(input)).toEqual([{ names: ['FC Mobile'] }]);
  });

  it.each(['fifa26', 'FIFA 26', 'فيفا 26', 'ea sports fc 26'])('%s يبحث عن FC 26', (input) => {
    expect(catalogTerms(input)).toEqual([{ names: ['FC 26'] }]);
  });
});

describe('تخزين علامات البطاقات', () => {
  it('طلبان متطابقان يمسحان الجدول مرة واحدة، وبحث مختلف يمسحه من جديد', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
    const service = new ProductsService(prisma as never, {} as never);
    const query = { limit: 20, page: 1, skip: 0, order: 'asc' as const };
    await service.cardBrands(query);
    await service.cardBrands(query);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2); // الصفحة وعددها
    await service.cardBrands({ ...query, search: 'steam' });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(4);
  });
});
