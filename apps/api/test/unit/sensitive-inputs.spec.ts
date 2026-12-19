import { isPurged, PURGED_VALUE, scrubSecrets, secretsOf } from '../../src/modules/providers/sensitive-inputs';
import { SensitiveInputsService } from '../../src/modules/providers/sensitive-inputs.service';

describe('sensitive inputs (customer login details)', () => {
  it('scrubs every copy of a secret in nested objects without touching the original', () => {
    const outcome = { status: 'FAILED', errorMessage: 'bad pass hunter22 for a@b.co', raw: { list: ['hunter22'], n: 3 } };
    const out = scrubSecrets(outcome, ['hunter22', 'a@b.co']);
    expect(out).toEqual({ status: 'FAILED', errorMessage: 'bad pass *** for ***', raw: { list: ['***'], n: 3 } });
    expect(outcome.errorMessage).toContain('hunter22');
    expect(scrubSecrets(outcome, [])).toBe(outcome);
  });

  it('collects only live sensitive values (purged and short ones ignored)', () => {
    const decrypt = (v: string) => v.slice(4);
    expect(secretsOf([
      { value: 'enc:secret1', isSensitive: true }, { value: PURGED_VALUE, isSensitive: true }, { value: 'plain', isSensitive: false },
      { value: 'enc:ab', isSensitive: true },
    ], decrypt)).toEqual(['secret1']);
    expect(isPurged(PURGED_VALUE)).toBe(true);
  });

  it('purges terminal, refunded, cancelled and 7-day-old order inputs and finished quotes', async () => {
    const prisma = { $executeRaw: jest.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(1) };
    const svc = new SensitiveInputsService(prisma as any);
    expect(await svc.purge()).toEqual({ orders: 3, quotes: 1 });
    const orderSql = (prisma.$executeRaw.mock.calls[0][0] as string[]).join('?');
    expect(orderSql).toContain(`it.status IN ('DELIVERED', 'REFUNDED', 'CANCELLED')`);
    expect(orderSql).toContain(`o.status IN ('FAILED', 'REFUNDED', 'CANCELLED')`);
    expect(orderSql).toContain('"isSensitive" = true');
    expect(prisma.$executeRaw.mock.calls[0]).toContain(7);
    const quoteSql = (prisma.$executeRaw.mock.calls[1][0] as string[]).join('?');
    expect(quoteSql).toContain(`c.status <> 'ACTIVE'`);
  });

  it('purges one delivered item and never throws', async () => {
    const prisma = { $executeRaw: jest.fn().mockResolvedValueOnce(2).mockRejectedValueOnce(new Error('db down')) };
    const svc = new SensitiveInputsService(prisma as any);
    expect(await svc.purgeItem('item-1')).toBe(2);
    expect(prisma.$executeRaw.mock.calls[0]).toContain(PURGED_VALUE);
    expect(await svc.purgeItem('item-2')).toBe(0);
  });
});
