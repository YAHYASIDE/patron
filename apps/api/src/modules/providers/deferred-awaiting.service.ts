import { Injectable, Logger, Optional } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { purchaseCap } from './purchase-cap';
import { balanceVerdict, purchaseFunded, TRIAL_BALANCE_SHARE } from './supplier-balance';
import { TrialModeService } from '../catalog/trial-mode.service';
import { trialOpens } from '../catalog/trial-mode';
import { balanceGap, parseBalanceFailure } from './balance-failure';

/** حالات طلب مدفوع ما زال ينتظر التسليم (كما في المحرّك). */
export const AWAITING_ORDER_STATUSES: OrderStatus[] = ['PAID', 'PROCESSING', 'PARTIALLY_COMPLETED', 'FAILED'];

/** بنود بانتظار رصيد المورّد: مدفوعة، لم تُرسل إلى أي مورّد، ولم يُسترجع ثمنها. */
export const AWAITING_WHERE: Prisma.OrderItemWhereInput = {
  status: 'PENDING',
  awaitingBalanceAt: { not: null },
  deferredRefundId: null,
  order: { is: { paidAt: { not: null }, status: { in: AWAITING_ORDER_STATUSES } } },
};

/**
 * الطلبات (من `orderIds`) التي فيها استرجاع من موظف غير مرفوض وغير مربوط ببند مؤجَّل (deferredRefundId): استرجاع يدوي
 * لا يُعرف أي بند غطّى، فلا يُسلَّم بند مؤجَّل منها ولا يُسترجع آليًا. `exceptRefundId`: استرجاع يُنشأ الآن.
 */
export async function staffRefundOrders(
  db: Pick<PrismaService, 'refund' | 'orderItem'> | Prisma.TransactionClient,
  orderIds: string[],
  exceptRefundId?: string,
): Promise<Set<string>> {
  if (!orderIds.length) return new Set();
  const rows = await db.refund.findMany({
    where: { orderId: { in: orderIds }, automatic: false, status: { not: 'REJECTED' }, ...(exceptRefundId && { id: { not: exceptRefundId } }) },
    select: { id: true, orderId: true },
  });
  if (!rows.length) return new Set();
  const linked = await db.orderItem.findMany({ where: { deferredRefundId: { in: rows.map((r) => r.id) } }, select: { deferredRefundId: true } });
  const tied = new Set(linked.map((l) => l.deferredRefundId));
  return new Set(rows.filter((r) => !tied.has(r.id)).map((r) => r.orderId));
}

/** نوع إشعار المالك ومفتاحه لكل مورّد (إشعار واحد لكل دفعة مورّد، يُحدَّث ولا يتكرر). */
export const AWAITING_NOTICE_TYPE = 'deferred.awaiting_balance';
export const awaitingNoticeKey = (providerId: string) => `${AWAITING_NOTICE_TYPE}:${providerId}`;

/** أقصى عدد بنود يُقرأ في كل دورة (الحد الأعلى للبنود المفتوحة يضبطه المالك، 20 افتراضيًا). */
const BATCH_LIMIT = 500;

export interface AwaitingItem {
  id: string;
  orderId: string;
  orderNumber: string;
  productId: string;
  productNameAr: string;
  quantity: number;
  /** ما دفعه الزبون في البند بالدولار (بسعر صرف الطلب). */
  saleUsd: number;
  /** حدّ الشراء للبند كاملًا عند المورّد المختار (purchaseCap × الكمية). */
  needUsd: number;
  deadline: Date | null;
  awaitingSince: Date | null;
  /**
   * له الآن مورّد مموّل، محسوبًا تراكميًا: رصيد المورّد يُخصم منه ما خُصّص لبنود أسبق (الأقرب موعدًا)، فرصيد يكفي
   * بندًا واحدًا لا يجعل كل البنود «قابلة للتسليم».
   */
  fundedNow: boolean;
  /**
   * في طلبه استرجاع من موظف (غير مرفوض): لا يُسلَّم ولا يُسترجع آليًا، فالاسترجاع اليدوي غير مربوط بالبند وقد يكون
   * ثمنه أُعيد فعلًا. يتولاه الموظف.
   */
  staffRefund: boolean;
  providerId: string | null;
}

