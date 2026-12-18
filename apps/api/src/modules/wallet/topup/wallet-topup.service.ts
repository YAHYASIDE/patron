import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { Prisma, WalletTopup, WalletTopupStatus, WalletTxnType } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { AuditService } from '../../../common/audit/audit.service';
import { ReferenceService } from '../../../common/reference/reference.service';
import { TxClient } from '../../../common/locking/lock-order';
import { countryFromPhone } from '../../../common/reference/phone-country';
import { StaffNotificationsService } from '../../staff-notifications/staff-notifications.service';
import {
  IncomingFile, MAX_PROOFS_PER_PAYMENT, PROOF_LIMIT_MESSAGE, TOPUP_PROOF_KIND, UploadsService,
} from '../../uploads/uploads.service';
import { MANUAL_ACCOUNTS_KEY, MANUAL_NOTE_KEY, ManualAccount, normalizeAccount } from '../../payments/gateways/manual.gateway';
import { writeInAppNotification } from '../../notifications/in-app';
import { WalletService } from '../wallet.service';
import {
  ApproveTopupDto, AdminTopupQueryDto, CreateTopupDto, SubmitTopupDto, TopupListQueryDto, TopupSettingsDto,
} from './wallet-topup.dto';
import {
  OPEN_STATUSES, PROOF_STATUSES, TOPUP_SETTINGS_KEY, TopupSettings, accountsForRegion, amountProblem,
  normalizeTopupSettings, topupMarket,
} from './topup-rules';

/** مفتاح إشعار المالك لطلب أُرسل للمراجعة: واحد لكل طلب، يُغلق عند الموافقة أو الرفض. */
export const submittedKey = (id: string) => `wallet.topup.submitted:${id}`;

const notFound = () => new NotFoundException({ message: 'Top-up not found', error: 'TOPUP_NOT_FOUND' });
const wrongStatus = (status: WalletTopupStatus) =>
  new ConflictException({ message: `This top-up is ${status} and cannot do that`, error: 'TOPUP_INVALID_STATUS', status });
const alreadyReviewed = (status: WalletTopupStatus) =>
  new ConflictException({ message: 'هذا الطلب رُوجع من قبل', error: 'TOPUP_ALREADY_REVIEWED', status });
const bad = (error: string, message: string, extra: Record<string, unknown> = {}) =>
  new BadRequestException({ message, error, ...extra });
// الموظف لا يراجع شحن محفظته هو (فصل المهام)
const selfReview = () =>
  new ForbiddenException({ message: 'لا يمكنك مراجعة طلب شحن محفظتك أنت؛ يراجعه موظف آخر', error: 'TOPUP_SELF_REVIEW' });

/** ما يُسمح به للموظف عند الموافقة، يحدّده المتحكّم من صلاحياته. */
export interface ApproveOptions {
  /** إضافة أكثر من المبلغ المطلوب تحتاج صلاحية wallet.adjust فوق صلاحية الموافقة. */
  aboveRequest?: boolean;
}

type Proof = { id: string; createdAt: Date };

/**
 * شحن المحفظة بتحويل يدوي (قرار المالك): الزبون يطلب مبلغًا ويختار أحد حسابات التحويل المفعّلة
 * لبلده (الفرز نفسه الذي في صفحة الدفع)، يحوّل خارج المتجر، يرفق الإيصال ثم يرسل الطلب للمراجعة.
 * المالك يتحقق من وصول المال ثم يوافق، فتُضاف حركة TOPUP إلى دفتر المحفظة عبر WalletService.credit.
 * لا شيء يُضاف تلقائيًا، ولا مال يتحرك هنا. walletTransactionId فريد: موافقتان لا تضيفان مرتين.
 */
