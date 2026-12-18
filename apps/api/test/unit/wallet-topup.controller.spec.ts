import { Reflector } from '@nestjs/core';
import {
  WalletTopupAdminController, WalletTopupController, WalletTopupSettingsController,
} from '../../src/modules/wallet/topup/wallet-topup.controller';
import { EXPIRE_TOPUPS_JOB, WalletTopupExpiryProcessor } from '../../src/modules/wallet/topup/wallet-topup-expiry.processor';
import { PERMISSIONS_KEY } from '../../src/common/decorators/require-permissions.decorator';
import { IDEMPOTENT_KEY } from '../../src/common/idempotency/idempotent.decorator';

describe('wallet top-up routes', () => {
  const topups = {
    options: jest.fn().mockResolvedValue({ enabled: true }),
    create: jest.fn().mockResolvedValue({ id: 't1' }),
    listMine: jest.fn().mockResolvedValue({ data: [] }),
    forCustomer: jest.fn().mockResolvedValue({ id: 't1' }),
    attachProof: jest.fn().mockResolvedValue({ proofId: 'p1' }),
    submit: jest.fn().mockResolvedValue({ id: 't1' }),
    cancel: jest.fn().mockResolvedValue({ id: 't1' }),
    list: jest.fn().mockResolvedValue({ data: [] }),
    detail: jest.fn().mockResolvedValue({ id: 't1' }),
    proof: jest.fn().mockResolvedValue({ mime: 'image/png', data: new Uint8Array([1]) }),
    approve: jest.fn().mockResolvedValue({ id: 't1' }),
    reject: jest.fn().mockResolvedValue({ id: 't1' }),
    settings: jest.fn().mockResolvedValue({ enabled: true }),
    updateSettings: jest.fn().mockResolvedValue({ enabled: false }),
    expireStale: jest.fn().mockResolvedValue(2),
  };
  const reflector = new Reflector();
  const perms = (cls: object, method: string) =>
    reflector.get<string[]>(PERMISSIONS_KEY, (cls as Record<string, unknown>)[method] as () => void);

  beforeEach(() => jest.clearAllMocks());

  it('customer routes act for the signed-in customer only, and the request needs an Idempotency-Key', async () => {
    const c = new WalletTopupController(topups as never);
    await c.options('u1');
    await c.create('u1', { currency: 'MRU', amount: '500', accountKey: 'a' });
    await c.mine('u1', {});
    await c.one('u1', 't1');
    await c.proof('u1', 't1', { buffer: Buffer.from([1]), size: 1 });
    await c.submit('u1', 't1', { payerPhone: '22000000' });
    await c.cancel('u1', 't1');
    expect(topups.options).toHaveBeenCalledWith('u1');
    expect(topups.create).toHaveBeenCalledWith('u1', expect.objectContaining({ amount: '500' }));
    expect(topups.forCustomer).toHaveBeenCalledWith('t1', 'u1');
    expect(topups.attachProof).toHaveBeenCalledWith('u1', 't1', expect.anything());
    expect(topups.submit).toHaveBeenCalledWith('u1', 't1', { payerPhone: '22000000' });
    expect(topups.cancel).toHaveBeenCalledWith('u1', 't1');
    expect(reflector.get(IDEMPOTENT_KEY, WalletTopupController.prototype.create)).toBe(true);
  });

  it('staff routes: reading needs payments.read, deciding needs the manual-payment approval permission', async () => {
    const a = new WalletTopupAdminController(topups as never);
    await a.list({});
    await a.detail('t1');
    const staffer = { id: 'owner', email: null, roles: ['finance'], permissions: ['orders.fulfil_manual'] };
    await a.approve('t1', { amount: '450', note: 'n' }, staffer);
    await a.approve('t1', { amount: '550', note: 'n' }, { ...staffer, permissions: ['orders.fulfil_manual', 'wallet.adjust'] });
    await a.approve('t1', {}, { ...staffer, roles: ['super_admin'], permissions: [] });
    await a.reject('t1', { reason: 'لم يصل' }, 'owner');
    const res = { setHeader: jest.fn(), end: jest.fn() };
    await a.receipt('t1', 'p1', res as never);
    expect(topups.proof).toHaveBeenCalledWith('t1', 'p1');
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    // إضافة أكثر من المطلوب تحتاج wallet.adjust (المالك super_admin يملكها ضمنًا)
    expect(topups.approve).toHaveBeenNthCalledWith(1, 'owner', 't1', { amount: '450', note: 'n' }, { aboveRequest: false });
    expect(topups.approve).toHaveBeenNthCalledWith(2, 'owner', 't1', { amount: '550', note: 'n' }, { aboveRequest: true });
    expect(topups.approve).toHaveBeenNthCalledWith(3, 'owner', 't1', {}, { aboveRequest: true });
    expect(topups.reject).toHaveBeenCalledWith('owner', 't1', 'لم يصل');

    const p = WalletTopupAdminController.prototype;
    expect(perms(p, 'list')).toEqual(['payments.read']);
    expect(perms(p, 'detail')).toEqual(['payments.read']);
    expect(perms(p, 'receipt')).toEqual(['payments.read']);
    expect(perms(p, 'approve')).toEqual(['orders.fulfil_manual']);
    expect(perms(p, 'reject')).toEqual(['orders.fulfil_manual']);
  });

  it('settings: read with payments.read, change with settings.manage', async () => {
    const s = new WalletTopupSettingsController(topups as never);
    await s.get();
    const dto = { enabled: false, min: {}, max: {}, maxOpenPerUser: 3, expireHours: 48 };
    await s.set(dto, 'owner');
    expect(topups.updateSettings).toHaveBeenCalledWith(dto, 'owner');
    expect(perms(WalletTopupSettingsController.prototype, 'get')).toEqual(['payments.read']);
    expect(perms(WalletTopupSettingsController.prototype, 'set')).toEqual(['settings.manage']);
  });

  it('the expiry job runs the sweep, registers itself outside tests and refuses unknown jobs', async () => {
    const queue = { add: jest.fn().mockResolvedValue({}) };
    const p = new WalletTopupExpiryProcessor(topups as never, queue as never);
    await expect(p.process({ name: EXPIRE_TOPUPS_JOB } as never)).resolves.toEqual({ expired: 2 });
    await expect(p.process({ name: 'other' } as never)).rejects.toThrow('Unknown');

    await p.onModuleInit();
    expect(queue.add).not.toHaveBeenCalled();
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await p.onModuleInit();
    } finally {
      process.env.NODE_ENV = env;
    }
    expect(queue.add).toHaveBeenCalledWith(EXPIRE_TOPUPS_JOB, {}, expect.objectContaining({ jobId: `cron-${EXPIRE_TOPUPS_JOB}` }));
  });
});