export interface AwaitingBatch {
  providerId: string | null;
  code: string | null;
  name: string | null;
  /** رصيد المورّد المعروف (لقطة حديثة بالدولار) أو null. */
  balanceUsd: number | null;
  items: AwaitingItem[];
  saleUsd: number;
  needUsd: number;
  /** رصيد البداية اللازم مع الحد الاحترازي إذا كان سارياً. */
  requiredBalanceUsd?: number;
  /** أقل مبلغ شحن يكفي كل بنود الدفعة، مقرّبًا لأعلى إلى دولار كامل (0 = يكفي الآن). */
  shortUsd: number;
  firstDeadline: Date | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * المبلغ الناقص بالدولار الكامل: مجموع حدود الشراء − الرصيد المعروف (المجهول = 0)، مقرّبًا لأعلى. دالة صافية.
 */
export function shortfall(needUsd: number, balanceUsd: number | null): number {
  const gap = needUsd - (balanceUsd ?? 0);
  return gap > 1e-9 ? Math.ceil(gap - 1e-9) : 0;
}

type LinkRow = Prisma.ProductProviderGetPayload<{ include: { provider: { select: { id: true; code: true; name: true; balance: true; balanceCurrency: true; balanceAt: true } } } }>;

/**
 * يختار المورّد الذي يُحسب عليه المبلغ الناقص لبند: الأرخص (أقل تكلفة متفق عليها)، ثم الأعلى أولوية. دالة صافية.
 */
export function chooseSupplier<T extends { providerCost: Prisma.Decimal.Value; priority: number }>(links: T[]): T | null {
  return [...links].sort((a, b) => Number(a.providerCost) - Number(b.providerCost) || a.priority - b.priority)[0] ?? null;
}

/**
 * بنود «بانتظار الرصيد» مجمّعة لكل مورّد، والمبلغ الذي يكفي شحنه لكل مورّد، وإشعار المالك العاجل (واحد لكل مورّد،
 * بمفتاح ثابت يُحدَّث ولا يتكرر) وإغلاقه حين تُحلّ الدفعة.
 */
@Injectable()
export class DeferredAwaitingService {
  private readonly logger = new Logger(DeferredAwaitingService.name);

  constructor(
    private prisma: PrismaService,
    @Optional() private staff?: StaffNotificationsService,
    @Optional() private trial?: TrialModeService,
  ) {}

