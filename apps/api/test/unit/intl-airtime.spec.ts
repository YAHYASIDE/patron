import {
  airtimeGate, airtimePriceRule, airtimeSku, callingCodes, countryName, currentCost, kindOf, niceRound, operatorAr, operatorBase,
  phoneRegex, phoneSchema, planOperator, rangeLadder, type AirtimeOperator, type PriceRuleInput,
} from '../../src/modules/providers/intl-airtime';

const AT = '2026-12-18T00:00:00.000Z';

/** مشغّلون بأشكال Reloadly الحقيقية (من إحصاء 18 ديسمبر 2026). */
const orangeSn: AirtimeOperator = {
  operatorId: 300, name: 'Orange Senegal', country: { isoName: 'SN', name: 'Senegal' }, denominationType: 'RANGE',
  supportsLocalAmounts: true, localMinAmount: 100, localMaxAmount: 50_000, minAmount: 0.17, maxAmount: 83,
  fx: { rate: 600, currencyCode: 'XOF' }, destinationCurrencyCode: 'XOF', senderCurrencyCode: 'USD',
};
const turkcellData: AirtimeOperator = {
  operatorId: 401, name: 'Turkcell Turkey Data', country: { isoName: 'TR', name: 'Turkey' }, denominationType: 'FIXED', data: true,
  supportsLocalAmounts: true, localFixedAmounts: [220, 350], fixedAmounts: [6.5, 10.3],
  localFixedAmountsDescriptions: { '220.00': '10GB 30 Days' }, fx: { rate: 34, currencyCode: 'TRY' }, senderCurrencyCode: 'USD',
};
const lebaraPin: AirtimeOperator = {
  operatorId: 502, name: 'Lebara France PIN', country: { isoName: 'FR' }, denominationType: 'FIXED', pin: true,
  supportsLocalAmounts: false, fixedAmounts: [10, 20], localFixedAmounts: [], fx: { rate: 0.92, currencyCode: 'EUR' }, senderCurrencyCode: 'USD',
};
const mattel: AirtimeOperator = {
  operatorId: 651, name: 'Mattel Mauritania', country: { isoName: 'MR' }, denominationType: 'RANGE',
  localMinAmount: 50, localMaxAmount: 5000, fx: { rate: 39.8, currencyCode: 'MRU' }, senderCurrencyCode: 'USD',
};

