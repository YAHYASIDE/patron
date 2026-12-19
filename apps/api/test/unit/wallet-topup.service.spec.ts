import { Prisma } from '@prisma/client';
import { WalletTopupService, submittedKey } from '../../src/modules/wallet/topup/wallet-topup.service';
import { MANUAL_ACCOUNTS_KEY, MANUAL_NOTE_KEY } from '../../src/modules/payments/gateways/manual.gateway';
import { TOPUP_SETTINGS_KEY } from '../../src/modules/wallet/topup/topup-rules';

const D = (v: string | number) => new Prisma.Decimal(v);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

const ACCOUNTS = [
  { id: 'acc-mr', method: 'Bankily', accountNumber: '20000000', accountName: 'Shop', kind: 'mobile', enabled: true, countries: ['MR'] },
  { id: 'acc-ml', method: 'Orange Money', accountNumber: '70000000', kind: 'mobile', enabled: true, countries: ['ML'] },
];

function row(over: Record<string, unknown> = {}) {
  return {
    id: 't1', number: 'TP-20261218-01000000', userId: 'u1', currency: 'MRU', amount: D(500), creditedAmount: null,
    status: 'AWAITING_TRANSFER', accountKey: 'acc-mr', accountMethod: 'Bankily', accountName: 'Shop', accountNumber: '20000000',
    payerPhone: null, reference: null, reviewedById: null, reviewedAt: null, reviewNote: null, rejectReason: null,
    walletTransactionId: null, submittedAt: null, closedAt: null, createdAt: new Date('2026-12-18T10:00:00Z'), updatedAt: new Date(),
    ...over,
  };
}

