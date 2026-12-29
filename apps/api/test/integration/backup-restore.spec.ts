import { PrismaService } from '../../src/common/prisma/prisma.service';
import { BackupService, BackupFile } from '../../src/modules/admin-tools/backup.service';
import { WalletService } from '../../src/modules/wallet/wallet.service';
import { randomBytes, randomUUID } from 'crypto';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { buffer } from 'stream/consumers';
import { BackupRunsService } from '../../src/modules/admin-tools/backup-runs.service';
import { readBackupFile } from '../../src/modules/admin-tools/backup-crypto';
import { StaffNotificationsService } from '../../src/modules/staff-notifications/staff-notifications.service';
import { AuditService } from '../../src/common/audit/audit.service';

/**
 * The backup is only worth something if the shop comes back from it. This
 * builds a small shop (a customer with a wallet history, an order paid and
 * partly refunded, a delivered code and unsold stock), downloads the backup as
 * the owner would, wipes the database, restores into it and checks that every
 * amount, row count and code comes back — and that no secret travelled.
 */
describe('Backup and restore', () => {
  let prisma: PrismaService;
  let backups: BackupService;
  let wallet: WalletService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    backups = new BackupService(prisma);
    wallet = new WalletService(prisma);
  });

  afterAll(() => prisma.$disconnect());

  async function buildShop() {
    for (const c of [
      { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true },
      { code: 'MRU', nameAr: 'أوقية', nameEn: 'Ouguiya', symbol: 'MRU', decimals: 0 },
    ]) await prisma.currency.upsert({ where: { code: c.code }, update: {}, create: c });
    const rate = await prisma.fxRate.create({ data: { baseCurrency: 'USD', quoteCurrency: 'MRU', rate: 39.8, source: 'MANUAL' } });
    const role = await prisma.role.create({ data: { name: 'customer', isSystem: true } });
    const ordersRead = await prisma.permission.create({ data: { key: 'orders.read', module: 'orders' } });
    await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: ordersRead.id } });
    const owner = await prisma.user.create({
      data: { email: 'owner@shop.test', fullName: 'Owner', passwordHash: '$argon2id$secret-hash', twoFaSecretEnc: 'enc-2fa' },
    });
    const customer = await prisma.user.create({
      data: { phone: '+22240000001', fullName: 'Aicha', phoneVerifiedAt: new Date(), country: 'MR', roles: { create: { roleId: role.id } } },
    });
    await prisma.$transaction((tx) => wallet.credit({ userId: customer.id, currency: 'MRU', amount: 500, type: 'ADMIN_ADJUSTMENT' }, tx));
    await prisma.$transaction((tx) => wallet.debit({ userId: customer.id, currency: 'MRU', amount: 40, type: 'ORDER_PAYMENT' }, tx));

    const category = await prisma.category.create({ data: { slug: 'games', nameAr: 'ألعاب', nameEn: 'Games' } });
    const sub = await prisma.category.create({ data: { slug: 'mobile', nameAr: 'هاتف', nameEn: 'Mobile', parentId: category.id } });
    const game = await prisma.game.create({ data: { slug: 'pubg', nameAr: 'ببجي', nameEn: 'PUBG', categoryId: sub.id, inputSchema: [{ key: 'player_id' }] } });
    const product = await prisma.product.create({
      data: {
        sku: 'TOP-PUBG-60', type: 'GAME_TOPUP', delivery: 'MANUAL', nameAr: 'ببجي 60', nameEn: 'PUBG 60',
        costPrice: 0.9, sellPrice: 1, currency: 'USD', categoryId: sub.id, gameId: game.id, metadata: { guide: { ar: 'خطوات' } },
        prices: { create: [{ currencyCode: 'MRU', sellPrice: 40 }] },
      },
    });

    const order = await prisma.order.create({
      data: {
        orderNumber: 'PTN-RESTORE-1', userId: customer.id, status: 'COMPLETED', subtotal: 40, total: 40, currency: 'MRU',
        baseCurrency: 'USD', fxRate: 39.8, totalBase: 1.01, fxRateId: rate.id, adminNote: 'paid fast', paidAt: new Date(), completedAt: new Date(),
        items: {
          create: [{
            productId: product.id, productNameAr: 'ببجي 60', productNameEn: 'PUBG 60', unitPrice: 40, unitCost: 0.9, lineTotal: 40, status: 'DELIVERED', deliveredAt: new Date(),
            listUnitPrice: 40, // سعر الزبون المحفوظ للتقارير (سعر الجملة)
            inputs: { create: [
              { fieldKey: 'player_id', fieldLabel: 'Player ID', value: '5123456789', isSensitive: false },
              { fieldKey: 'pin', fieldLabel: 'PIN', value: 'enc:1234', isSensitive: true },
            ] },
            results: { create: [{ resultType: 'code', valueEnc: 'iv.tag.ciphertext-delivered' }] },
          }],
        },
      },
      include: { items: true },
    });
    await prisma.productCode.createMany({
      data: [
        { productId: product.id, codeEnc: 'iv.tag.ciphertext-sold', codeHash: 'h-sold', isUsed: true, orderItemId: order.items[0].id },
        { productId: product.id, codeEnc: 'iv.tag.ciphertext-unsold', codeHash: 'h-unsold' },
      ],
    });
    const payment = await prisma.payment.create({
      data: {
        orderId: order.id, userId: customer.id, gateway: 'WALLET', amount: 40, currency: 'MRU', baseCurrency: 'USD', fxRate: 39.8,
        amountBase: 1.01, status: 'PARTIALLY_REFUNDED', refundedAmount: 10, gatewayRef: 'wallet_x', rawResponse: { ok: true },
      },
    });
    await prisma.refund.create({
      data: {
        orderId: order.id, paymentId: payment.id, amount: 10, currency: 'MRU', fxRate: 39.8, amountBase: 0.25, reason: 'late',
        status: 'PROCESSED', toWallet: true, requestedById: owner.id, processedById: owner.id, processedAt: new Date(),
      },
    });
    await prisma.$transaction((tx) => wallet.credit({ userId: customer.id, currency: 'MRU', amount: 10, type: 'REFUND' }, tx));
    // شحن محفظة وافق عليه المالك: الطلب يشير إلى حركة الدفتر التي أضافها
    const credit = await prisma.$transaction((tx) =>
      wallet.credit({ userId: customer.id, currency: 'MRU', amount: 100, type: 'TOPUP', referenceType: 'wallet_topup', description: 'Top-up TP-RESTORE-1' }, tx));
    const topup = await prisma.walletTopup.create({
      data: {
        number: 'TP-RESTORE-1', userId: customer.id, currency: 'MRU', amount: 100, creditedAmount: 100, status: 'APPROVED',
        accountKey: 'acc-1', accountMethod: 'Bankily', accountNumber: '20000000', payerPhone: '22000000',
        reviewedById: owner.id, reviewedAt: new Date(), walletTransactionId: credit.transactionId, submittedAt: new Date(), closedAt: new Date(),
      },
    });
    await prisma.favorite.create({ data: { userId: customer.id, brandKey: 'g-pubg' } });
    await prisma.savedInput.create({ data: { userId: customer.id, gameId: game.id, label: 'حسابي', values: { player_id: '5123456789' } } });
    await prisma.priceWatch.create({ data: { userId: customer.id, productId: product.id, priceAtWatch: 1 } });
    await prisma.coupon.create({ data: { code: 'EID10', discountType: 'PERCENT', discountValue: 10 } });
    await prisma.banner.create({ data: { titleAr: 'عرض', linkType: 'offers' } });
    await prisma.systemSetting.createMany({
      data: [
        { key: 'payments.manual_note', value: 'نؤكّد بسرعة' },
        { key: 'mail.api_key', value: 'k-should-stay' },
        { key: 'backup.gdrive.folder_id', value: 'drive-folder-of-this-deployment' },
      ],
    });

    // Platform V2: an agent who brought the customer, the order credited to them, a paid commission
    const agentUser = await prisma.user.create({ data: { phone: '+22240000002', fullName: 'Mandoub', country: 'MR' } });
    const agent = await prisma.agent.create({
      data: { userId: agentUser.id, code: 'AGENT7', commissionValue: 5, wholesaleEnabled: true, wholesaleMarginPercent: 3 },
    });
    await prisma.user.update({ where: { id: customer.id }, data: { referredByAgentId: agent.id } });
    await prisma.order.update({ where: { id: order.id }, data: { agentId: agent.id } });
    const payout = await prisma.agentPayout.create({ data: { agentId: agent.id, amount: 0.05, currency: 'USD', reference: 'cash-1', paidById: owner.id } });
    await prisma.commission.create({
      data: {
        agentId: agent.id, orderId: order.id, basis: 1.01, amount: 0.05, currency: 'USD', rule: { type: 'PERCENT', value: 5 },
        status: 'PAID', payoutId: payout.id, earnedAt: new Date(), paidAt: new Date(),
      },
    });
    await prisma.passkey.create({
      data: { userId: customer.id, credentialId: 'cred-1', publicKey: Buffer.from([0xa5, 0x01, 0x02, 0xff]), counter: BigInt(3), transports: ['internal'] },
    });
    await prisma.webAuthnChallenge.create({ data: { purpose: 'login', challenge: 'challenge-left-out', expiresAt: new Date() } });
    await prisma.accountRecoveryRequest.create({
      data: { userId: customer.id, contact: '+22240000001', fullName: 'Aicha', proof: 'PTN-RESTORE-1', status: 'VERIFIED', reviewedById: owner.id },
    });
    const usdt = await prisma.usdtOrder.create({
      data: {
        number: 'USDT-20261020-000001', userId: customer.id, status: 'COMPLETED', amountUsdt: 10, delivery: 'ONCHAIN', network: 'TRC20',
        address: 'TXYZaddress', rate: 41, currency: 'MRU', subtotal: 410, fee: 10, total: 420, txid: 'tx-1', reviewedById: owner.id,
        proofUploadId: '00000000-0000-4000-8000-000000000001',
      },
    });
    await prisma.usdtOrderEvent.createMany({
      data: [
        { usdtOrderId: usdt.id, action: 'created', toStatus: 'NEW' },
        { usdtOrderId: usdt.id, actorId: owner.id, action: 'sent', fromStatus: 'READY_TO_SEND', toStatus: 'COMPLETED', data: { txid: 'tx-1' } },
      ],
    });
    await prisma.bankNotification.create({
      data: { deviceId: 'phone-1', sourceApp: 'bankily', text: 'Vous avez reçu 420 MRU', postedAt: new Date(), amount: 420, currency: 'MRU', parser: 'bankily', fingerprint: 'fp-1' },
    });
    // markets and the intelligence center: a country with a researched method and rule, a discovery
    // with the owner's decision, and an agent run
    await prisma.marketCountry.create({
      data: {
        code: 'ML', nameAr: 'مالي', nameFr: 'Mali', nameEn: 'Mali', currency: 'XOF', currencies: ['XOF', 'USD'], languages: ['fr'],
        dialCode: '223', enabled: true, lastResearchedAt: new Date(),
      },
    });
    await prisma.marketPaymentMethod.create({
      data: {
        countryCode: 'ML', key: 'orange-money-ml', name: 'Orange Money', kind: 'mobile', currency: 'XOF', confidence: 90,
        sources: [{ url: 'https://example.test/om', title: 'Orange Money', accessedAt: '2026-10-01' }],
        status: 'APPROVED', lastVerifiedAt: new Date(), verifiedBy: 'market-scout', decisionById: owner.id, decisionAt: new Date(),
      },
    });
    await prisma.productMarketRule.create({
      data: { countryCode: 'ML', scope: 'brand', ref: 'gc-apple-us', availability: 'REGION_ACCOUNT_REQUIRED', lastVerifiedAt: new Date(), verifiedBy: 'market-scout' },
    });
    const discovery = await prisma.discovery.create({
      data: { fingerprint: 'market.research-needed:SN', kind: 'market', title: 't', description: 'd', impact: 'i', proposal: 'p', source: 'markets' },
    });
    await prisma.discoveryDecision.create({ data: { discoveryId: discovery.id, action: 'defer', actorId: owner.id, actorLabel: 'owner' } });
    await prisma.agentRun.create({ data: { agent: 'scanner:market-staleness', trigger: 'app', status: 'SUCCEEDED', finishedAt: new Date() } });
    await prisma.staffNotification.create({ data: { type: 'order.paid', title: 'طلب', body: 'جديد', dedupeKey: 'left-out' } });
    await prisma.backupRun.create({ data: { trigger: 'download', destination: 'download', status: 'SUCCEEDED' } });
    // سجل العمليات: موافقة المالك على الدفع، وصف قديم كُتب دون حجب
    await prisma.auditLog.createMany({
      data: [
        { userId: owner.id, action: 'payment.approve', entityType: 'Payment', entityId: payment.id, after: { status: 'CAPTURED' }, ipAddress: '10.0.0.1' },
        { userId: null, action: 'user.update', entityType: 'User', entityId: customer.id, before: { passwordHash: '$argon2id$audit-leak' } },
      ],
    });
    // الإيصالات والصور: إيصال الدفع، وإثبات USDT بالمعرّف الذي يحمله الطلب، وشعار عام
    // صور حقيقية في أول بايتاتها كما يقبلها الرفع (JPEG وPNG)
    const receipt = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), randomBytes(64 * 1024)]);
    const usdtProof = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(32 * 1024)]);
    const logo = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const topupProof = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), randomBytes(16 * 1024)]);
    await prisma.upload.createMany({
      data: [
        { kind: 'payment_proof', mime: 'image/jpeg', size: receipt.length, data: receipt, userId: customer.id, paymentId: payment.id },
        { id: usdt.proofUploadId!, kind: 'usdt_proof', mime: 'image/png', size: usdtProof.length, data: usdtProof, userId: customer.id },
        { kind: 'logo', mime: 'image/png', size: logo.length, data: logo, isPublic: true },
        { kind: 'topup_proof', mime: 'image/jpeg', size: topupProof.length, data: topupProof, userId: customer.id, walletTopupId: topup.id },
      ],
    });
    return { owner, customer, agent, payment, usdt, receipt, usdtProof, topup, topupProof };
  }

  it('brings back every amount, row and code, and carries no secret', async () => {
    const { customer, agent } = await buildShop();
    const before = await backups.fingerprint();

    // what the owner downloads: a JSON file
    const file = JSON.parse(JSON.stringify(await backups.export())) as BackupFile;
    const text = JSON.stringify(file);
    for (const secret of [
      '$argon2id$secret-hash', 'enc-2fa', 'k-should-stay', 'enc:1234', 'drive-folder-of-this-deployment', 'challenge-left-out', '$argon2id$audit-leak',
    ]) expect(text).not.toContain(secret);
    expect(Object.keys(file.tables)).not.toEqual(expect.arrayContaining(['staffNotification']));
    expect(file.tables.backupRun).toBeUndefined();
    // الصور في ملفها الخاص؛ رابط إثبات USDT يبقى في الطلب
    expect(file.tables.upload).toBeUndefined();
    expect(file.tables.usdtOrder[0].proofUploadId).toBe('00000000-0000-4000-8000-000000000001');
    expect(file.version).toBe(4);
    expect(file.tables.auditLog).toHaveLength(2);
    expect(text).toContain('iv.tag.ciphertext-unsold'); // stock travels, encrypted as stored
    expect(file.tables.order[0].adminNote).toBe('paid fast');

    // the database is lost…
    const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
    // …a new one is migrated (which seeds a currency, a rate and a setting of its own)
    await prisma.currency.create({ data: { code: 'XOF', nameAr: 'فرنك', nameEn: 'CFA', symbol: 'F', decimals: 0 } });
    await prisma.systemSetting.create({ data: { key: 'payments.manual_note', value: 'default' } });
    // …the countries the markets migration seeds (the backup's own replace them)
    await prisma.marketCountry.create({
      data: { code: 'ML', nameAr: 'مالي', nameFr: 'Mali', nameEn: 'Mali', currency: 'XOF', dialCode: '223', enabled: false },
    });
    // …and its own roles and permissions: the same customer role and orders.read (other ids), plus
    // what newer migrations add and this backup predates: the agent role and backup.manage
    await prisma.role.create({
      data: {
        name: 'customer',
        permissions: { create: [
          { permission: { create: { key: 'orders.read', module: 'orders' } } },
          { permission: { create: { key: 'backup.manage', module: 'system' } } },
        ] },
      },
    });
    await prisma.role.create({ data: { name: 'agent', isSystem: true } });

    const written = await backups.restore(file, { ownerEmail: 'owner@shop.test', ownerPasswordHash: '$argon2id$new-hash' });
    expect(written.order).toBe(1);

    const after = await backups.fingerprint();
    expect(after.walletBalances).toBe(before.walletBalances);
    expect(after.ledgerSum).toBe(before.ledgerSum);
    expect(after.walletBalances).toBe('570');
    // طلب الشحن عاد مرتبطًا بحركته في الدفتر
    const back = await prisma.walletTopup.findFirstOrThrow({ include: { walletTransaction: true } });
    expect(back).toMatchObject({ number: 'TP-RESTORE-1', status: 'APPROVED' });
    expect(back.walletTransaction?.amount.toString()).toBe('100');
    expect(after.paid).toBe(before.paid);
    expect(after.refunded).toBe(before.refunded);
    expect(after.codes).toEqual({ used: 1, unsold: 1 });
    expect(after.counts).toMatchObject({ favorite: 1, savedInput: 1, priceWatch: 1 });
    expect(after.counts).toMatchObject({
      auditLog: 2,
      walletTopup: 1, passkey: 1, accountRecoveryRequest: 1, usdtOrder: 1, usdtOrderEvent: 2, agent: 1, agentPayout: 1, commission: 1, bankNotification: 1,
      marketCountry: 1, marketPaymentMethod: 1, productMarketRule: 1, discovery: 1, discoveryDecision: 1, agentRun: 1,
    });
    // the backup's country (enabled, researched) replaced the one the migration seeded; the owner's decision survived
    expect(await prisma.marketCountry.findUniqueOrThrow({ where: { code: 'ML' } })).toMatchObject({ enabled: true, currencies: ['XOF', 'USD'] });
    expect(await prisma.marketPaymentMethod.findFirstOrThrow()).toMatchObject({ status: 'APPROVED', key: 'orange-money-ml' });
    // the secret settings stayed behind; every other row came back, plus the newer role and permission
    expect(after.counts).toEqual({
      ...before.counts,
      systemSetting: before.counts.systemSetting - 2,
      role: before.counts.role + 1,
      permission: before.counts.permission + 1,
      rolePermission: before.counts.rolePermission + 1,
    });
    const access = await prisma.role.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, name: true, permissions: { select: { permission: { select: { key: true } } }, orderBy: { permission: { key: 'asc' } } } },
    });
    expect(access.map((r) => [r.name, r.permissions.map((p) => p.permission.key)])).toEqual([
      ['agent', []],
      ['customer', ['backup.manage', 'orders.read']],
    ]);
    // the customer role kept the backup's id: user roles still point at it
    expect((await prisma.userRole.findFirstOrThrow()).roleId).toBe(access[1].id);
    // the agent links survived the users ↔ agents circle
    expect((await prisma.user.findUniqueOrThrow({ where: { id: customer.id } })).referredByAgentId).toBe(agent.id);
    expect((await prisma.order.findFirstOrThrow()).agentId).toBe(agent.id);
    // سعر الجملة: مفتاح المندوب وهامشه، وشريحة الطلب وسعر الزبون في البند، تعود كما كانت
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: agent.id } })).toMatchObject({ wholesaleEnabled: true });
    expect((await prisma.agent.findUniqueOrThrow({ where: { id: agent.id } })).wholesaleMarginPercent?.toString()).toBe('3');
    expect((await prisma.order.findFirstOrThrow()).priceTier).toBe('RETAIL');
    expect((await prisma.orderItem.findFirstOrThrow()).listUnitPrice?.toString()).toBe('40');
    expect((await prisma.commission.findFirstOrThrow()).status).toBe('PAID');
    const passkey = await prisma.passkey.findFirstOrThrow();
    expect(Buffer.from(passkey.publicKey).toString('hex')).toBe('a50102ff');
    expect(passkey.counter).toBe(BigInt(3));
    expect(await prisma.staffNotification.count()).toBe(0);
    expect(await prisma.webAuthnChallenge.count()).toBe(0);
    expect(await wallet.findDriftFull()).toHaveLength(0);

    // the backup's own setting wins over the new database's default
    const note = await prisma.systemSetting.findUniqueOrThrow({ where: { key: 'payments.manual_note' } });
    expect(note.value).toBe('نؤكّد بسرعة');
    // the owner can sign in again; nobody else got a password
    const users = await prisma.user.findMany({ select: { email: true, passwordHash: true, twoFaSecretEnc: true } });
    expect(users.find((u) => u.email === 'owner@shop.test')?.passwordHash).toBe('$argon2id$new-hash');
    expect(users.filter((u) => u.email !== 'owner@shop.test').every((u) => u.passwordHash === null)).toBe(true);
    expect(users.every((u) => u.twoFaSecretEnc === null)).toBe(true);
    // the delivered code is still there for the customer, as ciphertext
    const result = await prisma.orderResult.findFirstOrThrow();
    expect(result.valueEnc).toBe('iv.tag.ciphertext-delivered');
    // سجل العمليات عاد بمن فعل ماذا، والقيمة السرية محجوبة
    const log = await prisma.auditLog.findMany({ orderBy: { action: 'asc' } });
    expect(log.map((l) => [l.action, l.userId === null, l.ipAddress])).toEqual([
      ['payment.approve', false, '10.0.0.1'],
      ['user.update', true, null],
    ]);
    expect(log[1].before).toEqual({ passwordHash: '[REDACTED]' });
    // الصور لم تُستعد بعد (ملفها منفصل)، والرابط ينتظرها
    expect(await prisma.upload.count()).toBe(0);
    expect((await prisma.usdtOrder.findFirstOrThrow()).proofUploadId).toBe('00000000-0000-4000-8000-000000000001');
  });

  it('brings every receipt and image back from its own file, keeping the links, and never writes over one', async () => {
    const shop = await buildShop();
    const key = randomBytes(32).toString('hex');
    const files: Record<string, Buffer> = {};
    const drive = {
      assertConfigured: jest.fn(),
      uploadFile: jest.fn<Promise<{ id: string; name: string }>, [string, string, string]>(async (name, path, tag) => {
        files[tag] = await readFile(path);
        return { id: `drive-${tag}`, name };
      }),
      prune: jest.fn(() => Promise.resolve([])),
      status: jest.fn(() => Promise.resolve({ configured: true, missing: [], connected: true, account: null })),
    };
    const config = { get: (k: string) => (k === 'BACKUP_ENCRYPTION_KEY' ? key : undefined) };
    const runs = new BackupRunsService(prisma, backups, drive as never, new StaffNotificationsService(prisma), new AuditService(prisma), config as never);
    await prisma.backupRun.deleteMany();
    await prisma.systemSetting.create({ data: { key: 'backup.schedule', value: { daily: true, weekly: false, hourUtc: 2, weekday: 0, keep: 7, keepUploads: 2 } } });

    // الجدول نفسه يأخذ النسختين، كلٌّ في سجله ووسمه
    const now = new Date();
    await expect(runs.tick(now)).resolves.toEqual({ ran: ['scheduled_daily', 'uploads:scheduled_daily'] });
    await expect(runs.tick(now)).resolves.toEqual({ ran: [] });
    expect(drive.prune).toHaveBeenCalledWith('uploads-daily', 2);
    const log = await prisma.backupRun.findMany({ orderBy: { startedAt: 'asc' } });
    expect(log.map((r) => [r.kind, r.trigger, r.status])).toEqual([['main', 'scheduled_daily', 'SUCCEEDED'], ['uploads', 'scheduled_daily', 'SUCCEEDED']]);
    expect(log[1].counts).toEqual({ upload: 4 });
    expect(log[1].sizeBytes).toBe(files['uploads-daily'].length);
    const overview = await runs.overview();
    expect(overview.uploads).toMatchObject({ files: 4, bytes: shop.receipt.length + shop.usdtProof.length + shop.topupProof.length + 11, lastSizeBytes: files['uploads-daily'].length });

    const dir = await mkdtemp(join(tmpdir(), 'patron-uploads-it-'));
    try {
      const uploadsFile = join(dir, 'uploads.patronbak');
      await writeFile(uploadsFile, files['uploads-daily']);
      // «تحقق من نسخة» يعرف الملف ويعدّ صوره
      await expect(runs.verify(uploadsFile)).resolves.toMatchObject({ ok: true, kind: 'uploads', encrypted: true, counts: { upload: 4 } });

      // ضاعت القاعدة: النسخة الكاملة أولًا، ثم الإيصالات
      await wipe();
      const { data } = await readBackupFile(files.daily, { keyHex: key });
      await backups.restore(data as BackupFile);
      await expect(backups.restoreUploads(uploadsFile, { keyHex: key })).resolves.toMatchObject({ total: 4, inserted: 4, skipped: 0, rejected: 0 });
      // إيصال شحن المحفظة مرتبط بطلبه، خاص، بايتًا ببايت
      const topupReceipt = await prisma.upload.findFirstOrThrow({ where: { walletTopupId: shop.topup.id, kind: 'topup_proof' } });
      expect(Buffer.from(topupReceipt.data).equals(shop.topupProof)).toBe(true);
      expect(topupReceipt.isPublic).toBe(false);

      // إثبات USDT يُفتح من الطلب، وإيصال الدفع مرتبط بدفعته، والصور بايتًا ببايت
      const order = await prisma.usdtOrder.findFirstOrThrow();
      const proof = await prisma.upload.findUniqueOrThrow({ where: { id: order.proofUploadId! } });
      expect(Buffer.from(proof.data).equals(shop.usdtProof)).toBe(true);
      const receipt = await prisma.upload.findFirstOrThrow({ where: { paymentId: shop.payment.id, kind: 'payment_proof' } });
      expect(Buffer.from(receipt.data).equals(shop.receipt)).toBe(true);
      expect(receipt.userId).toBe(shop.customer.id);
      expect(await prisma.payment.count({ where: { id: shop.payment.id } })).toBe(1);

      // مرة ثانية لا تكتب فوق أي صورة: صورة تغيّرت بعد الاستعادة تبقى كما هي
      await prisma.upload.update({ where: { id: proof.id }, data: { data: Buffer.from('newer') } });
      await expect(backups.restoreUploads(uploadsFile, { keyHex: key })).resolves.toMatchObject({ total: 4, inserted: 0, skipped: 4 });
      expect(Buffer.from((await prisma.upload.findUniqueOrThrow({ where: { id: proof.id } })).data).toString()).toBe('newer');

      // ملف الإيصالات ليس نسخة كاملة، والعكس
      const opened = await readBackupFile(files['uploads-daily'], { keyHex: key });
      await expect(backups.restore(opened.data as BackupFile)).rejects.toThrow('restore the full backup first');
      const mainFile = join(dir, 'main.patronbak');
      await writeFile(mainFile, files.daily);
      await expect(backups.restoreUploads(mainFile, { keyHex: key })).rejects.toThrow('restore it as a full backup');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses to restore over a shop that has customers or orders', async () => {
    await buildShop();
    const file = JSON.parse(JSON.stringify(await backups.export())) as BackupFile;
    await expect(backups.restore(file)).rejects.toThrow('empty database');
  });

  async function wipe() {
    const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  }

  it('restores from encrypted files (passphrase and server key), logs each copy and raises/clears the alert', async () => {
    await buildShop();
    const key = randomBytes(32).toString('hex');
    const uploaded: Buffer[] = [];
    const drive = {
      assertConfigured: jest.fn(),
      uploadFile: jest.fn<Promise<{ id: string; name: string }>, [string, string, string]>(async (_name, path) => {
        uploaded.push(await readFile(path));
        return { id: 'drive-1', name: 'n' };
      }),
      prune: jest.fn(() => Promise.resolve([])),
    };
    const config = { get: (k: string) => (k === 'BACKUP_ENCRYPTION_KEY' ? key : undefined) };
    const notices = new StaffNotificationsService(prisma);
    const runs = new BackupRunsService(prisma, backups, drive as never, notices, new AuditService(prisma), config as never);
    await prisma.backupRun.deleteMany(); // the log row buildShop left as sample data
    const before = await backups.fingerprint();

    // a failed scheduled copy: logged, one urgent notice
    drive.uploadFile.mockRejectedValueOnce(new Error('Google Drive: uploading failed (quota)'));
    await expect(runs.toDrive('scheduled_daily')).rejects.toThrow('quota');
    const passphrase = `test-${randomUUID()}`;
    const download = await buffer((await runs.encryptedDownload(passphrase)).body);
    await runs.toDrive('scheduled_daily');
    const scheduled = uploaded[0];

    const log = await prisma.backupRun.findMany({ orderBy: { startedAt: 'asc' } });
    expect(log.map((r) => [r.kind, r.trigger, r.destination, r.status, r.encrypted])).toEqual([
      ['main', 'scheduled_daily', 'google_drive', 'FAILED', true],
      ['main', 'download', 'download', 'SUCCEEDED', true],
      ['main', 'scheduled_daily', 'google_drive', 'SUCCEEDED', true],
    ]);
    expect(log[0].error).toContain('quota');
    expect(log[2]).toMatchObject({ remoteId: 'drive-1', sizeBytes: scheduled.length });
    const notice = await prisma.staffNotification.findUniqueOrThrow({ where: { dedupeKey: 'backup.failed' } });
    expect(notice).toMatchObject({ type: 'backup.failed', priority: 'URGENT' });
    expect(notice.resolvedAt).not.toBeNull(); // the next good copy closed it

    // the dry run reads both files and writes nothing
    const runsBefore = await prisma.backupRun.count();
    const dir = await mkdtemp(join(tmpdir(), 'patron-verify-it-'));
    try {
      await writeFile(join(dir, 'download'), download);
      await writeFile(join(dir, 'scheduled'), scheduled);
      await expect(runs.verify(join(dir, 'download'), passphrase)).resolves.toMatchObject({ ok: true, encrypted: true });
      await expect(runs.verify(join(dir, 'scheduled'))).resolves.toMatchObject({ ok: true, encrypted: true, counts: { order: 1, agent: 1 } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    expect(await prisma.backupRun.count()).toBe(runsBefore);

    for (const [bytes, secrets] of [[download, { passphrase }], [scheduled, { keyHex: key }]] as const) {
      await wipe();
      const { data } = await readBackupFile(bytes, secrets);
      await backups.restore(data as BackupFile);
      const after = await backups.fingerprint();
      expect(after.ledgerSum).toBe(before.ledgerSum);
      // every row the file holds came back (the later copy also holds the download time)
      expect(after.counts).toEqual((data as BackupFile).counts);
      expect(after.counts).toMatchObject({ order: 1, agent: 1, commission: 1, usdtOrderEvent: 2 });
      expect(after.counts.auditLog).toBeGreaterThanOrEqual(2);
    }
  });

  it('refuses a file that is not a backup', async () => {
    await expect(backups.restore({ version: 1 } as unknown as BackupFile)).rejects.toThrow('version 2 or 3 or 4');
  });
});