describe('رصيد الهاتف للدول: التخطيط', () => {
  it('يستدير القيم إلى أرقام مألوفة (1، 2، 2.5، 3، 5 × 10^k)', () => {
    expect([600, 1200, 3000, 6000, 12_000, 30_000].map(niceRound)).toEqual([500, 1000, 3000, 5000, 10_000, 30_000]);
    expect([0.92, 1.84, 4.6, 9.2].map(niceRound)).toEqual([1, 2, 5, 10]);
    expect(niceRound(0)).toBe(0);
  });

  it('سلّم المدى: ما يعادل 1 إلى 50 دولارًا بعملة البلد، داخل الحدّين فقط', () => {
    expect(rangeLadder(100, 50_000, 600)).toEqual([500, 1000, 3000, 5000, 10_000, 30_000]);
    expect(rangeLadder(2000, 8000, 600)).toEqual([3000, 5000]);
    // مدى ضيق لا تقع فيه أي قيمة مستديرة: الحد الأدنى وحده
    expect(rangeLadder(7, 8, 1)).toEqual([7]);
    expect(rangeLadder(10, 5, 1)).toEqual([]);
    expect(rangeLadder(1, 100, 0)).toEqual([]);
  });

  it('مشغّل بالمدى: منتج لكل قيمة من السلّم بالاسم العربي، والتكلفة كما يحسبها المحوّل، والبيع +10%', () => {
    const offers = planOperator(orangeSn, AT);
    expect(offers.map((o) => o.sku)).toEqual(['AIR-300-500', 'AIR-300-1000', 'AIR-300-3000', 'AIR-300-5000', 'AIR-300-10000', 'AIR-300-30000']);
    const o = offers[1];
    expect(o).toMatchObject({
      providerSku: '300:1000', nameAr: 'رصيد أورانج السنغال 1000 فرنك', nameEn: 'Orange Senegal 1000 XOF top-up',
      kind: 'airtime', faceValue: 1000, faceCurrency: 'XOF', needsPhone: true, cost: 1.6667, sell: 1.84, maxCost: 1.72,
    });
    expect(o.metadata).toMatchObject({
      country: 'SN', operatorId: 300, kind: 'airtime', cardBrand: { key: 'sn', ar: 'السنغال', en: 'Senegal' },
      area: { code: 'OP300', ar: 'أورانج', en: 'Orange', rank: 1 },
    });
    // سعر البيع فوق أقصى تكلفة دائمًا؛ وقيم المدى من السلّم (تُضاف مرة لكل مشغّل)
    for (const x of offers) expect(x.maxCost).toBeLessThan(x.sell);
    expect(offers.every((x) => x.ladder)).toBe(true);
    expect(planOperator(turkcellData, AT).some((x) => x.ladder)).toBe(false);
  });

  it('مشغّل بقيم محلية ثابتة: منتج لكل قيمة، مع وصف الباقة من Reloadly', () => {
    const offers = planOperator(turkcellData, AT);
    expect(offers.map((o) => [o.sku, o.providerSku])).toEqual([['AIR-401-220', '401:220'], ['AIR-401-350', '401:350']]);
    expect(offers[0].nameAr).toBe('باقة إنترنت تركسل تركيا 220 ليرة (10GB 30 Days)');
    expect(offers[1].nameAr).toBe('باقة إنترنت تركسل تركيا 350 ليرة');
    expect(offers[0].metadata).toMatchObject({ kind: 'data', area: { code: 'OP401', ar: 'تركسل — باقة إنترنت', rank: 2 } });
  });

  it('مشغّل بقيم بالدولار فقط (رموز PIN): رمز مورّد usd، ولا حاجة لرقم هاتف', () => {
    const offers = planOperator(lebaraPin, AT);
    expect(offers.map((o) => [o.sku, o.providerSku, o.cost])).toEqual([['AIR-502-USD10', '502:usd:10', 10], ['AIR-502-USD20', '502:usd:20', 20]]);
    expect(offers[0]).toMatchObject({ nameAr: 'بطاقة ليبارا فرنسا 10$ (رمز)', kind: 'pin', needsPhone: false, faceCurrency: 'USD', sell: 11 });
  });

  it('موريتانيا مستثناة (منتجاتها الحالية لا تُمسّ)، ومشغّل بلا دولة أو بعملة حساب أخرى لا يُخطَّط', () => {
    expect(planOperator(mattel, AT)).toEqual([]);
    expect(planOperator({ ...orangeSn, country: null }, AT)).toEqual([]);
    expect(planOperator({ ...orangeSn, senderCurrencyCode: 'EUR' }, AT)).toEqual([]);
  });

  it('لا فئات زهيدة جدًا ولا ضخمة', () => {
    const offers = planOperator({ ...lebaraPin, fixedAmounts: [0.05, 5, 500] }, AT);
    expect(offers.map((o) => o.faceValue)).toEqual([5]);
  });

  it('النوع من أعلام Reloadly، والاسم بلا الدولة وكلمات النوع', () => {
    expect(kindOf({ pin: true, data: true })).toBe('pin');
    expect(kindOf({ data: true })).toBe('data');
    expect(kindOf({ bundle: true })).toBe('bundle');
    expect(kindOf({})).toBe('airtime');
    expect(operatorBase('Turkcell Turkey Data', 'Turkey')).toBe('Turkcell');
    expect(operatorBase('Senegal', 'Senegal')).toBe('Senegal');
    expect(operatorAr('Orange')).toBe('أورانج');
    expect(operatorAr('Vodafone Plus')).toBe('فودافون Plus');
    expect(operatorAr('Nextel')).toBe('Nextel');
    expect(countryName('EG')).toEqual({ ar: 'مصر', en: 'Egypt' });
  });

  it('رقم الهاتف: بمفتاح البلد أو بدونه، أرقامًا فقط', () => {
    const re = new RegExp(phoneRegex(['+221']));
    expect(re.test('+221771234567')).toBe(true);
    expect(re.test('00221771234567')).toBe(true);
    expect(re.test('771234567')).toBe(true);
    expect(re.test('+33612345678')).toBe(false);
    expect(re.test('77 123 45 67')).toBe(false);
    expect(new RegExp(phoneRegex([])).test('+4915112345678')).toBe(true);
    expect(callingCodes('SN', null)).toEqual(['221']);
    expect(callingCodes('SN', ['+221'])).toEqual(['221']);
    expect(callingCodes('ZZ', [])).toEqual([]);
    expect(phoneSchema(countryName('SN'), ['221'])[0]).toMatchObject({ key: 'phone', labelAr: 'رقم الهاتف المراد شحنه', type: 'tel', required: true });
  });

  it('رمز المنتج ثابت لنفس القيمة: إعادة التخطيط لا تنشئ رموزًا جديدة', () => {
    expect(planOperator(orangeSn, AT).map((o) => o.sku)).toEqual(planOperator(orangeSn, '2027-01-01T00:00:00Z').map((o) => o.sku));
    expect(airtimeSku(7, 2.5, false)).toBe('AIR-7-2.5');
    expect(airtimeSku(7, 10, true)).toBe('AIR-7-USD10');
  });

  it('تكلفة الرمز الآن، أو null إن لم يعد المشغّل يعرض القيمة', () => {
    expect(currentCost(orangeSn, '300:1000')).toBe(1.6667);
    expect(currentCost({ ...orangeSn, fx: { rate: 500 } }, '300:1000')).toBe(2);
    expect(currentCost(orangeSn, '300:60000')).toBeNull();
    expect(currentCost(turkcellData, '401:999')).toBeNull();
    expect(currentCost(lebaraPin, '502:usd:20')).toBe(20);
    expect(currentCost(lebaraPin, '502:usd:30')).toBeNull();
    expect(currentCost(lebaraPin, '502:10')).toBeNull();
  });
});

