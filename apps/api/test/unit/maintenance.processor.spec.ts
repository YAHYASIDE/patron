import { patronRepeatStrategy } from '../../src/modules/queues/processors/patron-repeat';
import { MaintenanceProcessor } from '../../src/modules/queues/processors/maintenance.processor';
import { JOBS } from '../../src/modules/queues/queue.constants';
import {
  SUPPLIER_QUEUE, SUPPLIER_SCHEDULE, SupplierCatalogProcessor, moveSupplierSchedules,
} from '../../src/modules/queues/processors/supplier-catalog.processor';

describe('MaintenanceProcessor', () => {
  let quotes: any;
  let orders: any;
  let fx: any;
  let providers: any;
  let wallet: any;
  let idempotency: any;
  let rollup: any;
  let retention: any;
  let processor: MaintenanceProcessor;

  const job = (name: string): any => ({ name, data: {}, id: '1', attemptsMade: 0 });

  beforeEach(() => {
    quotes = { expireStale: jest.fn().mockResolvedValue(4) };
    orders = { expireUnpaid: jest.fn().mockResolvedValue(2) };
    fx = {
      syncFromFeed: jest.fn().mockResolvedValue({ updated: 3 }),
      findStale: jest.fn().mockResolvedValue([]),
    };
    providers = { runHealthChecks: jest.fn().mockResolvedValue(5) };
    wallet = { findDrift: jest.fn().mockResolvedValue([]) };
    idempotency = { purgeExpired: jest.fn().mockResolvedValue({ count: 12 }) };
    rollup = { rollupRecent: jest.fn().mockResolvedValue(3) };
    retention = {
      runAll: jest.fn().mockResolvedValue({ purged: 9 }),
      tableSizes: jest.fn().mockResolvedValue([]),
    };
    processor = new MaintenanceProcessor(quotes, orders, fx, providers, wallet, idempotency, rollup, retention, {} as any);
  });

  it('purges customer login details every 5 minutes (skipped when the service is absent)', async () => {
    expect(await processor.process(job(JOBS.PURGE_SENSITIVE))).toEqual({ skipped: 'unavailable' });
    const sensitive = { purge: jest.fn().mockResolvedValue({ orders: 2, quotes: 1 }) };
    const withPurge = new MaintenanceProcessor(quotes, orders, fx, providers, wallet, idempotency, rollup, retention, {} as any, sensitive as any);
    expect(await withPurge.process(job(JOBS.PURGE_SENSITIVE))).toEqual({ orders: 2, quotes: 1 });
  });

  it('expires stale quotes', async () => {
    expect(await processor.process(job(JOBS.EXPIRE_QUOTES))).toEqual({ expired: 4 });
    expect(quotes.expireStale).toHaveBeenCalledTimes(1);
  });

  it('cancels unpaid orders older than the 30-minute window', async () => {
    expect(await processor.process(job(JOBS.EXPIRE_ORDERS))).toEqual({ cancelled: 2 });
    expect(orders.expireUnpaid).toHaveBeenCalledWith(30);
  });

  describe('sync-fx', () => {
    it('merges the sync result with an empty stale list when all rates are fresh', async () => {
      const result = await processor.process(job(JOBS.SYNC_FX));
      expect(result).toEqual({ updated: 3, stale: [] });
      expect(fx.syncFromFeed).toHaveBeenCalledTimes(1);
    });

    it('loudly logs and reports stale rates', async () => {
      fx.findStale.mockResolvedValue(['USD/NGN', 'USD/GHS']);
      const errSpy = jest.spyOn((processor as any).logger, 'error').mockImplementation(() => undefined);

      const result = await processor.process(job(JOBS.SYNC_FX));

      expect(result).toEqual({ updated: 3, stale: ['USD/NGN', 'USD/GHS'] });
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('USD/NGN, USD/GHS'));
    });
  });

  it('runs provider health checks', async () => {
    expect(await processor.process(job(JOBS.PROVIDER_HEALTH))).toEqual({ providers: 5 });
  });

  it('purges expired idempotency records and returns the count', async () => {
    expect(await processor.process(job(JOBS.PURGE_IDEMPOTENCY))).toEqual({ purged: 12 });
  });

  describe('reconcile-wallets', () => {
    it('reports zero drift without alerting when the ledger balances', async () => {
      const errSpy = jest.spyOn((processor as any).logger, 'error').mockImplementation(() => undefined);
      expect(await processor.process(job(JOBS.RECONCILE_WALLETS))).toEqual({ drift: 0 });
      expect(errSpy).not.toHaveBeenCalled();
    });

    it('alerts (but does not auto-correct) when drift is detected', async () => {
      const drift = [{ walletId: 'w1' }, { walletId: 'w2' }];
      wallet.findDrift.mockResolvedValue(drift);
      const errSpy = jest.spyOn((processor as any).logger, 'error').mockImplementation(() => undefined);

      const result = await processor.process(job(JOBS.RECONCILE_WALLETS));

      expect(result).toEqual({ drift: 2 });
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('2 wallet(s)'), drift);
    });
  });

  it('re-rolls the last three days of rollups', async () => {
    expect(await processor.process(job(JOBS.ROLLUP_DAILY))).toEqual({ days: 3 });
    expect(rollup.rollupRecent).toHaveBeenCalledWith(3);
  });

  it('delegates retention wholesale to runAll', async () => {
    expect(await processor.process(job(JOBS.RETENTION))).toEqual({ purged: 9 });
    expect(retention.runAll).toHaveBeenCalledTimes(1);
  });

  describe('table-sizes', () => {
    it('logs the five largest tables and returns the total count', async () => {
      retention.tableSizes.mockResolvedValue([
        { table: 'a', size: '9GB' }, { table: 'b', size: '8GB' }, { table: 'c', size: '7GB' },
        { table: 'd', size: '6GB' }, { table: 'e', size: '5GB' }, { table: 'f', size: '1GB' },
      ]);
      const logSpy = jest.spyOn((processor as any).logger, 'log').mockImplementation(() => undefined);

      const result = await processor.process(job(JOBS.TABLE_SIZES));

      expect(result).toEqual({ tables: 6 });
      const msg = logSpy.mock.calls[0][0];
      expect(msg).toContain('a=9GB');
      expect(msg).toContain('e=5GB');
      // only the top five are logged.
      expect(msg).not.toContain('f=1GB');
    });
  });

  it('a supplier job left over from the old schedule is skipped here: it runs in its own queue', async () => {
    expect(await processor.process(job(JOBS.PRICE_WATCH))).toEqual({ skipped: 'moved' });
    expect(await processor.process(job(JOBS.BULK_CATALOG))).toEqual({ skipped: 'moved' });
  });

  it('throws on an unknown maintenance job so BullMQ retries/parks it', async () => {
    await expect(processor.process(job('made-up'))).rejects.toThrow('Unknown maintenance job "made-up"');
  });

  it('propagates a handler error to BullMQ rather than swallowing it', async () => {
    quotes.expireStale.mockRejectedValue(new Error('db timeout'));
    await expect(processor.process(job(JOBS.EXPIRE_QUOTES))).rejects.toThrow('db timeout');
  });
});

