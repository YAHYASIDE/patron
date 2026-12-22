import { createHmac, timingSafeEqual } from 'crypto';
import { businessEnabled, issueBusinessKey, parseKey, verifyBusinessKeyHash } from '../../src/modules/business/business-key';

// مفتاح اختبار اصطناعي؛ لا أسرار أو اتصال بقاعدة البيانات.
const fakeCrypto = {
  randomToken: () => 'A'.repeat(43),
  hmac: (value: string, label: string) => createHmac('sha256', 'test-' + label).update(value).digest('hex'),
  timingSafeEquals: (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b)),
};

describe('مفاتيح واجهة الأعمال', () => {
  it('يصدر مفتاحًا غير مفعل وصلاحيته قراءة الكتالوج فقط', () => {
    const issued = issueBusinessKey(fakeCrypto);
    expect(issued.isActive).toBe(false);
    expect(issued.scopes).toEqual(['catalog:read']);
    expect(parseKey(issued.key)?.keyId).toBe(issued.keyId);
    expect(issued.keyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(issued.keyHash).not.toContain('A'.repeat(43));
    expect(verifyBusinessKeyHash(fakeCrypto, issued.key, issued.keyId, issued.keyHash)).toBe(true);
  });

  it('يرفض السر المعدل واللاحقات والفراغات والبصمة أو المعرف غير الصحيح', () => {
    const issued = issueBusinessKey(fakeCrypto);
    const other = issueBusinessKey(fakeCrypto);
    for (const raw of ['', 'pbk_invalid', issued.key + '\n', issued.key + ' ', issued.key.slice(0, -1), issued.key.slice(0, -1) + 'B']) {
      expect(verifyBusinessKeyHash(fakeCrypto, raw, issued.keyId, issued.keyHash)).toBe(false);
    }
    expect(verifyBusinessKeyHash(fakeCrypto, issued.key, other.keyId, issued.keyHash)).toBe(false);
    expect(verifyBusinessKeyHash(fakeCrypto, issued.key, issued.keyId, other.keyHash)).toBe(false);
    expect(verifyBusinessKeyHash(fakeCrypto, issued.key, issued.keyId, 'x'.repeat(64))).toBe(false);
    // حتى السر الاصطناعي نفسه يعطي بصمة مختلفة لمعرف آخر.
    expect(other.keyHash).not.toBe(issued.keyHash);
  });

  it('الواجهة لا تفتح إلا بإعداد enabled === true حرفيًا', () => {
    for (const raw of [undefined, null, {}, true, { enabled: 'true' }, { enabled: 1 }, { enabled: false }, []]) {
      expect(businessEnabled(raw)).toBe(false);
    }
    expect(businessEnabled({ enabled: true })).toBe(true);
  });
});
