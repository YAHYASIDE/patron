import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { paginate } from '../../common/dto/pagination.dto';
import { AdminUpdateUserDto, BlockUserDto, CreateUserDto, QueryUsersDto, UpdateUserDto } from './dto/user.dto';
import { toAuditJson } from '../../common/audit/audit.service';
import { readSegmentSettings, segmentsOf, segmentWhere } from '../admin-tools/customer-segments';
import { isOwnerActor, isStaffAccount, roleNamesOf } from '../auth/account-roles';

const PUBLIC_FIELDS = {
  id: true, email: true, phone: true, fullName: true, avatarUrl: true,
  locale: true, defaultCurrency: true, isActive: true, isBlocked: true,
  emailVerifiedAt: true, phoneVerifiedAt: true, lastLoginAt: true, createdAt: true,
} satisfies Prisma.UserSelect;

/** Orders that count as a sale (paid, being delivered, or done). */
const SOLD = ['PAID', 'PROCESSING', 'PARTIALLY_COMPLETED', 'COMPLETED'] as const;

/** ما يلزم من الموظف الذي يطلب التعديل. */
type RoleActor = { roles: string[]; permissions: string[] };

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService, private crypto: CryptoService) {}

  async findAll(query: QueryUsersDto) {
    // segments only mean something for customers: staff lists skip the settings read
    const segments = query.role === 'customer' || query.segment ? await readSegmentSettings(this.prisma) : null;
    const now = new Date();
    const where: Prisma.UserWhereInput = {
      ...(query.segment && segments && { AND: [await segmentWhere(this.prisma, query.segment, segments, now)] }),
      deletedAt: null,
      ...(query.isActive !== undefined && { isActive: query.isActive }),
      ...(query.isBlocked !== undefined && { isBlocked: query.isBlocked }),
      ...(query.role && { roles: { some: { role: { name: query.role } } } }),
      ...(query.search && {
        OR: [
          { email: { contains: query.search, mode: 'insensitive' } },
          { fullName: { contains: query.search, mode: 'insensitive' } },
          { phone: { contains: query.search } },
        ],
      }),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        select: {
          ...PUBLIC_FIELDS,
          roles: { select: { role: { select: { id: true, name: true } } } },
          _count: { select: { orders: true } },
        },
        skip: query.skip,
        take: query.limit,
        orderBy: { createdAt: query.order },
      }),
      this.prisma.user.count({ where }),
    ]);

    // what each customer on the page has bought, in the base currency, in one query
    const spent = await this.prisma.order.groupBy({
      by: ['userId'],
      where: { userId: { in: data.map((u) => u.id) }, status: { in: [...SOLD] } },
      _sum: { totalBase: true },
      _count: { _all: true },
      _max: { createdAt: true },
    });
    const byUser = new Map(spent.map((s) => [s.userId, s]));

    return paginate(
      data.map(({ roles, _count, ...u }) => {
        const stats = {
          paidOrders: byUser.get(u.id)?._count._all ?? 0,
          totalSpentBase: byUser.get(u.id)?._sum.totalBase ?? new Prisma.Decimal(0),
          lastOrderAt: byUser.get(u.id)?._max.createdAt ?? null,
        };
        return {
          ...u,
          roles: roles.map((r) => r.role),
          ordersCount: _count.orders,
          ...stats,
          ...(segments && { segments: segmentsOf({ createdAt: u.createdAt, ...stats }, segments, now) }),
        };
      }),
      total,
      query,
    );
  }

  async findOne(id: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: {
        ...PUBLIC_FIELDS,
        roles: { select: { role: { select: { id: true, name: true } } } },
        wallets: { select: { currencyCode: true, balance: true } },
        _count: { select: { orders: true } },
      },
    });
    if (!user) throw new NotFoundException('User not found');

    const { roles, ...rest } = user;
    return { ...rest, roles: roles.map((r) => r.role) };
  }

  /**
   * من يغيّر أدوار الحسابات: المالك (super_admin) أو من يملك roles.manage فقط.
   * ولا يمنح دور super_admin إلا super_admin، ولا يغيّر أحد أدواره هو.
   */
  private async assertMayAssignRoles(roleIds: string[], actorId: string, actor: RoleActor | undefined, targetId?: string) {
    const isOwner = !!actor?.roles.includes('super_admin');
    if (!isOwner && !actor?.permissions.includes('roles.manage')) {
      throw new ForbiddenException({ error: 'ROLES_FORBIDDEN', message: 'Only the owner can change roles' });
    }
    if (targetId && targetId === actorId) {
      throw new ForbiddenException({ error: 'ROLES_FORBIDDEN', message: 'You cannot change your own roles' });
    }
    if (!isOwner && roleIds.length) {
      const granted = await this.prisma.role.findMany({ where: { id: { in: roleIds } }, select: { name: true } });
      if (granted.some((r) => r.name === 'super_admin')) {
        throw new ForbiddenException({ error: 'ROLES_FORBIDDEN', message: 'Only the owner can grant the owner role' });
      }
    }
  }

  async create(dto: CreateUserDto, actorId: string, actor?: RoleActor) {
    const currency = dto.defaultCurrency ?? 'USD';
    // حساب زبون عادي لا يحتاج صلاحية الأدوار؛ أي دور آخر يحتاجها
    if (dto.roleIds?.length) await this.assertMayAssignRoles(dto.roleIds, actorId, actor);
    const roleIds = dto.roleIds?.length
      ? dto.roleIds
      : [(await this.prisma.role.findUniqueOrThrow({ where: { name: 'customer' } })).id];

    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: dto.email.toLowerCase().trim(),
          phone: dto.phone,
          fullName: dto.fullName.trim(),
          passwordHash: await this.crypto.hashPassword(dto.password),
          defaultCurrency: currency,
          roles: { create: roleIds.map((roleId) => ({ roleId })) },
          wallets: { create: { currencyCode: currency } },
        },
        select: PUBLIC_FIELDS,
      });

      await tx.auditLog.create({
        data: { userId: actorId, action: 'users.create', entityType: 'User', entityId: user.id, after: toAuditJson(user) },
      });
      return user;
    });
  }

  /** Self-service profile update — cannot touch roles or status. */
  updateProfile(userId: string, dto: UpdateUserDto) {
    return this.prisma.user.update({
      where: { id: userId },
      data: dto,
      // the customer's own location comes back so the account page can show what was saved
      select: { ...PUBLIC_FIELDS, country: true, city: true },
    });
  }

  async adminUpdate(id: string, dto: AdminUpdateUserDto, actorId: string, actor?: RoleActor) {
    const before = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: { ...PUBLIC_FIELDS, roles: { select: { roleId: true, role: { select: { name: true } } } } },
    });
    if (!before) throw new NotFoundException('User not found');
    // حساب المالك لا يعدّله إلا مالك (لا تعطيله ولا تغيير هاتفه أو بريده)
    if (before.roles.some((r) => r.role.name === 'super_admin') && !actor?.roles.includes('super_admin')) {
      throw new ForbiddenException({ error: 'OWNER_ACCOUNT', message: "Only the owner can edit the owner's account" });
    }

    const { roleIds, ...scalars } = dto;
    if (roleIds) await this.assertMayAssignRoles(roleIds, actorId, actor, id);
    // رقم حساب موظف وسيلة دخوله: من يغيّره إلى رقمه يستلم رموز دخوله، فلا يغيّره إلا
    // المالك، سواء كان الحساب حساب موظف أو يصير كذلك في الطلب نفسه
    const phoneChanges = scalars.phone !== undefined && scalars.phone !== before.phone;
    if (phoneChanges && !isOwnerActor(actor)) {
      const granted = roleIds?.length
        ? (await this.prisma.role.findMany({ where: { id: { in: roleIds } }, select: { name: true } })).map((r) => r.name)
        : [];
      if (isStaffAccount([...roleNamesOf(before.roles), ...granted])) {
        throw new ForbiddenException({ error: 'STAFF_CONTACT_FORBIDDEN', message: 'لا يغيّر رقم حساب موظف إلا المالك.' });
      }
    }

    return this.prisma.$transaction(async (tx) => {
      if (roleIds) {
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.createMany({ data: roleIds.map((roleId) => ({ userId: id, roleId })) });
      }
      // رقم جديد لم يُثبته أحد بعد: لا يبقى «موثّقًا» (يُوثَّق برمز عند أول دخول)
      const data = phoneChanges ? { ...scalars, phoneVerifiedAt: null } : scalars;
      const after = await tx.user.update({ where: { id }, data, select: PUBLIC_FIELDS });
      // رموز أُرسلت إلى الرقم القديم لا تفتح الحساب بعد تغييره
      if (phoneChanges) {
        await tx.verificationToken.updateMany({
          where: { userId: id, consumedAt: null, purpose: { in: ['PHONE_LOGIN', 'PHONE_VERIFY', 'PASSWORD_RESET'] } },
          data: { consumedAt: new Date() },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: actorId, action: 'users.update', entityType: 'User', entityId: id,
          before: toAuditJson(before), after: toAuditJson(after),
        },
      });
      return after;
    });
  }

  async setBlocked(id: string, dto: BlockUserDto, actorId: string) {
    if (id === actorId) throw new ForbiddenException('You cannot block your own account');

    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      include: { roles: { include: { role: true } } },
    });
    if (!user) throw new NotFoundException('User not found');
    if (user.roles.some((r) => r.role.name === 'super_admin')) {
      throw new ForbiddenException('Super admins cannot be blocked');
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: { isBlocked: dto.blocked },
        select: PUBLIC_FIELDS,
      });
      // Blocking must kill live sessions, not just future logins.
      if (dto.blocked) {
        await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: dto.blocked ? 'users.block' : 'users.unblock',
          entityType: 'User', entityId: id,
          after: toAuditJson({ blocked: dto.blocked, reason: dto.reason }),
        },
      });
      return updated;
    });
  }

  async remove(id: string, actorId: string) {
    if (id === actorId) throw new ForbiddenException('You cannot delete your own account');

    const openOrders = await this.prisma.order.count({
      where: { userId: id, status: { in: ['PENDING_PAYMENT', 'PAID', 'PROCESSING'] } },
    });
    if (openOrders > 0) throw new BadRequestException(`User has ${openOrders} open order(s)`);

    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id }, data: { deletedAt: new Date(), isActive: false } }),
      this.prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
      this.prisma.auditLog.create({
        data: { userId: actorId, action: 'users.delete', entityType: 'User', entityId: id },
      }),
    ]);
    return { message: 'User deleted' };
  }
}
