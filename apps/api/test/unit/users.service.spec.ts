import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { UsersService } from '../../src/modules/users/users.service';
import { Prisma } from '@prisma/client';

describe('UsersService', () => {
  let prisma: any;
  let crypto: any;
  let tx: any;
  let service: UsersService;

  const ACTOR = 'actor-1';
  // المالك وموظف إدارة عادي (يملك users.write فقط)
  const OWNER = { roles: ['super_admin'], permissions: [] as string[] };
  const STAFF = { roles: ['admin'], permissions: ['users.write', 'users.read'] };

  beforeEach(() => {
    tx = {
      user: { create: jest.fn(), update: jest.fn() },
      userRole: { deleteMany: jest.fn().mockResolvedValue({}), createMany: jest.fn().mockResolvedValue({}) },
      refreshToken: { updateMany: jest.fn().mockResolvedValue({}) },
      verificationToken: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma = {
      user: {
        findMany: jest.fn(),
        count: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      role: { findUniqueOrThrow: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      order: { count: jest.fn(), groupBy: jest.fn().mockResolvedValue([]) },
      refreshToken: { updateMany: jest.fn().mockResolvedValue({}) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      // Handles both callback and array forms of $transaction.
      $transaction: jest.fn().mockImplementation((arg: any) =>
        typeof arg === 'function' ? arg(tx) : Promise.all(arg),
      ),
    };
    crypto = { hashPassword: jest.fn().mockResolvedValue('$argon2id$hashed') };
    service = new UsersService(prisma, crypto);
  });

  describe('findAll', () => {
    it('returns a paginated, role-flattened list with no filters', async () => {
      const rows = [
        { id: 'u1', email: 'a@b.c', roles: [{ role: { id: 'r1', name: 'customer' } }], _count: { orders: 3 } },
      ];
      prisma.user.findMany.mockResolvedValue(rows);
      prisma.user.count.mockResolvedValue(1);
      prisma.order.groupBy.mockResolvedValue([
        { userId: 'u1', _sum: { totalBase: new Prisma.Decimal('12.5') }, _count: { _all: 2 }, _max: { createdAt: new Date('2026-10-18') } },
      ]);

      const res = await service.findAll({ skip: 0, limit: 20, page: 1, order: 'desc' } as any);

      expect(res.data).toEqual([{
        id: 'u1', email: 'a@b.c', roles: [{ id: 'r1', name: 'customer' }],
        ordersCount: 3, paidOrders: 2, totalSpentBase: new Prisma.Decimal('12.5'), lastOrderAt: new Date('2026-10-18'),
      }]);
      expect(res.meta).toEqual({ page: 1, limit: 20, total: 1, pages: 1 });
      // Default where only filters soft-deleted rows.
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { deletedAt: null }, skip: 0, take: 20, orderBy: { createdAt: 'desc' } }),
      );
    });

    it('never selects staff-only or referral columns for a profile (GET /users/me)', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'u1', roles: [] });
      await service.findOne('u1');
      const select = prisma.user.findFirst.mock.calls[0][0].select;
      for (const k of ['adminNote', 'tags', 'referredByAgentId', 'referredByAgent', 'agent', 'passwordHash']) {
        expect(select).not.toHaveProperty(k);
      }
    });

    it('adds the segments to a customers list and filters by one', async () => {
      prisma.systemSetting = { findUnique: jest.fn().mockResolvedValue({ value: { vipSpendBase: 10, vipOrders: 0 } }) };
      prisma.user.findMany.mockResolvedValue([{ id: 'u1', createdAt: new Date(), roles: [], _count: { orders: 2 } }]);
      prisma.user.count.mockResolvedValue(1);
      prisma.order.groupBy.mockResolvedValue([
        { userId: 'u1', _sum: { totalBase: new Prisma.Decimal('12.5') }, _count: { _all: 2 }, _max: { createdAt: new Date() } },
      ]);
      const res = await service.findAll({ skip: 0, limit: 20, page: 1, order: 'desc', role: 'customer', segment: 'new' } as any);
      expect((res.data[0] as any).segments).toEqual(['new', 'active', 'vip']);
      expect(prisma.user.findMany.mock.calls[0][0].where.AND[0]).toEqual({ createdAt: { gt: expect.any(Date) } });
    });

    it('builds a compound where clause from every filter', async () => {
      prisma.user.findMany.mockResolvedValue([]);
      prisma.user.count.mockResolvedValue(0);

      await service.findAll({
        skip: 10, limit: 5, page: 3, order: 'asc',
        isActive: true, isBlocked: false, role: 'admin', search: 'jane',
      } as any);

      const where = prisma.user.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({
        deletedAt: null,
        isActive: true,
        isBlocked: false,
        roles: { some: { role: { name: 'admin' } } },
      });
      expect(where.OR).toEqual([
        { email: { contains: 'jane', mode: 'insensitive' } },
        { fullName: { contains: 'jane', mode: 'insensitive' } },
        { phone: { contains: 'jane' } },
      ]);
    });

    it('returns an empty page when nothing matches', async () => {
      prisma.user.findMany.mockResolvedValue([]);
      prisma.user.count.mockResolvedValue(0);

      const res = await service.findAll({ skip: 0, limit: 20, page: 1, order: 'desc' } as any);

      expect(res.data).toEqual([]);
      expect(res.meta.pages).toBe(0);
    });
  });

  describe('findOne', () => {
    it('returns a user with flattened roles', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: 'u1', email: 'a@b.c',
        roles: [{ role: { id: 'r1', name: 'customer' } }],
        wallets: [], _count: { orders: 2 },
      });

      const res = await service.findOne('u1');

      expect(res).toMatchObject({ id: 'u1', roles: [{ id: 'r1', name: 'customer' }], _count: { orders: 2 } });
      expect((res as any).roles).not.toContainEqual(expect.objectContaining({ role: expect.anything() }));
    });

    it('throws NotFound when the user is missing', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(service.findOne('ghost')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('create', () => {
    it('creates the user with explicit roles and audits it', async () => {
      const created = { id: 'new-u', email: 'x@y.z' };
      tx.user.create.mockResolvedValue(created);

      const res = await service.create(
        { email: '  X@Y.Z ', phone: '123', fullName: '  Jane  ', password: 'pw', roleIds: ['r1', 'r2'] } as any,
        ACTOR,
        OWNER,
      );

      expect(res).toBe(created);
      expect(crypto.hashPassword).toHaveBeenCalledWith('pw');
      const data = tx.user.create.mock.calls[0][0].data;
      expect(data.email).toBe('x@y.z');
      expect(data.fullName).toBe('Jane');
      expect(data.defaultCurrency).toBe('USD');
      expect(data.roles.create).toEqual([{ roleId: 'r1' }, { roleId: 'r2' }]);
      expect(data.wallets.create).toEqual({ currencyCode: 'USD' });
      expect(prisma.role.findUniqueOrThrow).not.toHaveBeenCalled();
      expect(tx.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'users.create', entityId: 'new-u' }) }),
      );
    });

    it('falls back to the customer role and honours a custom currency', async () => {
      prisma.role.findUniqueOrThrow.mockResolvedValue({ id: 'customer-role' });
      tx.user.create.mockResolvedValue({ id: 'new-u' });

      await service.create(
        { email: 'a@b.c', fullName: 'Jo', password: 'pw', defaultCurrency: 'EUR' } as any,
        ACTOR,
      );

      expect(prisma.role.findUniqueOrThrow).toHaveBeenCalledWith({ where: { name: 'customer' } });
      const data = tx.user.create.mock.calls[0][0].data;
      expect(data.roles.create).toEqual([{ roleId: 'customer-role' }]);
      expect(data.defaultCurrency).toBe('EUR');
      expect(data.wallets.create).toEqual({ currencyCode: 'EUR' });
    });
  });

  describe('updateProfile', () => {
    it('updates the caller row directly with the given scalars', async () => {
      prisma.user.update.mockResolvedValue({ id: 'u1' });

      await service.updateProfile('u1', { fullName: 'New' } as any);

      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'u1' }, data: { fullName: 'New' } }),
      );
    });
  });

  describe('adminUpdate', () => {
    it('remaps roles, updates scalars, and audits before/after', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'u1', email: 'a@b.c', roles: [{ roleId: 'old', role: { name: 'customer' } }] });
      tx.user.update.mockResolvedValue({ id: 'u1', email: 'a@b.c' });

      const res = await service.adminUpdate('u1', { isActive: false, roleIds: ['r9'] } as any, ACTOR, OWNER);

      expect(res).toEqual({ id: 'u1', email: 'a@b.c' });
      expect(tx.userRole.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
      expect(tx.userRole.createMany).toHaveBeenCalledWith({ data: [{ userId: 'u1', roleId: 'r9' }] });
      // Scalars only — roleIds stripped before the update.
      expect(tx.user.update.mock.calls[0][0].data).toEqual({ isActive: false });
      expect(tx.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'users.update', entityId: 'u1' }) }),
      );
    });

    it('leaves roles untouched when roleIds is omitted', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'u1', roles: [] });
      tx.user.update.mockResolvedValue({ id: 'u1' });

      await service.adminUpdate('u1', { fullName: 'X' } as any, ACTOR);

      expect(tx.userRole.deleteMany).not.toHaveBeenCalled();
      expect(tx.userRole.createMany).not.toHaveBeenCalled();
    });

    describe('roles: only the owner changes them (no self-escalation)', () => {
      const customer = { id: 'u1', roles: [{ roleId: 'c', role: { name: 'customer' } }] };

      it('refuses a staff member with users.write who changes roles, even their own', async () => {
        prisma.user.findFirst.mockResolvedValue({ ...customer, id: ACTOR });
        await expect(service.adminUpdate(ACTOR, { roleIds: ['admin', 'super'] } as any, ACTOR, STAFF)).rejects.toMatchObject({
          response: { error: 'ROLES_FORBIDDEN' },
        });
        prisma.user.findFirst.mockResolvedValue(customer);
        await expect(service.adminUpdate('u1', { roleIds: ['admin'] } as any, ACTOR, STAFF)).rejects.toMatchObject({
          response: { error: 'ROLES_FORBIDDEN' },
        });
        expect(prisma.$transaction).not.toHaveBeenCalled();
      });

      it('refuses granting the owner role to anyone not the owner, even with roles.manage', async () => {
        prisma.user.findFirst.mockResolvedValue(customer);
        prisma.role.findMany.mockResolvedValue([{ name: 'super_admin' }]);
        const manager = { roles: ['admin'], permissions: ['roles.manage'] };
        await expect(service.adminUpdate('u1', { roleIds: ['super'] } as any, ACTOR, manager)).rejects.toMatchObject({
          response: { error: 'ROLES_FORBIDDEN' },
        });
      });

      it("refuses changing one's own roles, even for the owner (no lock-out)", async () => {
        prisma.user.findFirst.mockResolvedValue({ id: ACTOR, roles: [{ roleId: 's', role: { name: 'super_admin' } }] });
        await expect(service.adminUpdate(ACTOR, { roleIds: ['c'] } as any, ACTOR, OWNER)).rejects.toMatchObject({
          response: { error: 'ROLES_FORBIDDEN' },
        });
      });

      it("keeps the owner's account out of staff hands (no disabling, no new phone)", async () => {
        prisma.user.findFirst.mockResolvedValue({ id: 'owner', roles: [{ roleId: 's', role: { name: 'super_admin' } }] });
        await expect(service.adminUpdate('owner', { isActive: false } as any, ACTOR, STAFF)).rejects.toMatchObject({
          response: { error: 'OWNER_ACCOUNT' },
        });
      });

      it('the number of a staff account changes only by the owner (it receives the sign-in codes)', async () => {
        const support = { id: 'u2', phone: '+22222000001', roles: [{ roleId: 's', role: { name: 'support' } }] };
        prisma.user.findFirst.mockResolvedValue(support);
        const manager = { roles: ['admin'], permissions: ['roles.manage', 'users.write'] };
        for (const actor of [STAFF, manager]) {
          await expect(service.adminUpdate('u2', { phone: '+22233000002' } as any, ACTOR, actor)).rejects.toMatchObject({
            response: { error: 'STAFF_CONTACT_FORBIDDEN' },
          });
        }
        expect(prisma.$transaction).not.toHaveBeenCalled();

        // الرقم نفسه ليس تغييرًا
        tx.user.update.mockResolvedValue({ id: 'u2' });
        await service.adminUpdate('u2', { phone: support.phone, fullName: 'S' } as any, ACTOR, STAFF);
        await service.adminUpdate('u2', { phone: '+22233000002' } as any, ACTOR, OWNER);
        expect(tx.user.update).toHaveBeenCalledTimes(2);
      });

      it('nor can a roles.manage member turn a customer into staff and change the number in one request', async () => {
        prisma.user.findFirst.mockResolvedValue({ id: 'u4', phone: '+22222000004', roles: [{ roleId: 'c', role: { name: 'customer' } }] });
        prisma.role.findMany.mockResolvedValue([{ name: 'support' }]);
        const manager = { roles: ['admin'], permissions: ['roles.manage'] };
        await expect(service.adminUpdate('u4', { phone: '+22233000004', roleIds: ['support-role'] } as any, ACTOR, manager))
          .rejects.toMatchObject({ response: { error: 'STAFF_CONTACT_FORBIDDEN' } });
      });

      it('staff with users.write still change the number of a customer or an agent; codes sent to the old number die', async () => {
        prisma.user.findFirst.mockResolvedValue({ id: 'u3', phone: null, roles: [{ roleId: 'c', role: { name: 'customer' } }, { roleId: 'a', role: { name: 'agent' } }] });
        tx.user.update.mockResolvedValue({ id: 'u3' });
        await service.adminUpdate('u3', { phone: '+22233000003' } as any, ACTOR, STAFF);
        // رقم جديد لم يُثبت بعد: يسقط التوثيق
        expect(tx.user.update.mock.calls[0][0].data).toEqual({ phone: '+22233000003', phoneVerifiedAt: null });
        expect(tx.verificationToken.updateMany).toHaveBeenCalledWith({
          where: { userId: 'u3', consumedAt: null, purpose: { in: ['PHONE_LOGIN', 'PHONE_VERIFY', 'PASSWORD_RESET'] } },
          data: { consumedAt: expect.any(Date) },
        });
      });

      it('keeps the verification when the number sent is the same, or no number is sent', async () => {
        prisma.user.findFirst.mockResolvedValue({ id: 'u3', phone: '+22233000003', roles: [{ roleId: 'c', role: { name: 'customer' } }] });
        tx.user.update.mockResolvedValue({ id: 'u3' });
        await service.adminUpdate('u3', { phone: '+22233000003', fullName: 'Same' } as any, ACTOR, STAFF);
        await service.adminUpdate('u3', { fullName: 'Other' } as any, ACTOR, STAFF);
        expect(tx.user.update.mock.calls[0][0].data).toEqual({ phone: '+22233000003', fullName: 'Same' });
        expect(tx.user.update.mock.calls[1][0].data).toEqual({ fullName: 'Other' });        expect(tx.verificationToken.updateMany).not.toHaveBeenCalled();
      });

      it('lets staff create a plain customer but not a staff account', async () => {
        prisma.role.findUniqueOrThrow.mockResolvedValue({ id: 'customer-role' });
        tx.user.create.mockResolvedValue({ id: 'n' });
        await service.create({ email: 'a@b.c', fullName: 'A', password: 'pw' } as any, ACTOR, STAFF);
        await expect(
          service.create({ email: 'a@b.c', fullName: 'A', password: 'pw', roleIds: ['admin'] } as any, ACTOR, STAFF),
        ).rejects.toMatchObject({ response: { error: 'ROLES_FORBIDDEN' } });
      });
    });

    it('throws NotFound for an unknown user', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(service.adminUpdate('ghost', {} as any, ACTOR)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('setBlocked', () => {
    it('rejects blocking your own account', async () => {
      await expect(service.setBlocked(ACTOR, { blocked: true } as any, ACTOR)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
    });

    it('throws NotFound for a missing user', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(service.setBlocked('u2', { blocked: true } as any, ACTOR)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses to block a super_admin', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'u2', roles: [{ role: { name: 'super_admin' } }] });
      await expect(service.setBlocked('u2', { blocked: true } as any, ACTOR)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('blocks a user, revokes live sessions, and audits users.block', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'u2', roles: [{ role: { name: 'customer' } }] });
      tx.user.update.mockResolvedValue({ id: 'u2', isBlocked: true });

      const res = await service.setBlocked('u2', { blocked: true, reason: 'fraud' } as any, ACTOR);

      expect(res).toEqual({ id: 'u2', isBlocked: true });
      expect(tx.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u2', revokedAt: null } }),
      );
      expect(tx.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'users.block' }) }),
      );
    });

    it('unblocking does not revoke sessions and audits users.unblock', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'u2', roles: [] });
      tx.user.update.mockResolvedValue({ id: 'u2', isBlocked: false });

      await service.setBlocked('u2', { blocked: false } as any, ACTOR);

      expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(tx.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'users.unblock' }) }),
      );
    });
  });

  describe('remove', () => {
    it('rejects deleting your own account', async () => {
      await expect(service.remove(ACTOR, ACTOR)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.order.count).not.toHaveBeenCalled();
    });

    it('rejects when the user has open orders', async () => {
      prisma.order.count.mockResolvedValue(3);
      await expect(service.remove('u2', ACTOR)).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('soft-deletes, revokes sessions, audits, and returns a message', async () => {
      prisma.order.count.mockResolvedValue(0);
      prisma.user.update.mockResolvedValue({});

      const res = await service.remove('u2', ACTOR);

      expect(res).toEqual({ message: 'User deleted' });
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'u2' }, data: expect.objectContaining({ isActive: false }) }),
      );
      expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'users.delete', entityId: 'u2' }) }),
      );
    });
  });
});
