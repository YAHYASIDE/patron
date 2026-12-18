import { randomUUID } from 'crypto';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { AuditService } from '../../src/common/audit/audit.service';
import { ReferenceService } from '../../src/common/reference/reference.service';
import { StaffNotificationsService } from '../../src/modules/staff-notifications/staff-notifications.service';
import { UploadsService, MAX_PROOFS_PER_PAYMENT } from '../../src/modules/uploads/uploads.service';
import { WalletService } from '../../src/modules/wallet/wallet.service';
import { WalletTopupService } from '../../src/modules/wallet/topup/wallet-topup.service';
import { MANUAL_ACCOUNTS_KEY } from '../../src/modules/payments/gateways/manual.gateway';

/**
 * شحن المحفظة على Postgres حقيقي: قفل الصف والتحديث المشروط والفهرس الفريد على walletTransactionId
 * هي ما يمنع إضافة المبلغ مرتين. لا مال حقيقي هنا: حسابات وأرقام مصنوعة للاختبار.
 */
describe('wallet top-ups (integration)', () => {
  let prisma: PrismaService;
  let wallet: WalletService;
  let topups: WalletTopupService;
  let customerId: string;
  let ownerId: string;

  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const file = () => ({ buffer: PNG, size: PNG.length });

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const audit = new AuditService(prisma);
    wallet = new WalletService(prisma);
    topups = new WalletTopupService(prisma, audit, wallet, new ReferenceService(prisma), new UploadsService(prisma), new StaffNotificationsService(prisma));
  });

  afterAll(async () => {
    // لا يبقى بعد هذا الملف سوق مفعّل ولا حسابات تحويل: اختبارات e2e تعمل بعد الدمج على القاعدة نفسها
    const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    await prisma.currency.create({ data: { code: 'MRU', nameAr: 'أوقية', nameEn: 'Ouguiya', symbol: 'MRU', decimals: 2 } });
    await prisma.marketCountry.create({ data: { code: 'MR', nameAr: 'موريتانيا', nameFr: 'Mauritanie', nameEn: 'Mauritania', currency: 'MRU', dialCode: '222', enabled: true } });
    customerId = (await prisma.user.create({ data: { phone: `+2222${Math.floor(1e6 + Math.random() * 9e6)}`, fullName: 'Test Customer', phoneVerifiedAt: new Date() } })).id;
    ownerId = (await prisma.user.create({ data: { email: `owner-${randomUUID()}@test.local`, fullName: 'Test Owner' } })).id;
    await prisma.systemSetting.create({
      data: {
        key: MANUAL_ACCOUNTS_KEY,
        value: [
          { id: 'acc-mr', method: 'Bankily', accountNumber: '20000000', accountName: 'Shop', kind: 'mobile', enabled: true, countries: ['MR'] },
          { id: 'acc-off', method: 'Masrvi', accountNumber: '20000001', kind: 'mobile', enabled: false, countries: ['MR'] },
          { id: 'acc-ml', method: 'Orange Money', accountNumber: '70000000', kind: 'mobile', enabled: true, countries: ['ML'] },
        ],
      },
    });
  });

  /** طلب أُرفق إيصاله وأُرسل للمراجعة. */
  async function underReview(amount = '500') {
    const t = await topups.create(customerId, { currency: 'MRU', amount, accountKey: 'acc-mr' });
    await topups.attachProof(customerId, t.id, file());
    return topups.submit(customerId, t.id, { payerPhone: '22000000' });
  }

  const balance = async () =>
    (await prisma.wallet.findUnique({ where: { userId_currencyCode: { userId: customerId, currencyCode: 'MRU' } } }))?.balance.toString() ?? '0';

  it('runs the whole journey: request, receipt, submit, approve → the balance grows once', async () => {
    const t = await topups.create(customerId, { currency: 'MRU', amount: '500', accountKey: 'acc-mr' });
    expect(t).toMatchObject({ status: 'AWAITING_TRANSFER', amount: '500', currency: 'MRU', account: { method: 'Bankily', number: '20000000' } });
    expect(t.number).toMatch(/^TP-\d{8}-\d{8}$/);

    // بلا إيصال لا يُرسل
    await expect(topups.submit(customerId, t.id, { payerPhone: '22000000' })).rejects.toMatchObject({ response: { error: 'PROOF_REQUIRED' } });
    await topups.attachProof(customerId, t.id, file());
    const sent = await topups.submit(customerId, t.id, { payerPhone: '22000000', reference: 'TX-1' });
    expect(sent.status).toBe('UNDER_REVIEW');
    expect(await prisma.staffNotification.count({ where: { dedupeKey: `wallet.topup.submitted:${t.id}`, resolvedAt: null } })).toBe(1);

    const done = await topups.approve(ownerId, t.id, {});
    expect(done).toMatchObject({ status: 'APPROVED', creditedAmount: '500' });
    expect(await balance()).toBe('500');
    const txn = await prisma.walletTransaction.findFirstOrThrow({ where: { referenceType: 'wallet_topup', referenceId: t.id } });
    expect(txn).toMatchObject({ type: 'TOPUP', description: `Top-up ${t.number}`, createdById: ownerId });
    expect((await prisma.walletTopup.findUniqueOrThrow({ where: { id: t.id } })).walletTransactionId).toBe(txn.id);
    expect(await wallet.findDriftFull()).toEqual([]);

    // الموافقة الثانية: 409 ولا حركة جديدة
    await expect(topups.approve(ownerId, t.id, {})).rejects.toMatchObject({ status: 409, response: { error: 'TOPUP_ALREADY_REVIEWED' } });
    expect(await prisma.walletTransaction.count({ where: { referenceId: t.id } })).toBe(1);

    // الإشعار عند المالك أُغلق، والزبون عرف بالمبلغ
    expect(await prisma.staffNotification.count({ where: { dedupeKey: `wallet.topup.submitted:${t.id}`, resolvedAt: null } })).toBe(0);
    const note = await prisma.notification.findFirstOrThrow({ where: { userId: customerId } });
    expect(note.bodyAr).toContain('500');
    expect(await prisma.auditLog.count({ where: { entityId: t.id, action: 'wallet.topup.approve' } })).toBe(1);
  });

  it('five staff approving at once credit exactly once', async () => {
    const t = await underReview('750');
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => topups.approve(ownerId, t.id, {})));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason.response.error).toBe('TOPUP_ALREADY_REVIEWED');
    expect(await prisma.walletTransaction.count({ where: { referenceType: 'wallet_topup', referenceId: t.id } })).toBe(1);
    expect(await balance()).toBe('750');
    expect(await prisma.auditLog.count({ where: { entityId: t.id, action: 'wallet.topup.approve' } })).toBe(1);
  });

  it('approve and reject racing: exactly one lands, and a rejection never credits', async () => {
    const t = await underReview();
    const results = await Promise.allSettled([topups.approve(ownerId, t.id, {}), topups.reject(ownerId, t.id, 'لم يصل المبلغ')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const row = await prisma.walletTopup.findUniqueOrThrow({ where: { id: t.id } });
    const credits = await prisma.walletTransaction.count({ where: { referenceId: t.id } });
    if (row.status === 'APPROVED') expect(credits).toBe(1);
    else {
      expect(row.status).toBe('REJECTED');
      expect(credits).toBe(0);
      expect(await balance()).toBe('0');
    }
  });

  it('staff may credit a different amount only with a note, and never above the maximum', async () => {
    const t = await underReview('500');
    await expect(topups.approve(ownerId, t.id, { amount: '450' })).rejects.toMatchObject({ response: { error: 'TOPUP_NOTE_REQUIRED' } });
    // أكثر من المطلوب بلا wallet.adjust: مرفوض، ومعها يبقى تحت الحد الأعلى
    await expect(topups.approve(ownerId, t.id, { amount: '600', note: 'x' })).rejects.toMatchObject({ status: 403, response: { error: 'TOPUP_AMOUNT_ABOVE_REQUEST' } });
    await expect(topups.approve(ownerId, t.id, { amount: '50001', note: 'x' }, { aboveRequest: true })).rejects.toMatchObject({ response: { error: 'TOPUP_AMOUNT_OUT_OF_RANGE' } });
    // صاحب الطلب لا يراجعه ولو كان موظفًا
    await expect(topups.approve(customerId, t.id, {})).rejects.toMatchObject({ status: 403, response: { error: 'TOPUP_SELF_REVIEW' } });
    await expect(topups.reject(customerId, t.id, 'لم يصل')).rejects.toMatchObject({ status: 403, response: { error: 'TOPUP_SELF_REVIEW' } });
    expect(await balance()).toBe('0');
    const done = await topups.approve(ownerId, t.id, { amount: '450', note: 'وصل 450 فقط' });
    expect(done).toMatchObject({ status: 'APPROVED', amount: '500', creditedAmount: '450', reviewNote: 'وصل 450 فقط' });
    expect(await balance()).toBe('450');
  });

  it('keeps every receipt and refuses the eleventh, even when uploads race', async () => {
    const t = await topups.create(customerId, { currency: 'MRU', amount: '200', accountKey: 'acc-mr' });
    for (let i = 0; i < MAX_PROOFS_PER_PAYMENT - 2; i++) await topups.attachProof(customerId, t.id, file());
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => topups.attachProof(customerId, t.id, file())));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    for (const r of results) if (r.status === 'rejected') expect(r.reason.response.error).toBe('PROOF_LIMIT_REACHED');
    expect(await prisma.upload.count({ where: { walletTopupId: t.id, kind: 'topup_proof' } })).toBe(MAX_PROOFS_PER_PAYMENT);
    // الموظف يرى كل الإيصالات، الأحدث أولًا
    const detail = await topups.detail(t.id);
    expect(detail.proofs).toHaveLength(MAX_PROOFS_PER_PAYMENT);
    const times = detail.proofs.map((p) => new Date(p.createdAt).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it('a receipt image is served only for the top-up it belongs to', async () => {
    const a = await topups.create(customerId, { currency: 'MRU', amount: '200', accountKey: 'acc-mr' });
    const b = await topups.create(customerId, { currency: 'MRU', amount: '300', accountKey: 'acc-mr' });
    const { proofId } = await topups.attachProof(customerId, a.id, file());
    expect((await topups.proof(a.id, proofId)).mime).toBe('image/png');
    await expect(topups.proof(b.id, proofId)).rejects.toMatchObject({ status: 404 });
  });

  it('caps open requests per customer, even when they race', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => topups.create(customerId, { currency: 'MRU', amount: '100', accountKey: 'acc-mr' })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    for (const r of results) if (r.status === 'rejected') expect(r.reason.response.error).toBe('TOPUP_LIMIT_REACHED');
    expect(await prisma.walletTopup.count({ where: { userId: customerId } })).toBe(3);
  });

  it('refuses a switched-off account, another country account, a currency outside the market and an unverified phone', async () => {
    await expect(topups.create(customerId, { currency: 'MRU', amount: '200', accountKey: 'acc-off' })).rejects.toMatchObject({ response: { error: 'TOPUP_ACCOUNT_UNAVAILABLE' } });
    await expect(topups.create(customerId, { currency: 'MRU', amount: '200', accountKey: 'acc-ml' })).rejects.toMatchObject({ response: { error: 'TOPUP_ACCOUNT_UNAVAILABLE' } });
    await expect(topups.create(customerId, { currency: 'USD', amount: '20', accountKey: 'acc-mr' })).rejects.toMatchObject({ response: { error: 'CURRENCY_NOT_OFFERED' } });
    await expect(topups.create(customerId, { currency: 'MRU', amount: '50', accountKey: 'acc-mr' })).rejects.toMatchObject({ response: { error: 'TOPUP_AMOUNT_OUT_OF_RANGE' } });
    await prisma.user.update({ where: { id: customerId }, data: { phoneVerifiedAt: null } });
    await expect(topups.create(customerId, { currency: 'MRU', amount: '200', accountKey: 'acc-mr' })).rejects.toMatchObject({ response: { error: 'PHONE_NOT_VERIFIED' } });
  });

  it('a customer sees only their own top-ups', async () => {
    const t = await topups.create(customerId, { currency: 'MRU', amount: '200', accountKey: 'acc-mr' });
    const other = (await prisma.user.create({ data: { phone: '+22249999999', fullName: 'Other', phoneVerifiedAt: new Date() } })).id;
    await expect(topups.forCustomer(t.id, other)).rejects.toMatchObject({ status: 404 });
    await expect(topups.attachProof(other, t.id, file())).rejects.toMatchObject({ status: 404 });
    await expect(topups.cancel(other, t.id)).rejects.toMatchObject({ status: 404 });
    expect((await topups.listMine(other, {})).data).toEqual([]);
    expect((await topups.listMine(customerId, {})).data.map((x) => x.id)).toEqual([t.id]);
  });

  it('cancels only while awaiting the transfer', async () => {
    const t = await underReview();
    await expect(topups.cancel(customerId, t.id)).rejects.toMatchObject({ response: { error: 'TOPUP_INVALID_STATUS' } });
    const u = await topups.create(customerId, { currency: 'MRU', amount: '200', accountKey: 'acc-mr' });
    expect((await topups.cancel(customerId, u.id)).status).toBe('CANCELLED');
  });

  it('expires stale requests awaiting a transfer, but never one under review or with a receipt', async () => {
    const stale = await topups.create(customerId, { currency: 'MRU', amount: '200', accountKey: 'acc-mr' });
    const withReceipt = await topups.create(customerId, { currency: 'MRU', amount: '200', accountKey: 'acc-mr' });
    await topups.attachProof(customerId, withReceipt.id, file());
    const reviewing = await underReview();
    const old = new Date(Date.now() - 49 * 3_600_000);
    await prisma.walletTopup.updateMany({ where: { userId: customerId }, data: { createdAt: old } });

    expect(await topups.expireStale()).toBe(1);
    const status = async (id: string) => (await prisma.walletTopup.findUniqueOrThrow({ where: { id } })).status;
    expect(await status(stale.id)).toBe('EXPIRED');
    expect(await status(withReceipt.id)).toBe('AWAITING_TRANSFER');
    expect(await status(reviewing.id)).toBe('UNDER_REVIEW');
    // ثانية: لا شيء
    expect(await topups.expireStale()).toBe(0);
  });
});
