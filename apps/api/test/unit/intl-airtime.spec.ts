import {
  airtimeGate, airtimeSku, callingCodes, COST_HOLD, countryName, currentCost, effectiveCost, kindOf, niceRound, operatorAr, operatorBase,
  phoneRegex, phoneSchema, PIN_HOLD, planOperator, productHold, rangeLadder, withFees, type AirtimeOperator,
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

  it('مشغّل بقيم بالدولار فقط (رموز PIN): رمز مورّد usd، ورقم الهاتف مطلوب كالطلب الموثّق عند Reloadly', () => {
    const offers = planOperator(lebaraPin, AT);
    expect(offers.map((o) => [o.sku, o.providerSku, o.cost])).toEqual([['AIR-502-USD10', '502:usd:10', 10], ['AIR-502-USD20', '502:usd:20', 20]]);
    expect(offers[0]).toMatchObject({ nameAr: 'بطاقة ليبارا فرنسا 10$ (رمز)', kind: 'pin', needsPhone: true, faceCurrency: 'USD', sell: 11 });
  });

  it('رسوم Reloadly الدولية المعلنة تدخل التكلفة والسعر (الثابتة والنسبة)، وغيابها صفر', () => {
    expect(withFees(10, null)).toBe(10);
    expect(withFees(10, { international: 0.5, internationalPercentage: 2 })).toBe(10.7);
    const [o] = planOperator({ ...lebaraPin, fees: { international: 0.5, internationalPercentage: 2 } }, AT);
    expect(o).toMatchObject({ cost: 10.7, sell: 11.77 });
    expect(currentCost({ ...lebaraPin, fees: { international: 0.5 } }, '502:usd:10')).toBe(10.5);
    expect(currentCost({ ...orangeSn, fees: { internationalPercentage: 10 } }, '300:1000')).toBe(1.8334);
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

describe('رصيد الهاتف للدول: التكلفة التي تُعطى للقاعدة المشتركة', () => {
  it('تذبذب سعر الصرف تحت نصف بالمئة لا يُعدّ تغيّرًا (وإلا رُفعت الأسعار كل يوم بكسور)', () => {
    expect(effectiveCost(10, 10.04)).toBe(10);
    expect(effectiveCost(10, 9.96)).toBe(10);
    expect(effectiveCost(10, 10.06)).toBe(10.06);
    expect(effectiveCost(null, 7)).toBe(7);
  });
});

describe('رصيد الهاتف للدول: بوابة الظهور', () => {
  const ok = { isActive: true, isHealthy: true };
  it('يظهر فقط وحساب Reloadly سليم ورصيده 10$ على الأقل', () => {
    expect(airtimeGate(ok, { balance: 10, currency: 'USD' })).toEqual({ open: true, balance: 10 });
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

describe('رصيد الهاتف للدول: الحجب لكل منتج والبوابة مفتوحة', () => {
  it('يُحجب ما تتجاوز أقصى تكلفة شرائه نصف الرصيد (سعة لطلبات متزامنة)، ويعود حين يكفي', () => {
    expect(productHold({ maxCost: 206, held: null }, 15, true)).toBe(COST_HOLD);
    expect(productHold({ maxCost: 8, held: null }, 15, true)).toBe(COST_HOLD);
    expect(productHold({ maxCost: 7.5, held: null }, 15, true)).toBeNull();
    expect(productHold({ maxCost: 206, held: COST_HOLD }, 300, true)).toBe(COST_HOLD);
    expect(productHold({ maxCost: 206, held: COST_HOLD }, 500, true)).toBeNull();
  });

  it('رمز PIN محجوب حتى أول تسليم ناجح لرمز', () => {
    expect(productHold({ maxCost: 5, held: PIN_HOLD }, 100, false)).toBe(PIN_HOLD);
    expect(productHold({ maxCost: 5, held: PIN_HOLD }, 100, true)).toBeNull();
  });
});