describe('SupplierCatalogProcessor (طابور مهام المورّد الطويلة)', () => {
  const job = (name: string): any => ({ name, data: {}, id: '1', attemptsMade: 0 });
  let priceWatch: any;
  let bulk: any;
  let airtime: any;
  let giftcards: any;
  let topups: any;
  let processor: SupplierCatalogProcessor;

  beforeEach(() => {
    priceWatch = { run: jest.fn().mockResolvedValue({ checked: 5, frozen: 1 }) };
    bulk = { run: jest.fn().mockResolvedValue({ created: 3 }) };
    airtime = { run: jest.fn().mockResolvedValue({ created: 7 }), gate: jest.fn().mockResolvedValue({ changed: 0 }) };
    giftcards = { run: jest.fn().mockResolvedValue({ created: 2 }) };
    topups = { run: jest.fn().mockResolvedValue({ created: 4 }), resumeIfInterrupted: jest.fn().mockResolvedValue({ skipped: 'nothing' }) };
    processor = new SupplierCatalogProcessor(priceWatch, bulk, airtime, giftcards, topups);
  });

  it('runs the nightly supplier top-ups import as a scheduled run', async () => {
    expect(await processor.process(job(JOBS.SUPPLIER_TOPUPS))).toEqual({ created: 4 });
    expect(topups.run).toHaveBeenCalledWith('schedule');
  });

  it('checks every 10 minutes for a top-ups import a restart interrupted', async () => {
    expect(await processor.process(job(JOBS.SUPPLIER_TOPUPS_RESUME))).toEqual({ skipped: 'nothing' });
    expect(topups.resumeIfInterrupted).toHaveBeenCalled();
    expect(topups.run).not.toHaveBeenCalled();
  });

  it('runs the daily Reloadly gift card linking as a scheduled run', async () => {
    expect(await processor.process(job(JOBS.RELOADLY_GIFTCARDS))).toEqual({ created: 2 });
    expect(giftcards.run).toHaveBeenCalledWith('schedule');
  });

  it('runs the daily international airtime sync and the half-hourly visibility gate', async () => {
    expect(await processor.process(job(JOBS.INTL_AIRTIME))).toEqual({ created: 7 });
    expect(airtime.run).toHaveBeenCalledWith('schedule');
    expect(await processor.process(job(JOBS.INTL_AIRTIME_GATE))).toEqual({ changed: 0 });
    expect(airtime.gate).toHaveBeenCalledWith('schedule');
  });

  it('runs the daily supplier price watch as a scheduled run', async () => {
    expect(await processor.process(job(JOBS.PRICE_WATCH))).toEqual({ checked: 5, frozen: 1 });
    expect(priceWatch.run).toHaveBeenCalledWith('schedule');
  });

  it('runs the daily bulk catalog (Steam keys, other-country cards): price check from the catalog, then new ones', async () => {
    expect(await processor.process(job(JOBS.BULK_CATALOG))).toEqual({ created: 3 });
    expect(bulk.run).toHaveBeenCalledWith('schedule');
  });

  it('throws on a job that is not its own', () => {
    expect(() => processor.process(job(JOBS.EXPIRE_QUOTES))).toThrow(`Unknown supplier job "${JOBS.EXPIRE_QUOTES}"`);
  });

  it('runs one job at a time, in its own queue, with a lock long enough for a catalog read', () => {
    expect(Reflect.getMetadata('bullmq:processor_metadata', SupplierCatalogProcessor)).toEqual({ name: SUPPLIER_QUEUE });
    expect(Reflect.getMetadata('bullmq:worker_metadata', SupplierCatalogProcessor)).toEqual({ concurrency: 1, lockDuration: 300_000, settings: { repeatStrategy: patronRepeatStrategy } });
  });

  it('moves the old maintenance schedules to the supplier queue, keeping the times', async () => {
    const maintenance = {
      getRepeatableJobs: jest.fn().mockResolvedValue([
        { name: JOBS.PRICE_WATCH, key: 'k-price' }, { name: JOBS.EXPIRE_QUOTES, key: 'k-quotes' }, { name: JOBS.BULK_CATALOG, key: 'k-bulk' },
      ]),
      removeRepeatableByKey: jest.fn().mockResolvedValue(true),
    };
    const supplier = { add: jest.fn() };
    await moveSupplierSchedules(maintenance as any, supplier as any);
    expect(maintenance.removeRepeatableByKey.mock.calls).toEqual([['k-price'], ['k-bulk']]);
    expect(supplier.add).toHaveBeenCalledTimes(SUPPLIER_SCHEDULE.length);
    expect(supplier.add).toHaveBeenCalledWith(JOBS.BULK_CATALOG, {}, expect.objectContaining({ repeat: { pattern: '27 2 * * *' }, jobId: 'cron-bulk-catalog' }));
    expect(supplier.add).toHaveBeenCalledWith(JOBS.PRICE_WATCH, {}, expect.objectContaining({ repeat: { pattern: '43 5 * * *' } }));
    expect(supplier.add).toHaveBeenCalledWith(JOBS.INTL_AIRTIME, {}, expect.objectContaining({ repeat: { pattern: '13 4 * * *' } }));
    expect(supplier.add).toHaveBeenCalledWith(JOBS.INTL_AIRTIME_GATE, {}, expect.objectContaining({ repeat: { pattern: '7,37 * * * *' } }));
    expect(supplier.add).toHaveBeenCalledWith(JOBS.RELOADLY_GIFTCARDS, {}, expect.objectContaining({ repeat: { pattern: '53 4 * * *' } }));
  });
});

describe('جدولة المهام بعد تحديث محلل المواعيد', () => {
  it('يحافظ على مواعيد التسليم والاسترجاع والنسخ الاحتياطي بتوقيت غرينتش', () => {
    const start = Date.UTC(2026, 11, 31, 23, 59, 50);
    const midnight = Date.UTC(2027, 0, 1);
    expect(patronRepeatStrategy(start, { pattern: '* * * * *', tz: 'UTC' })).toBe(midnight);
    expect(patronRepeatStrategy(start, { pattern: '7,22,37,52 * * * *', tz: 'UTC' })).toBe(midnight + 420000);
    expect(patronRepeatStrategy(start, { pattern: '0 4 * * *', tz: 'UTC' })).toBe(midnight + 14400000);
    expect(patronRepeatStrategy(start, { every: 60000 })).toBe(midnight);
    expect(patronRepeatStrategy(start, { pattern: '* * * * *', endDate: start - 1 })).toBeUndefined();
  });
});
