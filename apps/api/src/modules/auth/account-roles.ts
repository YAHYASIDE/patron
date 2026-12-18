import { Prisma } from '@prisma/client';

/**
 * الأدوار التي لا تمنح أي سلطة على المتجر: الزبون والمندوب.
 * أي دور غيرها (موظف، مدير، مالك…) يجعل الحساب «حساب موظف».
 */
export const PLAIN_ROLES = ['customer', 'agent'] as const;

/** هل يحمل الحساب دورًا غير الزبون والمندوب؟ */
export const isStaffAccount = (roleNames: string[]) =>
  roleNames.some((name) => !(PLAIN_ROLES as readonly string[]).includes(name));

/** هل الموظف الذي يطلب هو المالك (super_admin)؟ */
export const isOwnerActor = (actor?: { roles?: string[] } | null) => !!actor?.roles?.includes('super_admin');

/** شرط Prisma: حساب لا يحمل إلا دور الزبون أو المندوب (أو لا دور له). */
export const plainAccountWhere: Prisma.UserWhereInput = {
  roles: { every: { role: { name: { in: [...PLAIN_ROLES] } } } },
};

/** أسماء أدوار حساب من صيغة `roles: { role: { name } }[]`. */
export const roleNamesOf = (roles: { role: { name: string } }[] | undefined) => (roles ?? []).map((r) => r.role.name);