@Injectable()
export class WalletTopupService {
  private readonly log = new Logger(WalletTopupService.name);

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private wallet: WalletService,
    private reference: ReferenceService,
    private uploads: UploadsService,
    private staff: StaffNotificationsService,
  ) {}

  // ───────────────────────── الإعدادات ─────────────────────────

  async settings(): Promise<TopupSettings> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: TOPUP_SETTINGS_KEY } });
    return normalizeTopupSettings(row?.value ?? null);
  }

  /** المالك يغيّر التشغيل والحدود من «الإعدادات». */
  async updateSettings(dto: TopupSettingsDto, actorId: string): Promise<TopupSettings> {
    const before = await this.settings();
    const next = normalizeTopupSettings(dto);
    // ما أُسقط عند القراءة (رقم غير صالح) يُرفض صراحة بدل أن يختفي بصمت
    for (const side of ['min', 'max'] as const) {
      const given = Object.keys(dto[side] ?? {}).filter((k) => String((dto[side] as Record<string, unknown>)[k] ?? '').trim() !== '');
      const bogus = given.find((k) => !next[side][k.trim().toUpperCase()]);
      if (bogus) throw bad('TOPUP_SETTINGS_INVALID', `The ${side} for ${bogus} must be a positive number`);
    }
    const codes = [...new Set([...Object.keys(next.min), ...Object.keys(next.max)])];
    for (const code of codes) {
      if (!next.min[code] || !next.max[code]) throw bad('TOPUP_SETTINGS_INVALID', `Set both the minimum and the maximum for ${code}`);
      if (new Prisma.Decimal(next.max[code]).lt(next.min[code])) {
        throw bad('TOPUP_SETTINGS_INVALID', `The maximum for ${code} must be at least its minimum`);
      }
    }
    if (codes.length) {
      const known = await this.prisma.currency.findMany({ where: { code: { in: codes } }, select: { code: true } });
      const missing = codes.filter((c) => !known.some((k) => k.code === c));
      if (missing.length) throw bad('TOPUP_SETTINGS_INVALID', `Unknown currency: ${missing.join(', ')}`);
    }
    const value = JSON.parse(JSON.stringify(next)) as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key: TOPUP_SETTINGS_KEY },
        update: { value },
        create: { key: TOPUP_SETTINGS_KEY, value, group: 'wallet', isPublic: false, description: 'Wallet top-ups by manual transfer: switch, limits per currency, open requests, expiry' },
      });
      await this.audit.record(tx, { actorId, action: 'wallet.topup.settings', entityType: 'SystemSetting', entityId: TOPUP_SETTINGS_KEY, before, after: next });
    });
    return next;
  }

  // ───────────────────────── الزبون ─────────────────────────

  private async customer(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { phoneVerifiedAt: true, phone: true, country: true },
    });
    if (!user) throw new ForbiddenException({ message: 'Account not found', error: 'ACCOUNT_NOT_FOUND' });
    return user;
  }

  private async requireVerified(userId: string) {
    const user = await this.customer(userId);
    // القاعدة نفسها في الطلبات: المالك يعرف من يشحن
    if (!user.phoneVerifiedAt) {
      throw new ForbiddenException({ message: 'Verify your WhatsApp number before topping up', error: 'PHONE_NOT_VERIFIED' });
    }
    return user;
  }

  /** سوق الزبون: الدولة المفعّلة التي ينتمي إليها (أو دولة المتجر الأساسية) وعملاتها. */
  private async market(user: { country: string | null; phone: string | null }) {
    const served = await this.prisma.marketCountry.findMany({
      where: { enabled: true },
      select: { code: true, currency: true, currencies: true },
      orderBy: { code: 'asc' },
    });
    return topupMarket(served, user.country ?? countryFromPhone(user.phone));
  }

  private async accounts(): Promise<ManualAccount[]> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: MANUAL_ACCOUNTS_KEY } });
    return Array.isArray(row?.value) ? (row.value as unknown as ManualAccount[]).map(normalizeAccount) : [];
  }

  /** ما يحتاجه المتجر لرسم صفحة الشحن: العملات بحدودها، وحسابات التحويل لبلد الزبون. */
  async options(userId: string) {
    const s = await this.settings();
    if (!s.enabled) return { enabled: false as const };
    const user = await this.customer(userId);
    const m = await this.market(user);
    const offered = m.currencies.filter((c) => s.min[c] && s.max[c]);
    const [currencies, accounts, note, open] = await Promise.all([
      offered.length
        ? this.prisma.currency.findMany({ where: { code: { in: offered }, isActive: true }, select: { code: true, decimals: true } })
        : Promise.resolve([] as Array<{ code: string; decimals: number }>),
      this.accounts(),
      this.prisma.systemSetting.findUnique({ where: { key: MANUAL_NOTE_KEY } }),
      this.prisma.walletTopup.count({ where: { userId, status: { in: OPEN_STATUSES } } }),
    ]);
    return {
      enabled: true as const,
      region: m.region,
      phoneVerified: !!user.phoneVerifiedAt,
      // بترتيب السوق: العملة الافتراضية أولًا
      currencies: offered
        .map((code) => currencies.find((c) => c.code === code))
        .filter((c): c is { code: string; decimals: number } => !!c)
        .map((c) => ({ code: c.code, decimals: c.decimals, min: s.min[c.code], max: s.max[c.code] })),
      accounts: accountsForRegion(accounts, m.region),
      note: typeof note?.value === 'string' && note.value ? note.value : null,
      maxOpenPerUser: s.maxOpenPerUser,
      openCount: open,
      expireHours: s.expireHours,
    };
  }

  async create(userId: string, dto: CreateTopupDto) {
    const s = await this.settings();
    if (!s.enabled) throw new ForbiddenException({ message: 'Wallet top-ups are not available at the moment', error: 'TOPUP_DISABLED' });
    const user = await this.requireVerified(userId);
    const m = await this.market(user);
    if (!m.currencies.includes(dto.currency)) {
      throw bad('CURRENCY_NOT_OFFERED', `Top up in ${m.currencies.join(', ')}`, { currencies: m.currencies });
    }
    const currency = await this.prisma.currency.findFirst({ where: { code: dto.currency, isActive: true }, select: { decimals: true } });
    if (!currency) throw bad('CURRENCY_NOT_OFFERED', `Top up in ${m.currencies.join(', ')}`, { currencies: m.currencies });
    const amount = new Prisma.Decimal(dto.amount);
    const problem = amountProblem(amount, dto.currency, currency.decimals, s);
    if (problem) throw bad(problem.error, problem.message, { ...(problem.min && { min: problem.min, max: problem.max }) });
    // حساب مفعّل له رقم ويخدم بلد الزبون فقط؛ لا يُخمَّن رقم ولا يُكتب في الكود
    const account = accountsForRegion(await this.accounts(), m.region).find((a) => a.id === dto.accountKey);
    if (!account) throw bad('TOPUP_ACCOUNT_UNAVAILABLE', 'Choose one of the shop\'s transfer accounts');

    const row = await this.prisma.$transaction(async (tx) => {
      // طلبات الزبون الواحد تمرّ واحدًا بعد الآخر: سقف الطلبات المفتوحة لا يُتجاوز بنقرات متزامنة
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`wallet_topup:${userId}`}, 0))`;
      const open = await tx.walletTopup.count({ where: { userId, status: { in: OPEN_STATUSES } } });
      if (open >= s.maxOpenPerUser) {
        throw new ConflictException({
          message: 'Finish or cancel your open top-ups before starting another',
          error: 'TOPUP_LIMIT_REACHED',
          max: s.maxOpenPerUser,
        });
      }
      const created = await tx.walletTopup.create({
        data: {
          number: await this.reference.topup(tx),
          userId,
          currency: dto.currency,
          amount,
          accountKey: account.id,
          accountMethod: account.method,
          accountName: account.accountName || null,
          accountNumber: account.accountNumber,
        },
      });
      await this.audit.record(tx, {
        actorId: userId, action: 'wallet.topup.create', entityType: 'WalletTopup', entityId: created.id,
        after: { number: created.number, amount: created.amount, currency: created.currency, account: account.method },
      });
      return created;
    });
    return this.customerView(row, [], s);
  }

  /** الإيصال: يُحفظ ولا يُحذف أبدًا؛ عشرة على الأكثر، تُعدّ تحت قفل الطلب. */
  async attachProof(userId: string, id: string, file: IncomingFile | undefined) {
    return this.uploads.saveTopupProof(id, file, userId, async (tx) => {
      const t = await this.lockOwn(tx, id, userId);
      if (!PROOF_STATUSES.includes(t.status)) throw wrongStatus(t.status);
      const kept = await tx.upload.count({ where: { walletTopupId: id, kind: TOPUP_PROOF_KIND } });
      if (kept >= MAX_PROOFS_PER_PAYMENT) {
        throw new ConflictException({ message: PROOF_LIMIT_MESSAGE, error: 'PROOF_LIMIT_REACHED' });
      }
      // إرفاق الإيصال نشاط على الطلب
      await tx.walletTopup.update({ where: { id }, data: { updatedAt: new Date() } });
      await this.audit.record(tx, { actorId: userId, action: 'wallet.topup.proof', entityType: 'WalletTopup', entityId: id });
    });
  }

  /**
   * الزبون يرسل الطلب للمراجعة بعد التحويل (الإيصال مرفق). يُسمح بتصحيح الرقم والمرجع ما دام
   * الطلب قيد المراجعة؛ بعد قرار الموظف لا يتغير شيء.
   */
  async submit(userId: string, id: string, dto: SubmitTopupDto) {
    const reference = dto.reference?.trim() || null;
    const { row, first } = await this.prisma.$transaction(async (tx) => {
      const t = await this.lockOwn(tx, id, userId);
      if (t.status !== 'AWAITING_TRANSFER' && t.status !== 'UNDER_REVIEW') throw wrongStatus(t.status);
      if (!(await tx.upload.count({ where: { walletTopupId: id, kind: TOPUP_PROOF_KIND } }))) {
        throw bad('PROOF_REQUIRED', 'Attach a screenshot of the transfer');
      }
      const now = new Date();
      const { count } = await tx.walletTopup.updateMany({
        where: { id, status: t.status },
        data: {
          status: 'UNDER_REVIEW',
          payerPhone: dto.payerPhone,
          reference,
          ...(t.status === 'AWAITING_TRANSFER' && { submittedAt: now }),
        },
      });
      if (count !== 1) throw wrongStatus(t.status);
      await this.audit.record(tx, {
        actorId: userId,
        action: t.status === 'AWAITING_TRANSFER' ? 'wallet.topup.submit' : 'wallet.topup.submit_update',
        entityType: 'WalletTopup',
        entityId: id,
        before: { status: t.status },
        after: { status: 'UNDER_REVIEW', payerPhone: dto.payerPhone, reference },
      });
      return { row: t, first: t.status === 'AWAITING_TRANSFER' };
    });
    if (first) {
      const customer = await this.prisma.user.findUnique({ where: { id: userId }, select: { fullName: true, phone: true } });
      await this.staff.notify({
        type: 'wallet.topup.submitted',
        priority: 'HIGH',
        title: `طلب شحن محفظة بانتظار المراجعة ${row.number}`,
        body: `${customer?.fullName ?? 'زبون'} يطلب شحن ${row.amount.toString()} ${row.currency} عبر ${row.accountMethod} من الرقم ${dto.payerPhone}. تحقّق من وصول المبلغ ثم وافق أو ارفض.`,
        link: `/wallet-topups/${id}`,
        dedupeKey: submittedKey(id),
        entityType: 'WalletTopup',
        entityId: id,
      });
    }
    return this.forCustomer(id, userId);
  }

  async cancel(userId: string, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const t = await this.lockOwn(tx, id, userId);
      if (t.status !== 'AWAITING_TRANSFER') throw wrongStatus(t.status);
      const { count } = await tx.walletTopup.updateMany({
        where: { id, status: 'AWAITING_TRANSFER' },
        data: { status: 'CANCELLED', closedAt: new Date() },
      });
      if (count !== 1) throw wrongStatus(t.status);
      await this.audit.record(tx, {
        actorId: userId, action: 'wallet.topup.cancel', entityType: 'WalletTopup', entityId: id,
        before: { status: t.status }, after: { status: 'CANCELLED' },
      });
    });
    return this.forCustomer(id, userId);
  }

  async listMine(userId: string, q: TopupListQueryDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const s = await this.settings();
    const [rows, total] = await Promise.all([
      this.prisma.walletTopup.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { proofs: { select: { id: true, createdAt: true }, orderBy: { createdAt: 'desc' } } },
      }),
      this.prisma.walletTopup.count({ where: { userId } }),
    ]);
    return { data: rows.map((t) => this.customerView(t, t.proofs, s)), total, page, limit };
  }

  /** طلب زبون آخر يبدو كطلب غير موجود. */
  async forCustomer(id: string, userId: string) {
    const t = await this.prisma.walletTopup.findFirst({
      where: { id, userId },
      include: { proofs: { select: { id: true, createdAt: true }, orderBy: { createdAt: 'desc' } } },
    });
    if (!t) throw notFound();
    return this.customerView(t, t.proofs, await this.settings());
  }

  /** ما يراه الزبون: لا موظف ولا ملاحظة داخلية ولا معرّفات الإيصالات. */
  private customerView(t: WalletTopup, proofs: Proof[], s: TopupSettings) {
    return {
      id: t.id,
      number: t.number,
      status: t.status,
      currency: t.currency,
      amount: t.amount.toString(),
      creditedAmount: t.creditedAmount?.toString() ?? null,
      account: { key: t.accountKey, method: t.accountMethod, name: t.accountName, number: t.accountNumber },
      payerPhone: t.payerPhone,
      reference: t.reference,
      proofCount: proofs.length,
      lastProofAt: proofs[0]?.createdAt ?? null,
      rejectReason: t.rejectReason,
      // موعد الانتهاء لطلب لم يُرفق إيصاله بعد (طلب بإيصال لا ينتهي: المال ربما خرج)
      expiresAt: t.status === 'AWAITING_TRANSFER' && !proofs.length ? new Date(t.createdAt.getTime() + s.expireHours * 3_600_000) : null,
      createdAt: t.createdAt,
      submittedAt: t.submittedAt,
      reviewedAt: t.reviewedAt,
      closedAt: t.closedAt,
    };
  }

  // ───────────────────────── الموظفون ─────────────────────────

  async list(q: AdminTopupQueryDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 30;
    const s = q.search?.trim();
    const digits = s?.replace(/[^\d]/g, '');
    const where: Prisma.WalletTopupWhereInput = {
      ...(q.status && { status: q.status }),
      ...(s && {
        OR: [
          { number: { contains: s, mode: 'insensitive' } },
          { reference: { contains: s, mode: 'insensitive' } },
          ...(digits ? [{ payerPhone: { contains: digits } }, { user: { phone: { contains: digits } } }] : []),
          { user: { fullName: { contains: s, mode: 'insensitive' } } },
        ],
      }),
    };
    const [rows, total, counts] = await Promise.all([
      this.prisma.walletTopup.findMany({
        where,
        // قائمة العمل: الأقدم أولًا؛ السجل: الأحدث أولًا
        orderBy: { createdAt: q.status === 'UNDER_REVIEW' ? 'asc' : 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          user: { select: { id: true, fullName: true, phone: true } },
          _count: { select: { proofs: true } },
        },
      }),
      this.prisma.walletTopup.count({ where }),
      this.prisma.walletTopup.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    return {
      data: rows.map(({ user, _count, ...t }) => ({ ...this.staffView(t), user, proofCount: _count.proofs })),
      total,
      page,
      limit,
      counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
    };
  }

  async detail(id: string) {
    const t = await this.prisma.walletTopup.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, fullName: true, phone: true, email: true, phoneVerifiedAt: true, createdAt: true } },
        reviewedBy: { select: { id: true, fullName: true } },
        walletTransaction: { select: { id: true, amount: true, balanceAfter: true, createdAt: true } },
        // كل الإيصالات، الأحدث أولًا (الأحدث هو الحالي)
        proofs: { select: { id: true, createdAt: true, size: true, mime: true }, orderBy: { createdAt: 'desc' } },
      },
    });
    if (!t) throw notFound();
    const approvedBefore = await this.prisma.walletTopup.count({ where: { userId: t.userId, status: 'APPROVED', id: { not: id } } });
    const { user, reviewedBy, walletTransaction, proofs, ...rest } = t;
    return {
      ...this.staffView(rest),
      user,
      reviewedBy,
      walletTransaction: walletTransaction && {
        ...walletTransaction,
        amount: walletTransaction.amount.toString(),
        balanceAfter: walletTransaction.balanceAfter.toString(),
      },
      proofs,
      approvedBefore,
    };
  }

  private staffView(t: WalletTopup) {
    return {
      ...t,
      amount: t.amount.toString(),
      creditedAmount: t.creditedAmount?.toString() ?? null,
    };
  }

  /** صورة إيصال هذا الطلب: الأحدث، أو إيصال بعينه بشرط أن يكون له (إيصال طلب آخر = غير موجود). */
  async proof(id: string, proofId?: string) {
    const row = await this.prisma.upload.findFirst({
      where: { ...(proofId && { id: proofId }), walletTopupId: id, kind: TOPUP_PROOF_KIND },
      orderBy: { createdAt: 'desc' },
      select: { mime: true, data: true },
    });
    if (!row) throw new NotFoundException({ message: 'No receipt for this top-up', error: 'TOPUP_PROOF_MISSING' });
    return row;
  }

  /**
   * المال وصل: تُضاف الحركة إلى المحفظة في معاملة واحدة. قفل المحفظة أولًا (ADR 010) ثم صف الطلب
   * FOR UPDATE، والطلب يجب أن يكون قيد المراجعة؛ الموافقة الثانية تنتظر ثم تجده مُراجَعًا (409).
   */
  async approve(actorId: string, id: string, dto: ApproveTopupDto, opts: ApproveOptions = {}) {
    const head = await this.prisma.walletTopup.findUnique({ where: { id }, select: { userId: true, currency: true } });
    if (!head) throw notFound();
    if (head.userId === actorId) throw selfReview();
    const s = await this.settings();
    const note = dto.note?.trim() || null;
    await this.ensureWallet(head.userId, head.currency);

    const done = await this.prisma.$transaction(async (tx) => {
      await this.wallet.lockWallet(head.userId, head.currency, tx);
      const t = await this.lock(tx, id);
      if (t.userId === actorId) throw selfReview();
      if (t.status !== 'UNDER_REVIEW') throw alreadyReviewed(t.status);

      let credited = t.amount;
      if (dto.amount !== undefined && !new Prisma.Decimal(dto.amount).eq(t.amount)) {
        credited = new Prisma.Decimal(dto.amount);
        const max = s.max[t.currency];
        const currency = await tx.currency.findUnique({ where: { code: t.currency }, select: { decimals: true } });
        if (credited.lte(0) || credited.decimalPlaces() > (currency?.decimals ?? 2)) {
          throw bad('TOPUP_AMOUNT_INVALID', 'The credited amount must be a positive amount in the top-up currency');
        }
        // أكثر مما طلبه الزبون = إضافة رصيد لم يُطلب: تحتاج wallet.adjust
        if (credited.gt(t.amount) && !opts.aboveRequest) {
          throw new ForbiddenException({
            message: 'إضافة أكثر من المبلغ المطلوب تحتاج صلاحية تعديل الأرصدة (wallet.adjust)',
            error: 'TOPUP_AMOUNT_ABOVE_REQUEST',
          });
        }
        if (max && credited.gt(max)) {
          throw bad('TOPUP_AMOUNT_OUT_OF_RANGE', `The credited amount cannot exceed ${max} ${t.currency}`, { max });
        }
        // مبلغ غير المطلوب يحتاج سببًا مكتوبًا يبقى في السجل
        if (!note) throw bad('TOPUP_NOTE_REQUIRED', 'Write why the credited amount differs from the request');
      }

      const { transactionId, balanceAfter } = await this.wallet.credit(
        {
          userId: t.userId,
          currency: t.currency,
          amount: credited,
          type: WalletTxnType.TOPUP,
          referenceType: 'wallet_topup',
          referenceId: t.id,
          description: `Top-up ${t.number}`,
          createdById: actorId,
        },
        tx,
      );
      const now = new Date();
      const { count } = await tx.walletTopup.updateMany({
        where: { id, status: 'UNDER_REVIEW', walletTransactionId: null },
        data: {
          status: 'APPROVED',
          creditedAmount: credited,
          walletTransactionId: transactionId,
          reviewedById: actorId,
          reviewedAt: now,
          reviewNote: note,
          closedAt: now,
        },
      });
      // لا يحدث تحت القفل؛ إن حدث تُلغى المعاملة كلها ومعها الحركة
      if (count !== 1) throw alreadyReviewed(t.status);
      await this.audit.record(tx, {
        actorId, action: 'wallet.topup.approve', entityType: 'WalletTopup', entityId: id,
        before: { status: t.status },
        after: { status: 'APPROVED', amount: t.amount, creditedAmount: credited, currency: t.currency, walletTransactionId: transactionId, ...(note && { note }) },
      });
      const sum = `${credited.toString()} ${t.currency}`;
      await writeInAppNotification(tx, {
        userId: t.userId,
        type: 'wallet.topup.approved',
        link: '/wallet',
        dedupeKey: `wallet.topup.approved:${id}`,
        extra: { topupId: id, amount: credited.toString(), currency: t.currency },
        ar: { title: 'تم شحن محفظتك', body: `أُضيف ${sum} إلى محفظتك (طلب الشحن ${t.number}). رصيدك الآن ${balanceAfter.toString()} ${t.currency}.` },
        en: { title: 'Your wallet was topped up', body: `${sum} was added to your wallet (top-up ${t.number}). Your balance is now ${balanceAfter.toString()} ${t.currency}.` },
        fr: { title: 'Votre portefeuille a été rechargé', body: `${sum} a été ajouté à votre portefeuille (recharge ${t.number}). Votre solde est maintenant de ${balanceAfter.toString()} ${t.currency}.` },
      });
      return t;
    });
    await this.staff.resolve(submittedKey(id));
    this.log.log(`top-up ${done.number} approved by ${actorId}`);
    return this.detail(id);
  }

  /** لم يصل المال: يُرفض الطلب بسبب يراه الزبون، ولا يُضاف شيء أبدًا. */
  async reject(actorId: string, id: string, reason: string) {
    await this.prisma.$transaction(async (tx) => {
      const t = await this.lock(tx, id);
      if (t.userId === actorId) throw selfReview();
      if (t.status === 'APPROVED' || t.status === 'REJECTED') throw alreadyReviewed(t.status);
      if (t.status !== 'UNDER_REVIEW' && t.status !== 'AWAITING_TRANSFER') throw wrongStatus(t.status);
      const now = new Date();
      const { count } = await tx.walletTopup.updateMany({
        where: { id, status: t.status },
        data: { status: 'REJECTED', rejectReason: reason, reviewedById: actorId, reviewedAt: now, closedAt: now },
      });
      if (count !== 1) throw alreadyReviewed(t.status);
      await this.audit.record(tx, {
        actorId, action: 'wallet.topup.reject', entityType: 'WalletTopup', entityId: id,
        before: { status: t.status }, after: { status: 'REJECTED', reason },
      });
      const sum = `${t.amount.toString()} ${t.currency}`;
      await writeInAppNotification(tx, {
        userId: t.userId,
        type: 'wallet.topup.rejected',
        link: '/wallet',
        dedupeKey: `wallet.topup.rejected:${id}`,
        extra: { topupId: id, reason, amount: t.amount.toString(), currency: t.currency },
        ar: { title: 'لم نتمكّن من تأكيد شحن محفظتك', body: `راجعنا طلب الشحن ${t.number} بمبلغ ${sum} ولم نؤكّده: ${reason}. لم يُضف شيء إلى رصيدك.` },
        en: { title: 'We could not confirm your top-up', body: `We checked top-up ${t.number} for ${sum} and could not confirm it: ${reason}. Nothing was added to your balance.` },
        fr: { title: 'Recharge non confirmée', body: `Nous avons vérifié la recharge ${t.number} de ${sum} sans pouvoir la confirmer : ${reason}. Rien n'a été ajouté à votre solde.` },
      });
    });
    await this.staff.resolve(submittedKey(id));
    return this.detail(id);
  }

  /**
   * طلبات بانتظار التحويل أقدم من expireHours تنتهي (المهمة الدورية). لا يُمسّ طلب قيد المراجعة،
   * ولا طلب أُرفق إيصاله: المال ربما خرج، فيبقى للمالك.
   */
  async expireStale(now = new Date()): Promise<number> {
    const s = await this.settings();
    const cutoff = new Date(now.getTime() - s.expireHours * 3_600_000);
    const due = await this.prisma.walletTopup.findMany({
      where: { status: 'AWAITING_TRANSFER', createdAt: { lte: cutoff }, proofs: { none: {} } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    let expired = 0;
    for (const { id } of due) {
      try {
        const done = await this.prisma.$transaction(async (tx) => {
          const t = await this.lock(tx, id);
          // تغيّر بين البحث والقفل (أُرسل أو أُلغي أو أُرفق إيصال): يُترك
          if (t.status !== 'AWAITING_TRANSFER' || t.createdAt > cutoff) return false;
          if (await tx.upload.count({ where: { walletTopupId: id, kind: TOPUP_PROOF_KIND } })) return false;
          await tx.walletTopup.update({ where: { id }, data: { status: 'EXPIRED', closedAt: now } });
          await this.audit.record(tx, {
            action: 'wallet.topup.expire', entityType: 'WalletTopup', entityId: id,
            before: { status: 'AWAITING_TRANSFER' }, after: { status: 'EXPIRED' },
          });
          return true;
        });
        if (done) expired++;
      } catch (e) {
        this.log.warn(`top-up ${id} not expired: ${e instanceof Error ? e.message : e}`);
      }
    }
    return expired;
  }

  // ───────────────────────── داخلي ─────────────────────────

  /**
   * أول شحن ينشئ المحفظة قبل المعاملة: موافقتان متزامنتان على محفظة غير موجودة كانتا ستتسابقان
   * على إنشائها (P2002) بدل أن تنتظر الثانية قفلها ثم تجد الطلب مُراجَعًا.
   */
  private async ensureWallet(userId: string, currency: string) {
    try {
      // ON CONFLICT في Postgres: الطلبات المتزامنة لا تصطدم (محفظة برصيد صفر، لا حركة)
      await this.prisma.wallet.upsert({
        where: { userId_currencyCode: { userId, currencyCode: currency } },
        create: { userId, currencyCode: currency },
        update: {},
      });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    }
  }

  private async lock(tx: TxClient, id: string): Promise<WalletTopup> {
    await tx.$queryRaw`SELECT "id" FROM "wallet_topups" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const t = await tx.walletTopup.findUnique({ where: { id } });
    if (!t) throw notFound();
    return t;
  }

  private async lockOwn(tx: TxClient, id: string, userId: string) {
    const t = await this.lock(tx, id);
    if (t.userId !== userId) throw notFound();
    return t;
  }
}
