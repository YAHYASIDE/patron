import { isPurged, PURGED_VALUE, scrubSecrets, secretsOf, withoutSupplierText } from '../../src/modules/providers/sensitive-inputs';
import { SensitiveInputsService } from '../../src/modules/providers/sensitive-inputs.service';

describe('sensitive inputs (customer login details)', () => {
  it('scrubs every copy of a secret in nested objects without touching the original', () => {
    const outcome = { status: 'FAILED', errorMessage: 'bad pass hunter22 for a@b.co', raw: { list: ['hunter22'], n: 3 } };
    const out = scrubSecrets(outcome, ['hunter22', 'a@b.co']);
    expect(out).toEqual({ status: 'FAILED', errorMessage: 'bad pass *** for ***', raw: { list: ['***'], n: 3 } });
    expect(outcome.errorMessage).toContain('hunter22');
    expect(scrubSecrets(outcome, [])).toBe(outcome);
  });

  it('never touches identifiers, codes or status fields: a PIN inside a time mark, a hex key, an order number or a code stays intact', () => {
    const ref = 'unconfirmed:a3f19c0d7e5b2a4c8d1e~t1797638412345';
    const outcome = {
      status: 'DELIVERED', providerRef: '1797634:gc:q1', retryable: false, errorCode: 'order_not_found',
      results: [{ resultType: 'code', value: 'CODE-7976-0d7e' }],
      raw: { order_id: ref, txn_id: '976431', transactionId: 976431, key: 'a3f19c0d7e5b', title: 'Patron a3f19c0d7e5b', status: 'LIVE-ok',
        note: 'login 7976 and 0D7E5B refused', nested: { message: 'pin=7976', reference: '7976' } },
    };
    const out = scrubSecrets(outcome, ['7976', '0d7e5b', 'live', 'not']);
    expect(out.providerRef).toBe('1797634:gc:q1');
    expect(out.results).toEqual([{ resultType: 'code', value: 'CODE-7976-0d7e' }]);
    expect(out.status).toBe('DELIVERED');
    expect(out.errorCode).toBe('order_not_found');
    expect(out.raw).toMatchObject({ order_id: ref, txn_id: '976431', transactionId: 976431, key: 'a3f19c0d7e5b', title: 'Patron a3f19c0d7e5b', status: 'LIVE-ok' });
    // النص الحر وحده يُمحى، بلا اعتبار لحالة الأحرف
    expect(out.raw.note).toBe('login *** and *** refused');
    expect(out.raw.nested).toEqual({ message: 'pin=***', reference: '7976' });
  });

  it('matches the value trimmed, in any case, and in its JSON-escaped and URL-encoded forms', () => {
    const secret = 'P@ss "w0rd"/é';
    const decrypt = (v: string) => v;
    const [s] = secretsOf([{ value: `  ${secret}  `, isSensitive: true }], decrypt);
    expect(s).toBe(secret);
    const out = scrubSecrets({
      errorMessage: `bad ${secret.toUpperCase()}`,
      raw: { body: JSON.stringify({ password: secret }), url: `https://x.test/?p=${encodeURIComponent(secret)}` },
    }, [s]);
    expect(JSON.stringify(out)).not.toMatch(/w0rd/i);
    expect(out.errorMessage).toBe('bad ***');
  });

  it('without the login values, the supplier free text is not kept: identifiers, codes and logic fields stay, errorMessage is fixed', () => {
    const out = withoutSupplierText({
      status: 'FAILED' as const, errorCode: 'bad_login', errorMessage: 'login hunter22 refused', retryable: false,
      raw: { order_id: 'ord-9', status: 'failed', unitPrice: 0.4, lookupFailed: true, needsStaff: 'راجع المورّد', note: 'hunter22', body: { echo: 'hunter22' } },
    });
    expect(out).toEqual({
      status: 'FAILED', errorCode: 'bad_login', retryable: false, errorMessage: 'نص المورّد محجوب: بيانات الدخول مُحيت (bad_login)',
      raw: { order_id: 'ord-9', status: 'failed', unitPrice: 0.4, lookupFailed: true, needsStaff: 'راجع المورّد' },
    });
    const delivered = withoutSupplierText({ status: 'DELIVERED' as const, providerRef: 'r', results: [{ resultType: 'code', value: 'C-1' }], raw: { order_id: 'r', msg: 'x' } });
    expect(delivered).toEqual({ status: 'DELIVERED', providerRef: 'r', results: [{ resultType: 'code', value: 'C-1' }], raw: { order_id: 'r' } });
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
    // بند له طلب مفتوح عند المورّد: تبقى بياناته (ليمحوها المسوّي من الردود) حتى مهلتها القصوى
    expect(orderSql).toContain('NOT EXISTS (SELECT 1 FROM provider_calls pc WHERE pc."orderItemId" = it.id AND pc."openOrder" = true)');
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
