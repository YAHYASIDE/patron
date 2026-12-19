import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { AgentsService, shareLink } from './agents.service';
import { firstName, maskPhone } from './commission-rules';
import { WholesaleService } from '../catalog/wholesale.service';

/** حالات طلب مدفوع (تُحسب في مشتريات الجملة وربحها). */
const PAID_STATUSES = ['PAID', 'PROCESSING', 'PARTIALLY_COMPLETED', 'COMPLETED'] as const;

/**
 * What an agent sees of their own account (`agents.self`). Everything is
 * scoped by the signed-in user's own agent row; a customer appears only by
 * first name and a masked number, and no other agent is ever reachable.
 */
@Injectable()
export class AgentSelfService {
  constructor(
    private prisma: PrismaService,
    private agents: AgentsService,
    @Optional() private wholesale?: WholesaleService,
  ) {}

  private async mine(userId: string) {
    const agent = await this.prisma.agent.findUnique({
      where: { userId },
      select: {
        id: true, code: true, isActive: true, commissionType: true, commissionValue: true, createdAt: true,
        _count: { select: { referrals: true, orders: true } },
      },
    });
    if (!agent) throw new NotFoundException({ message: 'This account is not an agent', error: 'NOT_AN_AGENT' });
    return agent;
  }

  async me(userId: string) {
    const agent = await this.mine(userId);
    const [statement, paidOrders, wholesale] = await Promise.all([
      this.agents.statement(agent.id),
      this.prisma.order.count({ where: { agentId: agent.id, status: { in: [...PAID_STATUSES] } } }),
      this.wholesaleSummary(userId),
    ]);
    return {
      code: agent.code,
      isActive: agent.isActive,
      rule: { type: agent.commissionType, value: agent.commissionValue.toString() },
      sharePath: `/?ref=${encodeURIComponent(agent.code)}`,
      shareLink: shareLink(agent.code),
      since: agent.createdAt,
      counts: { referrals: agent._count.referrals, orders: agent._count.orders, paidOrders },
      statement,
      wholesale,
    };
  }

  /**
   * سعر الجملة لهذا المندوب: هل هو مفعّل الآن، ومشترياته بالجملة هذا الشهر وربحه المتوقّع منها
   * (سعر البيع المقترح − ما دفعه)، لكل عملة. لا تكلفة ولا هامش هنا.
   */
  private async wholesaleSummary(userId: string) {
    const enabled = !!(await this.wholesale?.termsFor(userId));
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const rows = await this.prisma.$queryRaw<Array<{ currency: string; orders: number; spent: string; profit: string }>>(Prisma.sql`
      SELECT o."currency",
             count(DISTINCT o."id")::int AS orders,
             COALESCE(SUM(i."lineTotal"), 0)::text AS spent,
             COALESCE(SUM((i."listUnitPrice" - i."unitPrice") * i."quantity") FILTER (WHERE i."listUnitPrice" IS NOT NULL), 0)::text AS profit
      FROM "orders" o
      JOIN "order_items" i ON i."orderId" = o."id"
      WHERE o."userId" = ${userId}::uuid AND o."priceTier" = 'WHOLESALE'
        AND o."status"::text IN (${Prisma.join([...PAID_STATUSES])})
        AND o."paidAt" >= ${monthStart}
      GROUP BY o."currency"
      ORDER BY o."currency"`);
    return { enabled, month: rows.map((r) => ({ currency: r.currency.trim(), orders: r.orders, spent: r.spent, profit: r.profit })) };
  }

  async referrals(userId: string) {
    const agent = await this.mine(userId);
    const rows = await this.prisma.user.findMany({
      where: { referredByAgentId: agent.id, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: { id: true, fullName: true, phone: true, createdAt: true, _count: { select: { orders: { where: { agentId: agent.id } } } } },
    });
    // no ids, no full names, no numbers: the agent recognises their people, nothing more
    return rows.map((u, i) => ({
      n: rows.length - i,
      name: firstName(u.fullName),
      phone: maskPhone(u.phone),
      joinedAt: u.createdAt,
      orders: u._count.orders,
    }));
  }

  async commissions(userId: string) {
    const agent = await this.mine(userId);
    const rows = await this.prisma.commission.findMany({
      where: { agentId: agent.id },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true, basis: true, amount: true, currency: true, status: true, voidReason: true,
        clawbackAmount: true, clawbackReason: true, clawbackAt: true,
        createdAt: true, earnedAt: true, paidAt: true, voidedAt: true,
        order: { select: { orderNumber: true, user: { select: { fullName: true } } } },
      },
    });
    return rows.map(({ order, ...c }) => ({
      ...c,
      // the order number is the customer's reference with the shop; the agent sees its last digits only
      order: `…${order.orderNumber.slice(-4)}`,
      customer: firstName(order.user.fullName),
    }));
  }
}