describe('WalletTopupService', () => {
  let prisma: any;
  let tx: any;
  let audit: any;
  let wallet: any;
  let reference: any;
  let uploads: any;
  let staff: any;
  let service: WalletTopupService;
  let settings: Record<string, unknown>;

  beforeEach(() => {
    settings = {
      [MANUAL_ACCOUNTS_KEY]: ACCOUNTS,
      [MANUAL_NOTE_KEY]: 'نؤكد خلال ساعة',
    };
    tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([]),
      walletTopup: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn((args: any) => Promise.resolve(row({ ...args.data }))),
        findUnique: jest.fn().mockResolvedValue(row()),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
      upload: { count: jest.fn().mockResolvedValue(1) },
      currency: { findUnique: jest.fn().mockResolvedValue({ decimals: 2 }) },
      systemSetting: { upsert: jest.fn().mockResolvedValue({}) },
      notification: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) },
    };
    prisma = {
      systemSetting: {
        findUnique: jest.fn(({ where }: any) => Promise.resolve(where.key in settings ? { value: settings[where.key] } : null)),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue({ phoneVerifiedAt: new Date(), phone: '+22220000000', country: null }),
        findUnique: jest.fn().mockResolvedValue({ fullName: 'Aicha', phone: '+22220000000' }),
      },
      marketCountry: { findMany: jest.fn().mockResolvedValue([{ code: 'MR', currency: 'MRU', currencies: [] }]) },
      currency: {
        findFirst: jest.fn().mockResolvedValue({ decimals: 2 }),
        findMany: jest.fn().mockResolvedValue([{ code: 'MRU', decimals: 2 }]),
      },
      walletTopup: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue({ ...row(), proofs: [] }),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({ ...row(), user: {}, reviewedBy: null, walletTransaction: null, proofs: [] }),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      wallet: { upsert: jest.fn().mockResolvedValue({}) },
      upload: { findFirst: jest.fn().mockResolvedValue({ mime: 'image/png', data: PNG }) },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    wallet = {
      lockWallet: jest.fn().mockResolvedValue({ id: 'w1' }),
      credit: jest.fn().mockResolvedValue({ balanceAfter: D(500), transactionId: 'wt1' }),
    };
    reference = { topup: jest.fn().mockResolvedValue('TP-20261218-01000000') };
    uploads = { saveTopupProof: jest.fn((_id: string, _f: unknown, _u: string, guard: any) => guard(tx).then(() => ({ proofId: 'p1' }))) };
    staff = { notify: jest.fn().mockResolvedValue(null), resolve: jest.fn().mockResolvedValue(undefined) };
    service = new WalletTopupService(prisma, audit, wallet, reference, uploads, staff);
  });

  describe('settings', () => {
    it('reads the defaults until the owner saves some', async () => {
      await expect(service.settings()).resolves.toMatchObject({ enabled: true, maxOpenPerUser: 3, expireHours: 48 });
    });

    it('saves valid limits with an audit row', async () => {
      prisma.currency.findMany.mockResolvedValue([{ code: 'MRU' }]);
      const next = await service.updateSettings({ enabled: false, min: { MRU: '200' }, max: { MRU: '9000' }, maxOpenPerUser: 2, expireHours: 24 }, 'owner');
      expect(next).toEqual({ enabled: false, min: { MRU: '200' }, max: { MRU: '9000' }, maxOpenPerUser: 2, expireHours: 24 });
      expect(tx.systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: TOPUP_SETTINGS_KEY } }));
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'wallet.topup.settings', actorId: 'owner' }));
    });

    it.each([
      [{ min: { MRU: 'abc' }, max: { MRU: '9000' } }, 'must be a positive number'],
      [{ min: { MRU: '100' }, max: {} }, 'Set both'],
      [{ min: { MRU: '100' }, max: { MRU: '50' } }, 'at least its minimum'],
      [{ min: { ZZZ: '1' }, max: { ZZZ: '2' } }, 'Unknown currency'],
    ])('refuses broken limits %#', async (limits, message) => {
      prisma.currency.findMany.mockResolvedValue([{ code: 'MRU' }]);
      await expect(service.updateSettings({ enabled: true, maxOpenPerUser: 3, expireHours: 48, ...limits } as never, 'owner'))
        .rejects.toMatchObject({ response: { error: 'TOPUP_SETTINGS_INVALID', message: expect.stringContaining(message) } });
    });
  });

  describe('options', () => {
    it('gives the currencies with limits and only the accounts of the customer country', async () => {
      const o: any = await service.options('u1');
      expect(o).toMatchObject({ enabled: true, region: 'MR', note: 'نؤكد خلال ساعة', maxOpenPerUser: 3, openCount: 0, expireHours: 48 });
      expect(o.currencies).toEqual([{ code: 'MRU', decimals: 2, min: '100', max: '50000' }]);
      expect(o.accounts.map((a: { id: string }) => a.id)).toEqual(['acc-mr']);
    });

    it('says only that it is off when the owner switched it off', async () => {
      settings[TOPUP_SETTINGS_KEY] = { enabled: false };
      await expect(service.options('u1')).resolves.toEqual({ enabled: false });
    });
  });

  describe('create', () => {
    const dto = { currency: 'MRU', amount: '500', accountKey: 'acc-mr' };

    it('creates the request with a snapshot of the account, under the per-customer lock', async () => {
      const t = await service.create('u1', dto);
      expect(t).toMatchObject({ number: 'TP-20261218-01000000', status: 'AWAITING_TRANSFER', amount: '500', account: { method: 'Bankily', number: '20000000', name: 'Shop' } });
      expect(tx.$executeRaw).toHaveBeenCalled();
      expect(tx.walletTopup.create.mock.calls[0][0].data).toMatchObject({ accountKey: 'acc-mr', accountMethod: 'Bankily', accountNumber: '20000000', userId: 'u1' });
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'wallet.topup.create' }));
      expect(t.expiresAt).toEqual(new Date(t.createdAt.getTime() + 48 * 3_600_000));
    });

    it('refuses when switched off, unverified, out of market, out of range, unknown account or over the cap', async () => {
      settings[TOPUP_SETTINGS_KEY] = { enabled: false };
      await expect(service.create('u1', dto)).rejects.toMatchObject({ response: { error: 'TOPUP_DISABLED' } });
      delete settings[TOPUP_SETTINGS_KEY];

      prisma.user.findFirst.mockResolvedValueOnce({ phoneVerifiedAt: null, phone: '+22220000000', country: null });
      await expect(service.create('u1', dto)).rejects.toMatchObject({ response: { error: 'PHONE_NOT_VERIFIED' } });
      prisma.user.findFirst.mockResolvedValueOnce(null);
      await expect(service.create('u1', dto)).rejects.toMatchObject({ response: { error: 'ACCOUNT_NOT_FOUND' } });

      await expect(service.create('u1', { ...dto, currency: 'USD' })).rejects.toMatchObject({ response: { error: 'CURRENCY_NOT_OFFERED' } });
      prisma.currency.findFirst.mockResolvedValueOnce(null);
      await expect(service.create('u1', dto)).rejects.toMatchObject({ response: { error: 'CURRENCY_NOT_OFFERED' } });
      await expect(service.create('u1', { ...dto, amount: '10' })).rejects.toMatchObject({ response: { error: 'TOPUP_AMOUNT_OUT_OF_RANGE', min: '100' } });
      await expect(service.create('u1', { ...dto, accountKey: 'acc-ml' })).rejects.toMatchObject({ response: { error: 'TOPUP_ACCOUNT_UNAVAILABLE' } });

      tx.walletTopup.count.mockResolvedValueOnce(3);
      await expect(service.create('u1', dto)).rejects.toMatchObject({ status: 409, response: { error: 'TOPUP_LIMIT_REACHED', max: 3 } });
      expect(tx.walletTopup.create).not.toHaveBeenCalled();
    });
  });

  describe('attachProof', () => {
    it('saves the receipt while awaiting the transfer, counting under the row lock', async () => {
      await expect(service.attachProof('u1', 't1', { buffer: PNG, size: PNG.length })).resolves.toEqual({ proofId: 'p1' });
      expect(tx.$queryRaw).toHaveBeenCalled();
      expect(tx.upload.count).toHaveBeenCalledWith({ where: { walletTopupId: 't1', kind: 'topup_proof' } });
    });

    it('refuses the eleventh receipt, a closed request and someone else\'s', async () => {
      tx.upload.count.mockResolvedValueOnce(10);
      await expect(service.attachProof('u1', 't1', undefined)).rejects.toMatchObject({ response: { error: 'PROOF_LIMIT_REACHED' } });
      tx.walletTopup.findUnique.mockResolvedValueOnce(row({ status: 'APPROVED' }));
      await expect(service.attachProof('u1', 't1', undefined)).rejects.toMatchObject({ response: { error: 'TOPUP_INVALID_STATUS' } });
      await expect(service.attachProof('u2', 't1', undefined)).rejects.toMatchObject({ status: 404 });
      tx.walletTopup.findUnique.mockResolvedValueOnce(null);
      await expect(service.attachProof('u1', 't1', undefined)).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('submit', () => {
    it('moves to review once and raises one staff notice with a link', async () => {
      await service.submit('u1', 't1', { payerPhone: '22000000', reference: ' TX1 ' });
      expect(tx.walletTopup.updateMany).toHaveBeenCalledWith({
        where: { id: 't1', status: 'AWAITING_TRANSFER' },
        data: expect.objectContaining({ status: 'UNDER_REVIEW', payerPhone: '22000000', reference: 'TX1', submittedAt: expect.any(Date) }),
      });
      expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({
        type: 'wallet.topup.submitted', dedupeKey: submittedKey('t1'), link: '/wallet-topups/t1', priority: 'HIGH',
      }));
    });

    it('lets the customer correct the number while under review, without a second notice', async () => {
      tx.walletTopup.findUnique.mockResolvedValueOnce(row({ status: 'UNDER_REVIEW' }));
      await service.submit('u1', 't1', { payerPhone: '22000001' });
      expect(tx.walletTopup.updateMany.mock.calls[0][0].data.submittedAt).toBeUndefined();
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'wallet.topup.submit_update' }));
      expect(staff.notify).not.toHaveBeenCalled();
    });

    it('needs a receipt, an open request, and a status nobody changed meanwhile', async () => {
      tx.upload.count.mockResolvedValueOnce(0);
      await expect(service.submit('u1', 't1', { payerPhone: '22000000' })).rejects.toMatchObject({ response: { error: 'PROOF_REQUIRED' } });
      tx.walletTopup.findUnique.mockResolvedValueOnce(row({ status: 'REJECTED' }));
      await expect(service.submit('u1', 't1', { payerPhone: '22000000' })).rejects.toMatchObject({ response: { error: 'TOPUP_INVALID_STATUS' } });
      tx.walletTopup.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.submit('u1', 't1', { payerPhone: '22000000' })).rejects.toMatchObject({ response: { error: 'TOPUP_INVALID_STATUS' } });
    });
  });

  describe('cancel', () => {
    it('cancels only while awaiting the transfer', async () => {
      await service.cancel('u1', 't1');
      expect(tx.walletTopup.updateMany).toHaveBeenCalledWith({ where: { id: 't1', status: 'AWAITING_TRANSFER' }, data: expect.objectContaining({ status: 'CANCELLED' }) });
      tx.walletTopup.findUnique.mockResolvedValueOnce(row({ status: 'UNDER_REVIEW' }));
      await expect(service.cancel('u1', 't1')).rejects.toMatchObject({ response: { error: 'TOPUP_INVALID_STATUS' } });
      tx.walletTopup.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.cancel('u1', 't1')).rejects.toMatchObject({ response: { error: 'TOPUP_INVALID_STATUS' } });
    });
  });

  describe('customer reads', () => {
    it('lists only the caller\'s requests, newest first, without staff fields', async () => {
      prisma.walletTopup.findMany.mockResolvedValue([{ ...row({ status: 'APPROVED', reviewNote: 'internal', reviewedById: 'owner' }), proofs: [{ id: 'p1', createdAt: new Date() }] }]);
      prisma.walletTopup.count.mockResolvedValue(1);
      const res = await service.listMine('u1', { page: 2, limit: 5 });
      expect(prisma.walletTopup.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u1' }, skip: 5, take: 5, orderBy: { createdAt: 'desc' } }));
      expect(res).toMatchObject({ total: 1, page: 2, limit: 5 });
      expect(res.data[0]).toMatchObject({ proofCount: 1, expiresAt: null });
      expect(JSON.stringify(res.data[0])).not.toContain('internal');
      expect(res.data[0]).not.toHaveProperty('reviewedById');
    });

    it('answers 404 for someone else\'s request', async () => {
      prisma.walletTopup.findFirst.mockResolvedValueOnce(null);
      await expect(service.forCustomer('t1', 'u2')).rejects.toMatchObject({ status: 404 });
      expect(prisma.walletTopup.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 't1', userId: 'u2' } }));
    });
  });

  describe('staff', () => {
    it('lists with filters and counts per status, the review queue oldest first', async () => {
      prisma.walletTopup.findMany.mockResolvedValue([{ ...row(), user: { id: 'u1' }, _count: { proofs: 2 } }]);
      prisma.walletTopup.count.mockResolvedValue(1);
      prisma.walletTopup.groupBy.mockResolvedValue([{ status: 'UNDER_REVIEW', _count: { _all: 4 } }]);
      const res = await service.list({ status: 'UNDER_REVIEW', search: '+222 2000' });
      expect(res.counts).toEqual({ UNDER_REVIEW: 4 });
      expect(res.data[0]).toMatchObject({ amount: '500', proofCount: 2, user: { id: 'u1' } });
      const args = prisma.walletTopup.findMany.mock.calls[0][0];
      expect(args.orderBy).toEqual({ createdAt: 'asc' });
      expect(JSON.stringify(args.where.OR)).toContain('2222000');
    });

    it('shows every receipt of a request and the ledger line it made', async () => {
      prisma.walletTopup.findUnique.mockResolvedValue({
        ...row({ status: 'APPROVED', creditedAmount: D(450) }), user: { id: 'u1' }, reviewedBy: { id: 'o' },
        walletTransaction: { id: 'wt1', amount: D(450), balanceAfter: D(450), createdAt: new Date() },
        proofs: [{ id: 'p2' }, { id: 'p1' }],
      });
      prisma.walletTopup.count.mockResolvedValue(2);
      const d = await service.detail('t1');
      expect(d).toMatchObject({ creditedAmount: '450', walletTransaction: { amount: '450' }, approvedBefore: 2 });
      expect(d.proofs.map((p: { id: string }) => p.id)).toEqual(['p2', 'p1']);
      prisma.walletTopup.findUnique.mockResolvedValue(null);
      await expect(service.detail('t1')).rejects.toMatchObject({ status: 404 });
    });

    it('serves a receipt only from its own request', async () => {
      await expect(service.proof('t1', 'p1')).resolves.toMatchObject({ mime: 'image/png' });
      expect(prisma.upload.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'p1', walletTopupId: 't1', kind: 'topup_proof' } }));
      prisma.upload.findFirst.mockResolvedValueOnce(null);
      await expect(service.proof('t2', 'p1')).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('approve', () => {
    beforeEach(() => {
      tx.walletTopup.findUnique.mockResolvedValue(row({ status: 'UNDER_REVIEW' }));
      prisma.walletTopup.findUnique.mockImplementation((args: any) =>
        Promise.resolve(args.include ? { ...row({ status: 'APPROVED' }), user: {}, reviewedBy: null, walletTransaction: null, proofs: [] } : { userId: 'u1', currency: 'MRU' }));
    });

    it('locks the wallet before the request, credits through the ledger and stores the transaction', async () => {
      await service.approve('owner', 't1', {});
      expect(prisma.wallet.upsert).toHaveBeenCalled();
      expect(wallet.lockWallet).toHaveBeenCalledWith('u1', 'MRU', tx);
      expect(wallet.lockWallet.mock.invocationCallOrder[0]).toBeLessThan(tx.$queryRaw.mock.invocationCallOrder[0]);
      expect(wallet.credit).toHaveBeenCalledWith(expect.objectContaining({
        userId: 'u1', currency: 'MRU', type: 'TOPUP', referenceType: 'wallet_topup', referenceId: 't1', description: 'Top-up TP-20261218-01000000', createdById: 'owner',
      }), tx);
      expect(wallet.credit.mock.calls[0][0].amount.toString()).toBe('500');
      expect(tx.walletTopup.updateMany).toHaveBeenCalledWith({
        where: { id: 't1', status: 'UNDER_REVIEW', walletTransactionId: null },
        data: expect.objectContaining({ status: 'APPROVED', walletTransactionId: 'wt1', reviewedById: 'owner' }),
      });
      expect(tx.notification.create.mock.calls[0][0].data.bodyAr).toContain('500 MRU');
      expect(staff.resolve).toHaveBeenCalledWith(submittedKey('t1'));
    });

    it('answers 409 TOPUP_ALREADY_REVIEWED and credits nothing when it is not under review', async () => {
      tx.walletTopup.findUnique.mockResolvedValue(row({ status: 'APPROVED' }));
      await expect(service.approve('owner', 't1', {})).rejects.toMatchObject({ status: 409, response: { error: 'TOPUP_ALREADY_REVIEWED' } });
      expect(wallet.credit).not.toHaveBeenCalled();
    });

    it('rolls back when the conditional update finds the request changed', async () => {
      tx.walletTopup.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.approve('owner', 't1', {})).rejects.toMatchObject({ response: { error: 'TOPUP_ALREADY_REVIEWED' } });
    });

    it('a different amount needs a note, must be positive and stay under the maximum', async () => {
      await expect(service.approve('owner', 't1', { amount: '450' })).rejects.toMatchObject({ response: { error: 'TOPUP_NOTE_REQUIRED' } });
      await expect(service.approve('owner', 't1', { amount: '0', note: 'x' })).rejects.toMatchObject({ response: { error: 'TOPUP_AMOUNT_INVALID' } });
      await expect(service.approve('owner', 't1', { amount: '450.123', note: 'x' })).rejects.toMatchObject({ response: { error: 'TOPUP_AMOUNT_INVALID' } });
      await expect(service.approve('owner', 't1', { amount: '60000', note: 'x' }, { aboveRequest: true })).rejects.toMatchObject({ response: { error: 'TOPUP_AMOUNT_OUT_OF_RANGE' } });
      expect(wallet.credit).not.toHaveBeenCalled();
      await service.approve('owner', 't1', { amount: '450', note: 'وصل 450' });
      expect(wallet.credit.mock.calls[0][0].amount.toString()).toBe('450');
      expect(tx.walletTopup.updateMany.mock.calls[0][0].data).toMatchObject({ reviewNote: 'وصل 450' });
      // the same amount as requested needs no note
      await service.approve('owner', 't1', { amount: '500.00' });
    });

    it('a staff member cannot approve their own top-up (403 TOPUP_SELF_REVIEW)', async () => {
      await expect(service.approve('u1', 't1', {})).rejects.toMatchObject({ status: 403, response: { error: 'TOPUP_SELF_REVIEW' } });
      expect(wallet.credit).not.toHaveBeenCalled();
      expect(tx.walletTopup.updateMany).not.toHaveBeenCalled();
    });

    it('more than requested needs wallet.adjust on top of the approval permission', async () => {
      await expect(service.approve('owner', 't1', { amount: '600', note: 'وصل 600' })).rejects.toMatchObject({
        status: 403, response: { error: 'TOPUP_AMOUNT_ABOVE_REQUEST' },
      });
      await expect(service.approve('owner', 't1', { amount: '600', note: 'وصل 600' }, { aboveRequest: false })).rejects.toMatchObject({
        response: { error: 'TOPUP_AMOUNT_ABOVE_REQUEST' },
      });
      expect(wallet.credit).not.toHaveBeenCalled();
      // مع wallet.adjust: مسموح، ويبقى تحت الحد الأعلى ويحتاج ملاحظة
      await expect(service.approve('owner', 't1', { amount: '600' }, { aboveRequest: true })).rejects.toMatchObject({ response: { error: 'TOPUP_NOTE_REQUIRED' } });
      await expect(service.approve('owner', 't1', { amount: '60000', note: 'x' }, { aboveRequest: true })).rejects.toMatchObject({ response: { error: 'TOPUP_AMOUNT_OUT_OF_RANGE' } });
      await service.approve('owner', 't1', { amount: '600', note: 'وصل 600' }, { aboveRequest: true });
      expect(wallet.credit.mock.calls[0][0].amount.toString()).toBe('600');
    });

    it('404 for a request that does not exist', async () => {
      prisma.walletTopup.findUnique.mockReset().mockResolvedValue(null);
      await expect(service.approve('owner', 'nope', {})).rejects.toMatchObject({ status: 404 });
    });

    it('keeps going when another approval created the wallet at the same moment', async () => {
      prisma.wallet.upsert.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }));
      await service.approve('owner', 't1', {});
      expect(wallet.credit).toHaveBeenCalled();
      prisma.wallet.upsert.mockRejectedValueOnce(new Error('db down'));
      await expect(service.approve('owner', 't1', {})).rejects.toThrow('db down');
    });
  });

  describe('reject', () => {
    it('rejects with the reason, tells the customer, never credits', async () => {
      tx.walletTopup.findUnique.mockResolvedValue(row({ status: 'UNDER_REVIEW' }));
      await service.reject('owner', 't1', 'لم يصل المبلغ');
      expect(tx.walletTopup.updateMany).toHaveBeenCalledWith({
        where: { id: 't1', status: 'UNDER_REVIEW' },
        data: expect.objectContaining({ status: 'REJECTED', rejectReason: 'لم يصل المبلغ' }),
      });
      expect(wallet.credit).not.toHaveBeenCalled();
      expect(tx.notification.create.mock.calls[0][0].data.bodyAr).toContain('لم يصل المبلغ');
      expect(staff.resolve).toHaveBeenCalledWith(submittedKey('t1'));
    });

    it('a staff member cannot reject their own top-up (403 TOPUP_SELF_REVIEW)', async () => {
      tx.walletTopup.findUnique.mockResolvedValue(row({ status: 'UNDER_REVIEW' }));
      await expect(service.reject('u1', 't1', 'لم يصل')).rejects.toMatchObject({ status: 403, response: { error: 'TOPUP_SELF_REVIEW' } });
      expect(tx.walletTopup.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a reviewed, cancelled or changed request', async () => {
      tx.walletTopup.findUnique.mockResolvedValueOnce(row({ status: 'APPROVED' }));
      await expect(service.reject('owner', 't1', 'x')).rejects.toMatchObject({ response: { error: 'TOPUP_ALREADY_REVIEWED' } });
      tx.walletTopup.findUnique.mockResolvedValueOnce(row({ status: 'CANCELLED' }));
      await expect(service.reject('owner', 't1', 'x')).rejects.toMatchObject({ response: { error: 'TOPUP_INVALID_STATUS' } });
      tx.walletTopup.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.reject('owner', 't1', 'x')).rejects.toMatchObject({ response: { error: 'TOPUP_ALREADY_REVIEWED' } });
    });
  });

  describe('expireStale', () => {
    it('expires only requests without a receipt that are still awaiting the transfer', async () => {
      const now = new Date('2026-12-20T12:00:00Z');
      prisma.walletTopup.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]);
      tx.walletTopup.findUnique
        .mockResolvedValueOnce(row({ id: 'a' }))
        .mockResolvedValueOnce(row({ id: 'b', status: 'UNDER_REVIEW' }))
        .mockResolvedValueOnce(row({ id: 'c' }))
        .mockRejectedValueOnce(new Error('lock timeout'));
      tx.upload.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
      await expect(service.expireStale(now)).resolves.toBe(1);
      const where = prisma.walletTopup.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ status: 'AWAITING_TRANSFER', proofs: { none: {} } });
      expect(where.createdAt.lte).toEqual(new Date(now.getTime() - 48 * 3_600_000));
      expect(tx.walletTopup.update).toHaveBeenCalledTimes(1);
      expect(tx.walletTopup.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: { status: 'EXPIRED', closedAt: now } });
    });
  });
});
