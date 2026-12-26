import { anyFunded, balanceVerdict, BALANCE_MAX_AGE_MS, funded, purchaseFunded } from '../../src/modules/providers/supplier-balance';
import { parseBalanceFailure } from "../../src/modules/providers/balance-failure";

const at = (msAgo = 0) => new Date(Date.now() - msAgo);
const snap = (o: Partial<{ code: string; balance: number; balanceCurrency: string | null; balanceAt: Date | null }> = {}) => ({
  code: 'bulkepin', balance: 100, balanceCurrency: 'USD', balanceAt: at(), ...o,
});

describe('supplier balance availability', () => {
  it('covers, short and unknown', () => {
    expect(balanceVerdict(snap(), 100)).toBe('covers');
    expect(balanceVerdict(snap(), 100.01)).toBe('short');
    expect(balanceVerdict(snap({ balanceAt: null }), 1)).toBe('unknown');
    expect(balanceVerdict(snap({ balanceAt: at(BALANCE_MAX_AGE_MS + 1000) }), 1)).toBe('unknown');
    expect(balanceVerdict(snap({ balanceCurrency: 'EUR' }), 1)).toBe('unknown');
  });

  it('unknown balance: insufficient for Bulk Epin / FazerCards / Reloadly, previous behaviour for GamesDrop', () => {
    for (const code of ['bulkepin', 'fazercards', 'reloadly']) expect(funded(snap({ code, balanceAt: null }), 1)).toBe(false);
    expect(funded(snap({ code: 'gamesdrop', balanceAt: null }), 1)).toBe(true);
    expect(funded(snap({ code: 'foxreload', balanceAt: null }), 1)).toBe(true);
    // رصيد معروف لا يكفي يمنع عند الجميع
    expect(funded(snap({ code: 'gamesdrop', balance: 0 }), 1)).toBe(false);
    expect(funded(null, 1)).toBe(true);
  });

  it('one funded supplier among several is enough, per quantity', () => {
    const links = [
      { providerCost: '9', provider: snap({ balance: 0 }) },
      { providerCost: '9.5', provider: snap({ code: 'fazercards', balance: 20 }) },
    ];
    expect(anyFunded(links, 1)).toBe(true);
    expect(anyFunded(links, 2)).toBe(true);
    expect(anyFunded(links, 3)).toBe(false);
  });
});

describe('trial reserve and failed-order display', () => {
  it('rejects the observed 8.69 USD purchase at 12.10 USD before payment', () => {
    const p = snap({ code: 'gamesdrop', balance: 12.1 });
    expect(purchaseFunded(p, 8.69, Date.now(), false)).toBe(true);
    expect(purchaseFunded(p, 8.69, Date.now(), true)).toBe(false);
    expect(purchaseFunded(snap({ balance: 17.38 }), 8.69, Date.now(), true)).toBe(true);
    expect(purchaseFunded(snap({ balanceAt: null }), 8.69, Date.now(), true)).toBe(false);
    expect(parseBalanceFailure('all_providers_failed: balance_guard: gamesdrop need 8.69 is above 50% of the balance 12.1 USD')).toEqual({
      code: 'gamesdrop', requiredUsd: 17.38, balanceUsd: 12.1, shortUsd: 5.28, share: 0.5,
    });
  });
  it('does not invent a shortage for a non-USD balance or a different error', () => {
    expect(parseBalanceFailure('all_providers_failed: balance_short: gamesdrop balance 10 EUR does not cover 8.69 USD')?.shortUsd).toBeNull();
    expect(parseBalanceFailure('all_providers_failed: daily_limit: gamesdrop')).toBeNull();
  });
});