describe('رصيد الهاتف للدول: قاعدة تغيّر السعر', () => {
  const ctx = { rates: new Map([['MRU', 40]]), steps: new Map([['MRU', 1]]) };
  const p = (over: Partial<PriceRuleInput> = {}): PriceRuleInput => ({
    sellPrice: 11, discountPercent: null, fixed: [], lastCost: 10, cost: 10, providerCost: 10.3, locked: false, stopped: false, ...over,
  });

  it('الغلاء يرفع كل أسعار البيع بالنسبة نفسها (الربح كما كان) ولا يُخفي المنتج', () => {
    const r = airtimePriceRule(p({ cost: 12, sellPrice: 13, fixed: [{ id: 'mru', currencyCode: 'MRU', sellPrice: 500 }] }), ctx);
    expect(r).toMatchObject({ action: 'raise', sellPrice: 15.6, costPrice: 12, deactivate: false });
    expect(r.fixed).toEqual([{ id: 'mru', currencyCode: 'MRU', from: 500, to: 600 }]);
    expect(r.providerCost).toBeGreaterThan(12);
    expect(r.providerCost).toBeLessThan(15.6);
  });

  it('الغلاء يُبقي ربحًا 10% على الأقل', () => {
    expect(airtimePriceRule(p({ sellPrice: 10.2, cost: 11 }), ctx).sellPrice).toBe(12.1);
  });

  it('الرخص تنبيه فقط: لا يُخفَّض أي سعر', () => {
    const r = airtimePriceRule(p({ cost: 8 }), ctx);
    expect(r).toMatchObject({ action: 'drop', sellPrice: 11, costPrice: 8, fixed: [] });
  });

  it('تذبذب صغير في سعر الصرف لا يُعدّ غلاءً', () => {
    expect(airtimePriceRule(p({ cost: 10.03 }), ctx)).toMatchObject({ action: 'none', sellPrice: 11, costPrice: 10 });
  });

  it('السعر المجمّد لا يتغيّر؛ يتوقف البيع فقط إن بلغت التكلفة سعر البيع، ويعود حين تنزل', () => {
    expect(airtimePriceRule(p({ locked: true, cost: 10.6 }), ctx)).toMatchObject({ action: 'locked_rose', sellPrice: 11, deactivate: false });
    expect(airtimePriceRule(p({ locked: true, cost: 11 }), ctx)).toMatchObject({ action: 'stop', sellPrice: 11, deactivate: true });
    // السعر الثابت بالأوقية أقل من الدولار: هو الذي يحسم (400 ÷ 40 = 10)
    const mru = [{ id: 'm', currencyCode: 'MRU', sellPrice: 400 }];
    expect(airtimePriceRule(p({ locked: true, cost: 10, fixed: mru }), ctx)).toMatchObject({ action: 'stop' });
    expect(airtimePriceRule(p({ locked: true, cost: 11.5, stopped: true }), ctx)).toMatchObject({ action: 'none', deactivate: false, reactivate: false });
    expect(airtimePriceRule(p({ locked: true, cost: 10, stopped: true }), ctx)).toMatchObject({ action: 'resume', reactivate: true, sellPrice: 11 });
  });

  it('فكّ التجميد يعيد المنتج المتوقف ويطبّق القاعدة العادية', () => {
    expect(airtimePriceRule(p({ stopped: true, cost: 12 }), ctx)).toMatchObject({ action: 'raise', reactivate: true, sellPrice: 13.2 });
  });

  it('تكلفة فوق أقصى تكلفة للشراء دون عتبة الغلاء: تُرفع أقصى التكلفة فقط', () => {
    const r = airtimePriceRule(p({ providerCost: 10, cost: 10.04 }), ctx);
    expect(r).toMatchObject({ action: 'none', sellPrice: 11 });
    expect(r.providerCost).toBeGreaterThan(10.04);
  });
});

describe('رصيد الهاتف للدول: بوابة الظهور', () => {
  const ok = { isActive: true, isHealthy: true };
  it('يظهر فقط وحساب Reloadly سليم ورصيده 10$ على الأقل', () => {
    expect(airtimeGate(ok, { balance: 10, currency: 'USD' })).toEqual({ open: true });
    expect(airtimeGate(ok, { balance: 0, currency: 'USD' })).toEqual({ open: false, reason: 'low_balance' });
    expect(airtimeGate(ok, { balance: 50, currency: 'EUR' })).toEqual({ open: false, reason: 'low_balance' });
    expect(airtimeGate({ isActive: true, isHealthy: false }, { balance: 50, currency: 'USD' })).toEqual({ open: false, reason: 'unhealthy' });
    expect(airtimeGate(null, null)).toEqual({ open: false, reason: 'no_provider' });
    expect(airtimeGate({ isActive: false, isHealthy: true }, null)).toEqual({ open: false, reason: 'no_provider' });
  });
  it('رصيد لم يُقرأ (خطأ شبكة) لا يغيّر شيئًا', () => {
    expect(airtimeGate(ok, null)).toEqual({ open: null });
  });
});
