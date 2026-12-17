import { activationStatus, afterDiscount, mapLimit } from '../../src/modules/providers/gamesdrop-activation';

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

  it('supplier price above the most we pay stays off', () => {
    expect(activationStatus(base, ok(1.05))).toBe('price_rose');
  });

  it('a selling price that does not cover the supplier stays off, whatever the link allows', () => {
    expect(activationStatus({ ...base, maxCost: 2, lowestSellUsd: 1 }, ok(1))).toBe('below_cost');
    expect(activationStatus({ ...base, maxCost: 2, lowestSellUsd: 1 }, ok(1.5))).toBe('below_cost');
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
});
