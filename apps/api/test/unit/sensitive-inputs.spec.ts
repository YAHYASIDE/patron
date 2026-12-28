import { isPurged, requiresSecretLogin, topupWithoutAccount, PURGED_VALUE, safeToken, scrubSecrets, secretsOf, withoutSupplierText } from '../../src/modules/providers/sensitive-inputs';
import { SensitiveInputsService } from '../../src/modules/providers/sensitive-inputs.service';

describe('sensitive inputs (customer login details)', () => {
  it('scrubs every copy of a secret in nested objects without touching the original', () => {
    const outcome = { status: 'FAILED', errorMessage: 'bad pass hunter22 for a@b.co', raw: { list: ['hunter22'], n: 3 } };
    const out = scrubSecrets(outcome, ['hunter22', 'a@b.co']);
    expect(out).toEqual({ status: 'FAILED', errorMessage: 'bad pass *** for ***', raw: { list: ['***'], n: 3 } });
    expect(outcome.errorMessage).toContain('hunter22');
    expect(scrubSecrets(outcome, [])).toBe(outcome);
  });

  it('keeps by path, not by name: raw top-level identifiers, the reference, status fields and codes stay intact', () => {
    // قيم وهمية تُبنى وقت التشغيل (لا قيمة تشبه مفتاحًا في الشيفرة)
    const hex = ['a3f1', '9c0d7e5b', '2a4c8d1e'].join('');
    const ref = `unconfirmed:${hex}~t1797638412345`;
    const outcome = {
      status: 'DELIVERED', providerRef: '1797634:gc:q1', retryable: false, errorCode: 'order_not_found',
      results: [{ resultType: 'code', value: 'CODE-7976-0d7e' }, { resultType: 'serial', value: 'SN-7976' }],
      raw: { order_id: ref, txn_id: '976431', transactionId: 976431, idempotency_key: hex, note: 'login 7976 and 0D7E5B refused' },
    };
    const out = scrubSecrets(outcome, ['7976', '0d7e5b', 'deliver', 'not', 'cod']);
    expect(out.providerRef).toBe('1797634:gc:q1');
    expect(out.results).toEqual([{ resultType: 'code', value: 'CODE-7976-0d7e' }, { resultType: 'serial', value: 'SN-7976' }]);
    expect(out.status).toBe('DELIVERED');
    expect(out.errorCode).toBe('order_not_found');
    expect(out.raw).toEqual({ order_id: ref, txn_id: '976431', transactionId: 976431, idempotency_key: hex, note: 'login *** and *** refused' });
  });

  it('scrubs supplier free text wherever it sits, whatever the field name: title, reference, status, nested errors, message and receipt results', () => {
    const login = ['Hunter', '2Pass'].join('');
    const mail = 'user@mail.com';
    const outcome = {
      status: 'FAILED', errorCode: 'http_401', errorMessage: `401 for ${mail}`, retryable: false,
      results: [{ resultType: 'message', value: `logged in with ${login}` }, { resultType: 'receipt', value: `ok ${login}` }],
      raw: {
        title: `Invalid credentials for ${mail}`, reference: `ref ${login}`, status: `bad ${login}`, id: login, kind: login,
        body: { type: 'about:blank', title: `Invalid credentials for ${mail}`, errors: [{ title: `bad login ${mail}` }], reference: login },
      },
    };
    const out = scrubSecrets(outcome, [login, mail]);
    expect(JSON.stringify(out)).not.toContain(login);
    expect(JSON.stringify(out)).not.toContain(mail);
    expect(out.raw.title).toBe('Invalid credentials for ***');
    expect(out.raw.body.errors).toEqual([{ title: 'bad login ***' }]);
    expect(out.results).toEqual([{ resultType: 'message', value: 'logged in with ***' }, { resultType: 'receipt', value: 'ok ***' }]);
    // حالة المورّد نص حر لا رمز: تُستبدل
    expect(out.raw.status).toBe('unknown');
  });

  it('supplier codes reach the logs only as codes: free text becomes supplier_error / unknown; logic codes pass as they are', () => {
    const login = ['Hunter', '2Pass'].join('');
    const free = scrubSecrets({ status: 'FAILED', errorCode: `wrong password ${login}`, errorMessage: 'x', retryable: false, raw: { status: 'no such user!' } }, [login]);
    expect(free.errorCode).toBe('supplier_error');
    expect(free.raw.status).toBe('unknown');
    for (const code of ['order_not_found', 'http_409', 'transport_error', 'supplier_refunded', 'INSUFFICIENT_BALANCE']) {
      expect(scrubSecrets({ status: 'FAILED', errorCode: code, errorMessage: 'x', retryable: true }, [login]).errorCode).toBe(code);
      expect(safeToken(code, 'supplier_error')).toBe(code);
    }
    // النص المحجوب لا يحمل إلا الرمز بعد فحصه
    const withheld = withoutSupplierText({ status: 'FAILED', errorCode: `bad ${login}`, errorMessage: login, raw: { status: `bad ${login}`, kind: 'gift card!' } });
    expect(withheld.errorMessage).toBe('نص المورّد محجوب: بيانات الدخول مُحيت (supplier_error)');
    expect(withheld.raw).toEqual({ status: 'unknown', kind: 'unknown' });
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

describe('requiresSecretLogin (owner rule: no product that asks for a password or a login code)', () => {
  const field = (over: Record<string, unknown>) => ({ key: 'player_id', labelAr: 'معرّف اللاعب', labelEn: 'Player ID', type: 'text', required: true, sensitive: false, ...over });

  it('a password field (by type, key or label) or a login code makes the product unsellable', () => {
    expect(requiresSecretLogin([field({}), field({ key: 'pw', type: 'password', sensitive: true })])).toBe(true);
    expect(requiresSecretLogin([field({ key: 'account_password', type: 'text' })])).toBe(true);
    expect(requiresSecretLogin([field({ key: 'otp' })])).toBe(true);
    expect(requiresSecretLogin([field({ key: 'login_otp' })])).toBe(true);
    expect(requiresSecretLogin([field({ key: 'f1', labelEn: 'Login code' })])).toBe(true);
    expect(requiresSecretLogin([field({ key: 'f2', labelEn: 'Verification code' })])).toBe(true);
    expect(requiresSecretLogin([field({ key: 'f3', labelAr: 'رمز التحقق' })])).toBe(true);
    expect(requiresSecretLogin([field({ key: 'f4', labelAr: 'كلمة المرور' })])).toBe(true);
  });

  it('a server id marked sensitive, an e-mail, ids and look-alike words are not passwords', () => {
    expect(requiresSecretLogin([field({}), field({ key: 'server_id', labelAr: 'رقم الخادم', labelEn: 'Server ID', sensitive: true })])).toBe(false);
    expect(requiresSecretLogin([field({ key: 'email', type: 'email', sensitive: true })])).toBe(false);
    expect(requiresSecretLogin([field({ key: 'network', type: 'select', options: [{ value: 'redotpay_uid' }] }), field({ key: 'redotpay_uid' })])).toBe(false);
    expect(requiresSecretLogin([field({ key: 'passport_no', labelEn: 'Passport number' })])).toBe(false);
    expect(requiresSecretLogin(null)).toBe(false);
    expect(requiresSecretLogin({ key: 'password' })).toBe(false);
    expect(requiresSecretLogin([null, 'password', 3])).toBe(false);
  });
});

describe('topupWithoutAccount', () => {
  it('blocks a direct top-up with no account field, and nothing else', () => {
    expect(topupWithoutAccount({ sku: 'BF-TU-1', game: { inputSchema: [] } })).toBe(true);
    expect(topupWithoutAccount({ sku: 'BF-TU-1', game: null })).toBe(true);
    expect(topupWithoutAccount({ sku: 'BF-TU-1', game: { inputSchema: [{ key: 'player_id' }] } })).toBe(false);
    // البطاقات والمفاتيح تُسلَّم رمزًا بلا حقول
    expect(topupWithoutAccount({ sku: 'KEY-STEAM-1', game: { inputSchema: [] } })).toBe(false);
    expect(topupWithoutAccount({ sku: 'GD-10', game: null })).toBe(false);
  });
});
