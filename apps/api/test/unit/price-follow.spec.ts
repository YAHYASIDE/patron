import {
  applyFixed, followCheapest, followDecision, lowestSellUsd, mruBeforeAfter, scalePrices, stepFor, targetMargin, type FollowContext, type FollowProduct,
} from '../../src/modules/providers/price-follow';

/** قاعدة المالك (18 ديسمبر 2026): ارتفاع سعر المورّد يرفع سعر البيع، والتجميد يوقف البيع عند بلوغ التكلفة سعرَ البيع. */
describe('متابعة سعر المورّد: القرار', () => {
  const ctx: FollowContext = { rates: new Map([['USD', 1], ['MRU', 40]]), steps: new Map([['MRU', 1], ['EUR', 0.01]]), minMarginPercent: 5 };
  const product = (patch: Partial<FollowProduct> = {}): FollowProduct => ({
    sellPrice: 11, discountPercent: null, fixed: [], lastCost: 10, providerCost: 10.3, locked: false, lockedStop: false, oldFreeze: false, ...patch,
  });

  it('a rise raises every selling price by the same factor, keeping the profit percentage', () => {
    const d = followDecision(product({ fixed: [{ id: 'mru', currencyCode: 'MRU', sellPrice: 440 }] }), 12, ctx);
    expect(d).toMatchObject({ action: 'raise', rose: true, sellPrice: 13.2, factor: 1.2, reactivate: false, deactivate: false });
    expect(d.fixed).toEqual([{ id: 'mru', currencyCode: 'MRU', from: 440, to: 528 }]);
    expect(d.marginPercent).toBe(10);
    // حدّ الشراء التلقائي يُرفع (التكلفة + 3%) ويبقى تحت سعر البيع
    expect(d.newProviderCost).toBe(12.36);
  });

  it('ouguiya prices are rounded UP to a whole unit, dollars up to the cent', () => {
    const d = followDecision(product({ sellPrice: 10.99, fixed: [{ id: 'mru', currencyCode: 'MRU', sellPrice: 437 }] }), 12, ctx);
    expect(d.fixed[0].to).toBe(525); // 437 × 1.2 = 524.4
    expect(d.sellPrice).toBe(13.19); // 10.99 × 1.2 = 13.188
    expect(scalePrices({ sellPrice: 1, fixed: [{ id: 'm', currencyCode: 'MRU', sellPrice: 401 }] }, 1.01, new Map()).fixed[0].to).toBe(406);
    expect(stepFor('MRU', new Map([['MRU', 0.01]]))).toBe(1);
    expect(stepFor('EUR', new Map())).toBe(0.01);
  });

  it('a previous margin under the minimum (or unknown) is lifted to 10% at least', () => {
    // ربح سابق 3% تحت الحد 5%: الهدف 10%
    expect(followDecision(product({ sellPrice: 10.3 }), 10.5, ctx)).toMatchObject({ action: 'raise', sellPrice: 11.55, marginPercent: 10 });
    // تكلفة سابقة مجهولة والربح الآن صفر: 10%
    expect(followDecision(product({ sellPrice: 10, lastCost: null }), 10, ctx)).toMatchObject({ action: 'raise', sellPrice: 11, rose: false });
    expect(targetMargin(null, 5)).toBe(10);
    expect(targetMargin(3, 5)).toBe(10);
    expect(targetMargin(25, 5)).toBe(25);
    expect(targetMargin(12, 15)).toBe(15);
  });

  it('prices are before the discount: the factor applies to the list price and the margin after the discount stays the same', () => {
    const d = followDecision(product({ sellPrice: 20, discountPercent: 50, lastCost: 8 }), 10, ctx);
    expect(d).toMatchObject({ action: 'raise', sellPrice: 25, sellUsdBefore: 10, sellUsdAfter: 12.5, marginPercent: 25 });
  });

  it('the lowest price across currencies (after discount, at today\'s rate) sets the margin', () => {
    expect(lowestSellUsd({ sellPrice: 11, discountPercent: null, fixed: [{ id: 'm', currencyCode: 'MRU', sellPrice: 420 }] }, ctx.rates)).toBe(10.5);
    // عملة بلا سعر صرف لا تُحسب
    expect(lowestSellUsd({ sellPrice: 11, discountPercent: null, fixed: [{ id: 'x', currencyCode: 'XOF', sellPrice: 1 }] }, ctx.rates)).toBe(11);
  });

  it('a product never hides for a price rise when the price is not locked', () => {
    for (const cost of [10.6, 11, 30]) {
      const d = followDecision(product(), cost, ctx);
      expect(d.action).toBe('raise');
      expect(d.deactivate).toBe(false);
      expect(d.sellUsdAfter).toBeGreaterThan(cost);
    }
  });

  it('an unlocked drop only notifies: the selling price is never lowered', () => {
    expect(followDecision(product(), 9, ctx)).toMatchObject({ action: 'drop', dropped: true, sellPrice: 11, fixed: [], factor: 1, newProviderCost: null });
    expect(followDecision(product(), 10.004, ctx)).toMatchObject({ action: 'ok', rose: false, dropped: false });
  });

  it('locked: the price never changes; the product stops when the cost reaches the selling price', () => {
    const locked = product({ locked: true });
    expect(followDecision(locked, 11, ctx)).toMatchObject({ action: 'stop', deactivate: true, sellPrice: 11, fixed: [] });
    expect(followDecision(locked, 12, ctx)).toMatchObject({ action: 'stop', deactivate: true });
    // موقوف من قبل: لا يتكرر الإيقاف
    expect(followDecision(product({ locked: true, lockedStop: true }), 12, ctx)).toMatchObject({ action: 'stop', deactivate: false });
  });

  it('locked and stopped: comes back on its own when the cost drops under the selling price', () => {
    expect(followDecision(product({ locked: true, lockedStop: true, lastCost: 11.5 }), 10, ctx)).toMatchObject({
      action: 'resume', reactivate: true, sellPrice: 11, dropped: true,
    });
  });

  it('locked: a thin margin warns but keeps selling; a drop or a fine rise notifies only', () => {
    expect(followDecision(product({ locked: true }), 10.6, ctx)).toMatchObject({ action: 'thin', deactivate: false, sellPrice: 11 });
    expect(followDecision(product({ locked: true }), 9, ctx)).toMatchObject({ action: 'drop', sellPrice: 11, fixed: [] });
    expect(followDecision(product({ locked: true, sellPrice: 20 }), 10.2, ctx)).toMatchObject({ action: 'locked_rose', sellPrice: 20 });
  });

  it('a product hidden by the old rule comes back with a price that keeps the margin', () => {
    // جُمِّد بالقاعدة القديمة: التكلفة 10.6 (سُجّلت عند التجميد) والسعر 11 (ربح 3.77%)
    const d = followDecision(product({ oldFreeze: true, lastCost: 10.6 }), 10.6, ctx);
    expect(d).toMatchObject({ action: 'raise', reactivate: true, sellPrice: 11.66 });
    // سعره ما زال يربح فوق الحد: يعود دون تغيير
    expect(followDecision(product({ oldFreeze: true, sellPrice: 12 }), 10, ctx)).toMatchObject({ action: 'ok', reactivate: true, sellPrice: 12 });
    // مجمّد: القاعدة القديمة لا تعيده
    expect(followDecision(product({ oldFreeze: true, locked: true }), 10, ctx)).toMatchObject({ reactivate: false });
  });

  it('a fixed USD price is raised like the others (the store prefers it at sale time)', () => {
    const d = followDecision(product({ fixed: [{ id: 'usd', currencyCode: 'USD', sellPrice: 10.5 }] }), 12, ctx);
    // 10.5 × (12 × 1.05 / 10.5) = 12.6: الربح السابق 5% محفوظ في أقل سعر
    expect(d.fixed).toEqual([{ id: 'usd', currencyCode: 'USD', from: 10.5, to: 12.6 }]);
    expect(d.sellUsdAfter).toBe(12.6);
    expect(d.sellUsdAfter).toBeGreaterThan(12);
  });

  it('repeated runs at the same cost do not compound: the second and third runs change nothing', () => {
    let p = product({ fixed: [{ id: 'usd', currencyCode: 'USD', sellPrice: 10.5 }, { id: 'mru', currencyCode: 'MRU', sellPrice: 437 }] });
    const prices: number[][] = [];
    for (let run = 0; run < 3; run++) {
      const d = followDecision(p, 12, ctx);
      p = { ...p, sellPrice: d.sellPrice, fixed: applyFixed(p.fixed, d.fixed), lastCost: d.cost, providerCost: d.newProviderCost ?? p.providerCost };
      prices.push([p.sellPrice, ...p.fixed.map((f) => f.sellPrice)]);
      if (run > 0) expect(d.action).toBe('ok');
    }
    expect(prices[1]).toEqual(prices[0]);
    expect(prices[2]).toEqual(prices[0]);
    // وكذلك رفع سعر الصرف: مرة واحدة
    let q = product({ fixed: [{ id: 'mru', currencyCode: 'MRU', sellPrice: 400 }] });
    const fx = { ...ctx, rates: new Map([['USD', 1], ['MRU', 41]]) };
    const first = followDecision(q, 10, fx);
    q = { ...q, sellPrice: first.sellPrice, fixed: applyFixed(q.fixed, first.fixed), lastCost: 10 };
    expect(followDecision(q, 10, fx).action).toBe('ok');
  });

  it('an exchange-rate drop raises only the prices under the floor, and says so', () => {
    // التكلفة لم تتغيّر (10)، لكن 400 أوقية بسعر 41 = 9.76$ تحت التكلفة
    const fx = { ...ctx, rates: new Map([['USD', 1], ['MRU', 41]]) };
    const d = followDecision(product({ fixed: [{ id: 'mru', currencyCode: 'MRU', sellPrice: 400 }] }), 10, fx);
    expect(d).toMatchObject({ action: 'raise', reason: 'fx', sellPrice: 11 });
    // 10 × 1.1 × 41 = 451: الدولار (11) يبقى كما هو لأنه يربح أصلًا
    expect(d.fixed).toEqual([{ id: 'mru', currencyCode: 'MRU', from: 400, to: 451 }]);
    expect(followDecision(product(), 12, ctx).reason).toBe('cost');
  });

  it('a jump of more than 3× is not raised: the product stops and waits for the owner', () => {
    expect(followDecision(product(), 31, ctx)).toMatchObject({ action: 'jump_stop', deactivate: true, sellPrice: 11, fixed: [], newProviderCost: null });
    // دون تكلفة سابقة: المقارنة بسعر البيع
    expect(followDecision(product({ lastCost: null }), 40, ctx).action).toBe('jump_stop');
    // المجمّد يتوقف بقاعدته هو
    expect(followDecision(product({ locked: true }), 40, ctx).action).toBe('stop');
  });

  it('the ouguiya before/after for the owner\'s message: the fixed price, else today\'s rate', () => {
    const p = product();
    expect(mruBeforeAfter(p, { sellPrice: 13.2, fixed: [] }, ctx.rates)).toEqual({ from: 440, to: 528 });
    const withFixed = product({ fixed: [{ id: 'm', currencyCode: 'MRU', sellPrice: 450 }] });
    expect(mruBeforeAfter(withFixed, { sellPrice: 13.2, fixed: [{ id: 'm', currencyCode: 'MRU', from: 450, to: 540 }] }, ctx.rates)).toEqual({ from: 450, to: 540 });
  });
});

