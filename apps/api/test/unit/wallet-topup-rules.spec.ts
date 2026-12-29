import { Prisma } from '@prisma/client';
import {
  DEFAULT_TOPUP_SETTINGS, accountsForRegion, amountProblem, normalizeTopupSettings, topupMarket,
} from '../../src/modules/wallet/topup/topup-rules';
import { ManualAccount } from '../../src/modules/payments/gateways/manual.gateway';

const D = (v: string | number) => new Prisma.Decimal(v);

describe('wallet top-up rules', () => {
  describe('normalizeTopupSettings', () => {
    it('falls back to the defaults when nothing is stored (on, with limits per currency)', () => {
      const s = normalizeTopupSettings(null);
      expect(s).toEqual(DEFAULT_TOPUP_SETTINGS);
      expect(s.enabled).toBe(true);
      expect(s.min.MRU).toBe('100');
      expect(s.max.MRU).toBe('50000');
      expect(s.min.USD).toBe('5');
      expect(s.maxOpenPerUser).toBe(3);
      expect(s.expireHours).toBe(48);
    });

    it('keeps what the owner saved and drops broken values', () => {
      const s = normalizeTopupSettings({
        enabled: false,
        min: { MRU: 200, usd: '1', XOF: 'abc', EUR: -3 },
        max: { MRU: '9000' },
        maxOpenPerUser: 5,
        expireHours: 0,
      });
      expect(s.enabled).toBe(false);
      // the owner's map replaces the defaults (a currency left out is not offered)
      expect(s.min).toEqual({ MRU: '200', USD: '1' });
      expect(s.max).toEqual({ MRU: '9000' });
      expect(s.maxOpenPerUser).toBe(5);
      // an impossible expiry falls back to the default
      expect(s.expireHours).toBe(48);
    });
  });

  describe('amountProblem', () => {
    const s = DEFAULT_TOPUP_SETTINGS;
    it('accepts an amount inside the limits', () => {
      expect(amountProblem(D('100'), 'MRU', 2, s)).toBeNull();
      expect(amountProblem(D('50000'), 'MRU', 2, s)).toBeNull();
    });
    it('refuses below the minimum or above the maximum with the limits', () => {
      expect(amountProblem(D('99.99'), 'MRU', 2, s)).toMatchObject({ error: 'TOPUP_AMOUNT_OUT_OF_RANGE', min: '100', max: '50000' });
      expect(amountProblem(D('50000.01'), 'MRU', 2, s)).toMatchObject({ error: 'TOPUP_AMOUNT_OUT_OF_RANGE' });
    });
    it('refuses more decimals than the currency has, and zero', () => {
      expect(amountProblem(D('150.5'), 'DZD', 0, { ...s, min: { DZD: '100' }, max: { DZD: '9000' } })).toMatchObject({ error: 'TOPUP_AMOUNT_INVALID' });
      expect(amountProblem(D('0'), 'MRU', 2, s)).toMatchObject({ error: 'TOPUP_AMOUNT_INVALID' });
    });
    it('refuses a currency the owner set no limits for', () => {
      expect(amountProblem(D('10'), 'GBP', 2, s)).toMatchObject({ error: 'TOPUP_CURRENCY_UNSUPPORTED' });
    });
  });

  describe('topupMarket', () => {
    const mr = { code: 'MR', currency: 'MRU', currencies: [] as string[] };
    const ml = { code: 'ML', currency: 'XOF', currencies: ['USD'] };

    it('uses the customer country when the owner serves it', () => {
      expect(topupMarket([mr, ml], 'ML')).toEqual({ region: 'ML', currencies: ['XOF', 'USD'] });
    });
    it('sends a customer from a country not served to the home market (Mauritania)', () => {
      expect(topupMarket([ml, mr], 'FR')).toEqual({ region: 'MR', currencies: ['MRU'] });
      expect(topupMarket([ml, mr], null)).toEqual({ region: 'MR', currencies: ['MRU'] });
    });
    it('without any served country keeps the store regions (others pay in dollars)', () => {
      expect(topupMarket([], 'MR')).toEqual({ region: 'MR', currencies: ['MRU'] });
      expect(topupMarket([], 'DZ')).toEqual({ region: 'DZ', currencies: ['DZD', 'USD'] });
      expect(topupMarket([], 'FR')).toEqual({ region: 'XX', currencies: ['USD'] });
    });
  });

  describe('accountsForRegion', () => {
    const acc = (o: Partial<ManualAccount>): ManualAccount => ({
      id: 'a', method: 'Bankily', countries: [], accountName: '', accountNumber: '22000000', kind: 'mobile', enabled: true, ...o,
    });
    it('keeps only usable accounts of the region (or of every country), like checkout', () => {
      const list = [
        acc({ id: 'mr', countries: ['MR'] }),
        acc({ id: 'ml', countries: ['ML'] }),
        acc({ id: 'all', countries: [] }),
        acc({ id: 'off', countries: ['MR'], enabled: false }),
        acc({ id: 'nonumber', countries: ['MR'], accountNumber: '  ' }),
        acc({ id: 'xx', countries: ['XX'] }),
      ];
      expect(accountsForRegion(list, 'MR').map((a) => a.id)).toEqual(['mr', 'all']);
      expect(accountsForRegion(list, 'XX').map((a) => a.id)).toEqual(['all', 'xx']);
    });
  });
});