  async batches(now = Date.now()): Promise<AwaitingBatch[]> {
    const items = await this.prisma.orderItem.findMany({
      where: AWAITING_WHERE,
      select: {
        id: true, orderId: true, productId: true, productNameAr: true, quantity: true, unitPrice: true, lineTotal: true,
        deferredDeadline: true, awaitingBalanceAt: true,
        product: { select: { isActive: true, metadata: true } },
        order: { select: { orderNumber: true, fxRate: true, fxMarkup: true, wholesaleMinMarginPercent: true } },
      },
      orderBy: [{ deferredDeadline: 'asc' }, { createdAt: 'asc' }],
      take: BATCH_LIMIT,
    });
    if (!items.length) return [];
    const links: LinkRow[] = await this.prisma.productProvider.findMany({
      where: { productId: { in: [...new Set(items.map((i) => i.productId))] }, isActive: true, provider: { isActive: true, isHealthy: true } },
      include: { provider: { select: { id: true, code: true, name: true, balance: true, balanceCurrency: true, balanceAt: true } } },
    });
    const byProduct = new Map<string, LinkRow[]>();
    for (const l of links) byProduct.set(l.productId, [...(byProduct.get(l.productId) ?? []), l]);
    const refundedOrders = await staffRefundOrders(this.prisma, [...new Set(items.map((i) => i.orderId))]);
    // ما بقي من رصيد كل مورّد معروف الرصيد بعد ما خُصّص لبنود أسبق
    const remaining = new Map<string, number>();
    const trial = (await this.trial?.enabled()) ?? false;
    const fundable = (own: LinkRow[], quantity: number, half: boolean) => {
      for (const l of [...own].sort((a, b) => Number(a.providerCost) - Number(b.providerCost))) {
        const need = Number(l.providerCost) * quantity;
        const verdict = balanceVerdict(l.provider, 0, now);
        if (verdict === 'unknown') {
          // رصيد مجهول عند مورّد غير صارم يُعدّ كافيًا (supplier-balance.ts)، بلا تخصيص
          if (purchaseFunded(l.provider, need, now, half)) return true;
          continue;
        }
        const left = remaining.get(l.providerId) ?? Number(l.provider.balance);
        if (need <= left * (half ? TRIAL_BALANCE_SHARE : 1) + 1e-9) {
          remaining.set(l.providerId, left - need);
          return true;
        }
      }
      return false;
    };

    const groups = new Map<string, AwaitingBatch>();
    for (const i of items) {
      const own = byProduct.get(i.productId) ?? [];
      const chosen = chooseSupplier(own);
      const half = trial || (!!i.product && !i.product.isActive && trialOpens(i.product.metadata));
      const rate = Number(i.order.fxRate);
      const row: AwaitingItem = {
        id: i.id, orderId: i.orderId, orderNumber: i.order.orderNumber, productId: i.productId, productNameAr: i.productNameAr,
        quantity: i.quantity,
        saleUsd: rate > 0 ? Number(i.lineTotal) / rate : 0,
        needUsd: chosen ? purchaseCap({ unitPrice: i.unitPrice, order: i.order }, chosen.providerCost).maxUnitCost * i.quantity : 0,
        deadline: i.deferredDeadline, awaitingSince: i.awaitingBalanceAt,
        staffRefund: refundedOrders.has(i.orderId),
        fundedNow: false,
        providerId: chosen?.providerId ?? null,
      };
      // بند يتولاه الموظف لا يُخصَّص له رصيد ولا يُحسب في المبلغ الناقص
      if (!row.staffRefund) row.fundedNow = fundable(own, i.quantity, half);
      else row.needUsd = 0;
      const key = chosen?.providerId ?? 'none';
      let g = groups.get(key);
      if (!g) {
        const p = chosen?.provider;
        const known = p && balanceVerdict(p, 0, now) !== 'unknown' ? Number(p.balance) : null;
        g = {
          providerId: chosen?.providerId ?? null, code: p?.code ?? null, name: p?.name ?? null, balanceUsd: known,
          items: [], saleUsd: 0, needUsd: 0, shortUsd: 0, firstDeadline: null,
        };
        groups.set(key, g);
      }
      g.items.push(row);
      g.saleUsd += row.saleUsd;
      g.requiredBalanceUsd = Math.max(g.requiredBalanceUsd ?? 0, g.needUsd + row.needUsd / (half ? TRIAL_BALANCE_SHARE : 1));
      g.needUsd += row.needUsd;
      if (row.deadline && (!g.firstDeadline || row.deadline < g.firstDeadline)) g.firstDeadline = row.deadline;
    }
    return [...groups.values()].map((g) => ({
      ...g,
      saleUsd: round2(g.saleUsd),
      needUsd: round2(g.needUsd),
      shortUsd: g.providerId ? shortfall(g.requiredBalanceUsd ?? g.needUsd, g.balanceUsd) : 0,
    }));
  }

  /** طلبات مدفوعة فشلت بسبب حارس الرصيد ولم تتغير حالتها. للعرض فقط، لا إعادة شراء أو استرجاع. */
  async balanceFailures(now = Date.now()) {
    const items = await this.prisma.orderItem.findMany({
      where: { status: 'FAILED', deferredRefundId: null,
        lastError: { startsWith: 'all_providers_failed: balance_' },
        order: { is: { paidAt: { not: null }, status: { in: AWAITING_ORDER_STATUSES } } } },
      select: { id: true, orderId: true, productNameAr: true, lastError: true,
        order: { select: { orderNumber: true } } },
      orderBy: { createdAt: 'desc' }, take: 100,
    });
    const rows = items.flatMap(i => { const failure = parseBalanceFailure(i.lastError); return failure ? [{ i, failure }] : []; });
    if (!rows.length) return [];
    const providers = await this.prisma.provider.findMany({
      where: { code: { in: [...new Set(rows.map(r => r.failure.code))] } },
      select: { id: true, name: true, code: true, balance: true, balanceCurrency: true, balanceAt: true },
    });
    const refunded = await staffRefundOrders(this.prisma, [...new Set(rows.map(r => r.i.orderId))]);
    return rows.filter(({ i }) => !refunded.has(i.orderId)).map(({ i, failure }) => {
      const p = providers.find(x => x.code === failure.code);
      const balance = p && balanceVerdict(p, 0, now) !== 'unknown' ? Number(p.balance) : null;
      return { id: i.id, orderId: i.orderId, orderNumber: i.order.orderNumber, productNameAr: i.productNameAr,
        providerId: p?.id ?? null, name: p?.name ?? failure.code, code: failure.code,
        requiredUsd: failure.requiredUsd, share: failure.share, previousShortUsd: failure.shortUsd,
        balanceUsd: balance, shortUsd: balance !== null && failure.requiredUsd !== null ? balanceGap(failure.requiredUsd, balance) : null };
    });
  }