/** منتج له أكثر من مورّد: القرار على أرخص سعر، وحدّ رابط GamesDrop على سعره هو. */
describe('متابعة سعر المورّد: أرخص الروابط', () => {
  const ctx: FollowContext = { rates: new Map([['USD', 1]]), steps: new Map(), minMarginPercent: 5 };
  const product = (patch: Partial<FollowProduct> = {}): FollowProduct => ({
    sellPrice: 11, discountPercent: null, fixed: [], lastCost: 10, providerCost: 10.3, locked: false, lockedStop: false, oldFreeze: false, ...patch,
  });

  it('no cheaper link (none, equal or dearer): exactly followDecision on the own cost', () => {
    for (const other of [null, 12, 12.004, 13, 0, -1]) expect(followCheapest(product(), 12, other, ctx)).toEqual(followDecision(product(), 12, ctx));
  });

  it('own cost rose, the other link is still at the old cost: no raise, the own limit follows the own cost', () => {
    const d = followCheapest(product(), 10.5, 10, ctx);
    expect(d).toMatchObject({ action: 'ok', cost: 10, rose: false, sellPrice: 11, newProviderCost: 10.82 });
  });

  it('every link rose: raised on the cheapest, the own limit on the own cost', () => {
    const d = followCheapest(product(), 12, 11.5, ctx);
    expect(d).toMatchObject({ action: 'raise', cost: 11.5, sellPrice: 12.65, newProviderCost: 12.36 });
  });

  it('own cost at or above the selling price: the own limit is not raised (buying there is a loss)', () => {
    expect(followCheapest(product(), 11, 10, ctx).newProviderCost).toBeNull();
    expect(followCheapest(product({ locked: true }), 11, 10, ctx)).toMatchObject({ action: 'ok', deactivate: false, newProviderCost: null });
  });

  it('locked and every link reached the selling price: stops on the cheapest, no limit raise', () => {
    expect(followCheapest(product({ locked: true }), 12, 11.2, ctx)).toMatchObject({ action: 'stop', cost: 11.2, deactivate: true, newProviderCost: null });
  });

  it('a jump of the cheapest still stops, with no limit raise', () => {
    expect(followCheapest(product(), 50, 40, ctx)).toMatchObject({ action: 'jump_stop', cost: 40, newProviderCost: null });
  });
});
