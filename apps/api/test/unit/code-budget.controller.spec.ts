import { Reflector } from '@nestjs/core';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PERMISSIONS_KEY } from '../../src/common/decorators/require-permissions.decorator';
import { CodeBudgetAdminController } from '../../src/modules/auth/auth.controller';
import { ResetCodeBudgetDto } from '../../src/modules/auth/dto/auth.dto';

/** POST /admin/users/:id/code-budget/reset: يعيد فتح رموز حساب حُجب (صلاحية users.write). */
describe('CodeBudgetAdminController', () => {
  const actor = { id: 'staff1', email: null, roles: ['support'], permissions: ['users.write'] };

  it('needs users.write and hands the staff member to the service', async () => {
    const codes = { reopenBudget: jest.fn().mockResolvedValue({ reopened: ['access'] }) };
    const controller = new CodeBudgetAdminController(codes as any);
    expect(new Reflector().get<string[]>(PERMISSIONS_KEY, CodeBudgetAdminController.prototype.reset)).toEqual(['users.write']);
    await expect(controller.reset('u1', { group: 'access' }, actor)).resolves.toEqual({ reopened: ['access'] });
    expect(codes.reopenBudget).toHaveBeenCalledWith('u1', actor, 'access');
    await controller.reset('u1', {}, actor);
    expect(codes.reopenBudget).toHaveBeenLastCalledWith('u1', actor, undefined);
  });

  it('accepts only a known group', async () => {
    const errors = async (body: Record<string, unknown>) =>
      (await validate(plainToInstance(ResetCodeBudgetDto, body), { whitelist: true, forbidNonWhitelisted: true })).map((e) => e.property);
    expect(await errors({})).toEqual([]);
    expect(await errors({ group: 'verify' })).toEqual([]);
    expect(await errors({ group: 'everything' })).toEqual(['group']);
  });
});
