import { activationStatus, afterDiscount, mapLimit, raisedPrices } from '../../src/modules/providers/gamesdrop-activation';

describe('تفعيل كل المتوفّر من GamesDrop: القرار لكل منتج', () => {
  const base = { linkActive: false, productActive: false, autoDelivery: false, maxCost: 1.03, lowestSellUsd: 1.1, productCurrency: 'USD' };
  const ok = (price: number, currency = 'USD') => ({ ok: true as const, price, currency });

  it('ready when the supplier has it within the most we pay and below what the customer pays', () => {
    expect(activationStatus(base, ok(1))).toBe('ready');
  });

  it('already on: nothing to check', () => {
    expect(activationStatus({ ...base, linkActive: true, autoDelivery: true, productActive: true }, null)).toBe('already');
  });

  it('a hidden product with automatic delivery on is still activated (shown)', () => {
    expect(activationStatus({ ...base, linkActive: true, autoDelivery: true }, ok(1))).toBe('ready');
  });

  it('supplier price above the most we pay: our price is raised, then it is switched on', () => {
    expect(activationStatus(base, ok(1.05))).toBe('raise');
  });

  it('a selling price that does not cover the supplier is raised too', () => {
    expect(activationStatus({ ...base, maxCost: 2, lowestSellUsd: 1 }, ok(1))).toBe('raise');
    expect(activationStatus({ ...base, maxCost: 2, lowestSellUsd: 1 }, ok(1.5))).toBe('raise');
  });

  it('a jump above three times our price is left for the owner', () => {
    expect(activationStatus(base, ok(3.31))).toBe('price_rose');
    expect(activationStatus(base, ok(3.3))).toBe('raise');
  });

  it('out of stock, gone, blocked or no answer stays off with its reason', () => {
    expect(activationStatus(base, { ok: false, reason: 'out_of_stock' })).toBe('out_of_stock');
    expect(activationStatus(base, { ok: false, reason: 'not_found' })).toBe('not_found');
    expect(activationStatus(base, { ok: false, reason: 'blocked' })).toBe('blocked');
    expect(activationStatus(base, { ok: false, reason: 'error' })).toBe('error');
    expect(activationStatus(base, null)).toBe('error');
  });

  it('no comparison across currencies', () => {
    expect(activationStatus(base, ok(1, 'EUR'))).toBe('currency');
    expect(activationStatus({ ...base, productCurrency: 'MRU' }, ok(1))).toBe('currency');
  });

  it('afterDiscount takes the discount off', () => {
    expect(afterDiscount(10, 20)).toBeCloseTo(8);
    expect(afterDiscount(10, null)).toBe(10);
  });

  it('mapLimit keeps order and never runs more than the limit at once', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, n));
      running--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  describe('الأسعار الجديدة عند غلاء المورّد', () => {
    const rates = new Map([['MRU', 46]]);
    const steps = new Map([['MRU', 1]]);

    it('raises the dollar price to cost + 10% and the most we pay to cost + 3%', () => {
      expect(raisedPrices(10, { sellPrice: 10.5, discountPercent: null, fixed: [] }, rates, steps))
        .toEqual({ sellPrice: 11, maxCost: 10.3, fixed: [] });
    });

    it('never lowers a price that is already higher', () => {
      expect(raisedPrices(10, { sellPrice: 15, discountPercent: null, fixed: [] }, rates, steps).sellPrice).toBe(15);
    });

    it('keeps 10% after the product discount', () => {
      expect(raisedPrices(10, { sellPrice: 10, discountPercent: 50, fixed: [] }, rates, steps).sellPrice).toBe(22);
    });

    it('raises a fixed ouguiya price below the floor, rounded up to a whole ouguiya; leaves a higher one', () => {
      const fixed = [{ id: 'a', currencyCode: 'MRU', sellPrice: 400 }, { id: 'b', currencyCode: 'MRU', sellPrice: 600 }];
      expect(raisedPrices(10, { sellPrice: 11, discountPercent: null, fixed }, rates, steps).fixed)
        .toEqual([{ id: 'a', currencyCode: 'MRU', from: 400, to: 506 }]);
    });
  });
});
