import {
  baseSellAfterDiscount, forAvailability, readTrial, trialOpens, trialSellable, trialUnavailable, visibleToCustomers, visibleWhere, TRIAL_FLAGS,
} from '../../src/modules/catalog/trial-mode';
import { TrialModeService } from '../../src/modules/catalog/trial-mode.service';

describe('trial mode (show every supplier product)', () => {
  it('reads the setting: a missing row or a bad value means off', () => {
    expect(readTrial(undefined).enabled).toBe(false);
    expect(readTrial('yes').enabled).toBe(false);
    expect(readTrial({ enabled: 'true' }).enabled).toBe(false);
    expect(readTrial({ enabled: true, at: 'x', by: 'u' })).toEqual({ enabled: true, at: 'x', by: 'u' });
  });

  it('opens a product hidden by a system mark, never one the owner hid', () => {
    expect(trialOpens({ airtimeHeld: { reason: 'low_balance' } })).toBe(true);
    expect(trialOpens({ airtimeHeld: { reason: 'cost_above_balance' } })).toBe(true);
    expect(trialOpens({ gamesdropDraft: { reviewRequired: true } })).toBe(true);
    expect(trialOpens({ keyPruned: true })).toBe(true);
    // the owner hid it by hand (no system mark), or hid it on top of a mark
    expect(trialOpens(null)).toBe(false);
    expect(trialOpens({ guide: {} })).toBe(false);
    expect(trialOpens({ airtimeHeld: { reason: 'x' }, ownerHidden: true })).toBe(false);
    // a price lock alone is the owner's, not a stop
    expect(trialOpens({ priceLocked: { at: 'x' } })).toBe(false);
    expect(TRIAL_FLAGS).not.toContain('priceLocked');
  });

  it('shows out-of-stock and price-stopped products as unavailable rather than hiding them', () => {
    for (const k of ['keyPaused', 'airtimeGone', 'airtimeStopped', 'lockedStop', 'priceJumpStop', 'autoFrozen', 'keyPruned', 'giftGone']) {
      expect(trialUnavailable({ [k]: true })).toBe(true);
    }
    expect(trialUnavailable({ airtimeHeld: { reason: 'low_balance' } })).toBe(false);
    // رمز PIN لم يُجرَّب: يظهر ولا يُشترى بمال حقيقي
    expect(trialUnavailable({ airtimeHeld: { reason: 'pin_unverified' } })).toBe(true);
    const priced = { costPrice: 4, sellPrice: 5, discountPercent: null };
    expect(forAvailability({ isActive: false, metadata: { keyPaused: true }, ...priced }, true).isActive).toBe(false);
    expect(forAvailability({ isActive: false, metadata: { airtimeHeld: {} }, ...priced }, true).isActive).toBe(true);
    // off: nothing changes
    expect(forAvailability({ isActive: false, metadata: { airtimeHeld: {} }, ...priced }, false).isActive).toBe(false);
    expect(forAvailability({ isActive: false, metadata: { ownerHidden: true, airtimeHeld: {} }, ...priced }, true).isActive).toBe(false);
  });

  it('sells a trial-opened product only with a known cost below its price after discount', () => {
    const m = { airtimeHeld: { reason: 'low_balance' } };
    expect(trialSellable({ metadata: m, costPrice: 4 }, 5)).toBe(true);
    expect(trialSellable({ metadata: m, costPrice: null }, 5)).toBe(false);
    expect(trialSellable({ metadata: m, costPrice: 0 }, 5)).toBe(false);
    expect(trialSellable({ metadata: m, costPrice: 5 }, 5)).toBe(false);
    expect(trialSellable({ metadata: m, costPrice: 6 }, 5)).toBe(false);
    expect(trialSellable({ metadata: m, costPrice: 4 }, null)).toBe(false);
    // the discount counts: 5 − 20% = 4 is not above a cost of 4
    expect(baseSellAfterDiscount({ sellPrice: 5, discountPercent: 20 })).toBe(4);
    expect(forAvailability({ isActive: false, metadata: m, costPrice: 4, sellPrice: 5, discountPercent: 20 }, true).isActive).toBe(false);
    expect(baseSellAfterDiscount({})).toBeNull();
  });

  it('visibility is the plain isActive filter when off, and adds only flagged rows when on', () => {
    expect(visibleWhere(false)).toEqual({ isActive: true });
    const on = visibleWhere(true) as any;
    expect(on.OR[0]).toEqual({ isActive: true });
    expect(on.OR[1].isActive).toBe(false);
    expect(visibleToCustomers({ isActive: true }, false)).toBe(true);
    expect(visibleToCustomers({ isActive: false, metadata: { airtimeHeld: {} } }, false)).toBe(false);
    expect(visibleToCustomers({ isActive: false, metadata: { airtimeHeld: {} } }, true)).toBe(true);
  });

  describe('TrialModeService', () => {
    const prisma = () => ({
      systemSetting: { findUnique: jest.fn(), upsert: jest.fn().mockReturnValue('upsert') },
      auditLog: { create: jest.fn().mockReturnValue('audit') },
      $transaction: jest.fn().mockResolvedValue([]),
      $queryRaw: jest.fn().mockResolvedValue([]),
    });

    it('caches the setting for a few seconds instead of reading it on every page', async () => {
      const db = prisma();
      db.systemSetting.findUnique.mockResolvedValue({ value: { enabled: true } });
      const svc = new TrialModeService(db as any);
      expect(await svc.enabled()).toBe(true);
      expect(await svc.enabled()).toBe(true);
      expect(db.systemSetting.findUnique).toHaveBeenCalledTimes(1);
    });

    it('saves with an audit row, and starts the fill only when switched on', async () => {
      const db = prisma();
      db.systemSetting.findUnique.mockResolvedValue({ value: { enabled: false } });
      const svc = new TrialModeService(db as any);
      const fill = jest.fn();
      svc.onEnabled(fill);
      await svc.set(true, 'owner');
      expect(db.$transaction).toHaveBeenCalledWith(['upsert', 'audit']);
      expect(db.auditLog.create.mock.calls[0][0].data).toMatchObject({ action: 'store.trial_on', userId: 'owner' });
      expect(fill).toHaveBeenCalledTimes(1);
      expect(await svc.enabled()).toBe(true);

      db.systemSetting.findUnique.mockResolvedValue({ value: { enabled: true } });
      await svc.set(false, 'owner');
      expect(db.auditLog.create.mock.calls[1][0].data.action).toBe('store.trial_off');
      expect(fill).toHaveBeenCalledTimes(1);
      expect(await svc.enabled()).toBe(false);
    });

    it('a failing listener does not break the switch', async () => {
      const db = prisma();
      db.systemSetting.findUnique.mockResolvedValue(null);
      const svc = new TrialModeService(db as any);
      svc.onEnabled(() => {
        throw new Error('boom');
      });
      await expect(svc.set(true, 'owner')).resolves.toMatchObject({ opened: 0 });
    });
  });
});
