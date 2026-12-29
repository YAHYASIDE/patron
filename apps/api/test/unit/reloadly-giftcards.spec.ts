import { GiftLinker, linkedTag, linkTarget, planNewLinks, type TargetInput } from '../../src/modules/providers/reloadly-giftcards';
import { giftCostFor, senderAmountFor } from '../../src/modules/providers/reloadly-census';

const target = (over: Partial<TargetInput> = {}): TargetInput => ({
  id: 'p-apple-us-25', sku: 'GC-APPLE-US-25', nameEn: 'Apple Gift Card $25', currency: 'USD', costPrice: '25.2', providerCost: '25.98',
  metadata: null, sellPrice: '27.75', discountPercent: null, gdPriority: 0, ...over,
});
const rl = (over: Record<string, unknown> = {}) => ({
  productId: 500, productName: 'App Store & iTunes US', brand: { brandName: 'Apple' }, country: { isoName: 'US' },
  senderCurrencyCode: 'USD', recipientCurrencyCode: 'USD', fixedRecipientToSenderDenominationsMap: { '10': 10, '25': 25 },
  discountPercentage: 2, senderFee: 0.3, status: 'ACTIVE', ...over,
});

describe('reloadly-giftcards: المطابقة والربط', () => {
  it('سعر بطاقة بقيمتها: فئة ثابتة أو مدى حر، بالصيغة نفسها التي في الإحصاء', () => {
    expect(senderAmountFor(rl(), 25)).toBe(25);
    expect(senderAmountFor(rl(), 30)).toBeNull();
    expect(giftCostFor(rl(), 25)).toBe(24.8); // 25 × 0.98 + 0.3
    const range = rl({ fixedRecipientToSenderDenominationsMap: null, minRecipientDenomination: 5, maxRecipientDenomination: 50, recipientCurrencyToSenderCurrencyExchangeRate: 1.1 });
    expect(senderAmountFor(range, 20)).toBe(22);
    expect(senderAmountFor(range, 60)).toBeNull();
  });

  it('linkTarget: منتج بدولة معروفة فقط (لا منطقة واسعة)، وسعر البيع بعد الخصم', () => {
    expect(linkTarget(target({ discountPercent: 10 }))).toEqual({
      productId: 'p-apple-us-25', sku: 'GC-APPLE-US-25', brand: 'apple', face: 25, currency: 'USD', country: 'US', priority: 0, sellUsd: 24.98,
    });
    expect(linkTarget(target({ metadata: { area: { code: 'GLOBAL' } } }))).toBeNull();
    expect(linkTarget(target({ currency: 'MRU' }))).toBeNull();
  });

  it('يطابق الدولة والعملة والقيمة تمامًا، ويختار أرخص عرض لكل منتج', () => {
    const linker = new GiftLinker();
    linker.addTarget(linkTarget(target())!);
    linker.addTarget(linkTarget(target({ id: 'p-apple-tr', sku: 'GC-APPLE-TR-25', nameEn: 'Apple Gift Card 25 TRY' }))!);
    linker.add(rl({ country: { isoName: 'GB' } })); // دولة أخرى
    linker.add(rl({ recipientCurrencyCode: 'EUR' })); // عملة أخرى
    linker.add(rl({ senderCurrencyCode: 'EUR', productId: 501 })); // حساب بغير الدولار
    linker.add(rl({ status: 'INACTIVE', productId: 502 }));
    expect(linker.best.size).toBe(0);
    expect(linker.nonUsd).toBe(1);

    linker.add(rl({ productId: 503, discountPercentage: 0 })); // 25.3
    linker.add(rl({ productId: 504 })); // 24.8
    linker.add(rl({ productId: 505, discountPercentage: 1 })); // 25.05
    expect([...linker.best.values()]).toEqual([
      { target: expect.objectContaining({ productId: 'p-apple-us-25' }), rlProductId: 504, face: 25, cost: 24.8 },
    ]);
  });

  it('يجمع تكلفة الآن للروابط الموجودة فقط', () => {
    const linker = new GiftLinker(new Set(['504:25.00']));
    linker.add(rl({ productId: 504 }));
    linker.add(rl({ productId: 600 }));
    expect([...linker.linkedCosts]).toEqual([['504:25.00', 24.8]]);
    expect(linkedTag('gc:504:25')).toBe('504:25.00');
    expect(linkedTag('gc:504:25~abcd')).toBe('504:25.00');
    expect(linkedTag('651:100')).toBeNull();
  });

  it('الروابط الجديدة: maxCost تحت سعر البيع، بلا ربح لا ربط، والرمز المأخوذ يأخذ وسمًا من المنتج', () => {
    const t = linkTarget(target())!;
    const dup = linkTarget(target({ id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', sku: 'GD-9001', metadata: { area: { code: 'US' } } }))!;
    const dear = linkTarget(target({ id: 'p-dear', sku: 'GC-APPLE-US-25B', sellPrice: '24.5' }))!;
    const taken = new Set<string>(['gc:999:10']);
    const { links, noMargin } = planNewLinks([
      { target: t, rlProductId: 504, face: 25, cost: 24.8 },
      { target: dup, rlProductId: 504, face: 25, cost: 24.8 },
      { target: dear, rlProductId: 504, face: 25, cost: 24.8 },
    ], taken);
    expect(noMargin).toBe(1);
    expect(links).toEqual([
      { productId: 'p-apple-us-25', providerSku: 'gc:504:25', providerCost: 25.55, priority: 0, cost: 24.8 },
      { productId: dup.productId, providerSku: 'gc:504:25~aaaaaaaabbbb', providerCost: 25.55, priority: 0, cost: 24.8 },
    ]);
  });
});