  /**
   * إشعار المالك العاجل لدفعة المورّد التي فيها هذا البند (أو لكل الدفعات): «طلبات بانتظار الرصيد: 45$ — اشحن
   * Bulk Epin بـ 40$ على الأقل خلال 52 دقيقة». مفتاح واحد لكل مورّد: يُحدَّث المبلغ ولا يتكرر الإشعار. لا يرمي.
   */
  async notifyOwner(itemId?: string, now = Date.now()) {
    if (!this.staff) return;
    try {
      for (const b of await this.batches(now)) {
        if (!b.providerId || b.shortUsd <= 0) continue;
        if (itemId && !b.items.some((i) => i.id === itemId)) continue;
        const minutes = b.firstDeadline ? Math.max(0, Math.floor((b.firstDeadline.getTime() - now) / 60_000)) : null;
        const name = b.name ?? b.code ?? 'المورّد';
        await this.staff.notify({
          type: AWAITING_NOTICE_TYPE,
          priority: 'URGENT',
          title: `طلبات بانتظار الرصيد: ${fmt(b.saleUsd)}$ — اشحن ${name} بـ ${b.shortUsd}$ على الأقل${minutes !== null ? ` خلال ${minutes} دقيقة` : ''}`,
          body:
            `${b.items.length} ${b.items.length === 1 ? 'بند مدفوع ينتظر' : 'بنود مدفوعة تنتظر'} رصيد ${name}: يلزم ${fmt(b.needUsd)}$ لشرائها ` +
            (b.requiredBalanceUsd && b.requiredBalanceUsd > b.needUsd ? `والرصيد المطلوب مع حد الشراء ${fmt(b.requiredBalanceUsd)}$، ` : '') +
            `والرصيد الآن ${b.balanceUsd === null ? 'غير معروف' : `${fmt(b.balanceUsd)}$`}. حسبنا المبلغ على ${name} لأنه الأرخص لهذه المنتجات. ` +
            'بعد الشحن تُسلَّم وحدها خلال دقيقة؛ وإن انتهت المهلة قبل ذلك يعود ثمنها إلى محافظ الزبائن تلقائيًا.',
          link: '/suppliers#awaiting',
          entityType: 'Provider',
          entityId: b.providerId,
          dedupeKey: awaitingNoticeKey(b.providerId),
          data: { items: b.items.length, saleUsd: b.saleUsd, needUsd: b.needUsd, shortUsd: b.shortUsd, balanceUsd: b.balanceUsd } as Prisma.InputJsonValue,
        });
      }
    } catch (err) {
      this.logger.warn(`awaiting-balance notice not raised: ${(err as Error).message}`);
    }
  }

  /** يغلق إشعار كل مورّد لم تبقَ له بنود تنتظر شحنًا (سُلّمت أو استُرجعت أو كفى رصيده). لا يرمي. */
  async resolveCleared(batches: AwaitingBatch[]) {
    if (!this.staff) return;
    try {
      const still = new Set(batches.filter((b) => b.providerId && b.shortUsd > 0).map((b) => awaitingNoticeKey(b.providerId!)));
      const open = await this.prisma.staffNotification.findMany({
        where: { type: AWAITING_NOTICE_TYPE, resolvedAt: null },
        select: { dedupeKey: true },
      });
      for (const n of open) if (n.dedupeKey && !still.has(n.dedupeKey)) await this.staff.resolve(n.dedupeKey);
    } catch (err) {
      this.logger.warn(`awaiting-balance notices not resolved: ${(err as Error).message}`);
    }
  }
}

function fmt(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}
