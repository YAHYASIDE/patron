import { TrialCatalogService } from '../../src/modules/providers/trial-catalog.service';
import { TrialModeController } from '../../src/modules/catalog/trial-mode.controller';
import { ReloadlyAdapter } from '../../src/modules/providers/adapters/reloadly.adapter';

describe('TrialCatalogService (what trial mode adds)', () => {
  const build = (over: { enabled?: boolean; reloadly?: unknown; sandbox?: boolean; runs?: unknown[] } = {}) => {
    const prisma = {
      provider: { findUnique: jest.fn().mockResolvedValue(over.reloadly === undefined ? null : over.reloadly) },
      systemSetting: { upsert: jest.fn().mockResolvedValue({}) },
      product: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
      category: { upsert: jest.fn().mockResolvedValue({ id: 'cat' }) },
      productProvider: { createMany: jest.fn() },
      $transaction: jest.fn(),
    };
    const census = { readCatalog: jest.fn().mockResolvedValue({ provider: { id: 'gd' }, unique: [] }) };
    const runs = [...(over.runs ?? [{ created: 500, remaining: 700 }, { created: 500, remaining: 200 }, { created: 200, remaining: 0 }])];
    const catalogImport = { run: jest.fn(() => Promise.resolve(runs.shift() ?? { created: 0, remaining: 0 })) };
    const adapter = Object.create(ReloadlyAdapter.prototype);
    adapter.isSandbox = () => over.sandbox ?? false;
    adapter.read = jest.fn().mockResolvedValue({ totalPages: 1, content: [] });
    const registry = { credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {} }) };
    const staff = { notify: jest.fn() };
    const trial = { enabled: jest.fn().mockResolvedValue(over.enabled ?? true), onEnabled: jest.fn() };
    const svc = new TrialCatalogService(prisma as any, census as any, catalogImport as any, registry as any, staff as any, trial as any);
    return { svc, prisma, census, catalogImport, staff, trial, adapter };
  };

  it('does nothing while trial mode is off', async () => {
    const { svc, census } = build({ enabled: false });
    expect(await svc.fill('boot')).toEqual({ skipped: 'off' });
    expect(census.readCatalog).not.toHaveBeenCalled();
  });

  it('adds every remaining GamesDrop batch with one catalog read, then tells the owner once', async () => {
    const { svc, census, catalogImport, staff, prisma } = build();
    const res: any = await svc.fill('switch');
    expect(census.readCatalog).toHaveBeenCalledTimes(1);
    expect(catalogImport.run).toHaveBeenCalledTimes(3);
    expect(res.gamesdrop).toEqual({ created: 1200, remaining: 0 });
    expect(res.reloadly).toEqual({ skipped: 'no_provider' });
    expect(prisma.systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: 'store.trial_show_all.fill' } }));
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'store.trial_fill', title: expect.stringContaining('1200') }));
  });

  it('stops when the import is busy, and does not notify when nothing was added', async () => {
    const { svc, staff } = build({ runs: [{ skipped: 'running' }] });
    const res: any = await svc.fill('switch');
    expect(res.gamesdrop).toEqual({ created: 0, remaining: null, skipped: 'running' });
    expect(staff.notify).not.toHaveBeenCalled();
  });

  it('never shows Reloadly sandbox prices to customers', async () => {
    const { svc, adapter } = build({ reloadly: { id: 'rl', isActive: true }, sandbox: true });
    const res: any = await svc.fill('switch');
    expect(res.reloadly).toEqual({ skipped: 'sandbox' });
    expect(adapter.read).not.toHaveBeenCalled();
  });

  it('a supplier error is reported in the summary, not thrown', async () => {
    const { svc, census } = build();
    census.readCatalog.mockRejectedValue(new Error('GamesDrop down'));
    const res: any = await svc.fill('switch');
    expect(res.gamesdrop).toEqual({ error: 'GamesDrop down' });
  });

  it('registers itself to run when the owner switches trial mode on', () => {
    const { svc, trial } = build();
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    svc.onApplicationBootstrap();
    process.env.NODE_ENV = env;
    expect(trial.onEnabled).toHaveBeenCalledTimes(1);
  });
});

describe('TrialModeController', () => {
  it('reads and saves the switch for the signed-in owner', async () => {
    const trial = { state: jest.fn().mockResolvedValue({ enabled: true }), set: jest.fn().mockResolvedValue({ enabled: false }) };
    const ctrl = new TrialModeController(trial as any);
    expect(await ctrl.state()).toEqual({ enabled: true });
    expect(await ctrl.set({ enabled: false }, 'owner')).toEqual({ enabled: false });
    expect(trial.set).toHaveBeenCalledWith(false, 'owner');
  });
});
