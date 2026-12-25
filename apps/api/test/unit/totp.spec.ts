import {
  base32Decode, base32Encode, generateBackupCodes, generateTotpSecret, otpauthUrl, totpCode, totpStep, verifyTotp,
} from '../../src/modules/auth/totp';

/** TOTP وفق RFC 6238: متجهات الاختبار الرسمية (الملحق B، SHA-1) وترميز base32 (RFC 4648). */
describe('totp', () => {
  // سر الملحق B لـ SHA-1: النص ASCII "12345678901234567890"
  const rfcSecret = Buffer.from('12345678901234567890', 'ascii');
  const vectors: Array<[number, string]> = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ];

  it.each(vectors)('RFC 6238 vector at T=%i gives %s (8 digits)', (t, expected) => {
    expect(totpCode(rfcSecret, totpStep(t * 1000), 8)).toBe(expected);
  });

  it.each(vectors)('the 6-digit code at T=%i is the last 6 digits of the vector', (t, expected) => {
    expect(totpCode(rfcSecret, totpStep(t * 1000))).toBe(expected.slice(-6));
  });

  it('base32 round-trips and matches RFC 4648 test vectors', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Encode(Buffer.from('f'))).toBe('MY');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    expect(base32Decode('mzxw 6ytb oi======').toString()).toBe('foobar');
    expect(base32Encode(rfcSecret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(() => base32Decode('M1')).toThrow();
  });

  it('a new secret is 20 random bytes in base32 (32 characters)', () => {
    const a = generateTotpSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(a)).toHaveLength(20);
    expect(generateTotpSecret()).not.toBe(a);
  });

  describe('verifyTotp', () => {
    const secret = base32Encode(rfcSecret);
    const now = 1111111111 * 1000;
    const step = totpStep(now);

    it('accepts the current step and returns it', () => {
      expect(verifyTotp(secret, totpCode(rfcSecret, step), now)).toBe(step);
    });

    it('accepts one step either side for clock drift, not two', () => {
      expect(verifyTotp(secret, totpCode(rfcSecret, step - 1), now)).toBe(step - 1);
      expect(verifyTotp(secret, totpCode(rfcSecret, step + 1), now)).toBe(step + 1);
      expect(verifyTotp(secret, totpCode(rfcSecret, step - 2), now)).toBeNull();
      expect(verifyTotp(secret, totpCode(rfcSecret, step + 2), now)).toBeNull();
    });

    it('refuses a wrong code and anything not 6 digits', () => {
      const good = totpCode(rfcSecret, step);
      const wrong = String((Number(good) + 1) % 1_000_000).padStart(6, '0');
      expect(verifyTotp(secret, wrong, now)).toBeNull();
      expect(verifyTotp(secret, '12345', now)).toBeNull();
      expect(verifyTotp(secret, 'abcdef', now)).toBeNull();
    });
  });

  it('builds the otpauth link the authenticator apps open', () => {
    expect(otpauthUrl('owner@shop.mr', 'ABC234')).toBe('otpauth://totp/Patron:owner%40shop.mr?secret=ABC234&issuer=Patron');
    expect(otpauthUrl('+22222123456', 'ABC234')).toBe('otpauth://totp/Patron:%2B22222123456?secret=ABC234&issuer=Patron');
  });

  it('makes 8 distinct backup codes of 10 characters [a-z0-9]', () => {
    const codes = generateBackupCodes();
    expect(codes).toHaveLength(8);
    for (const c of codes) expect(c).toMatch(/^[a-z0-9]{10}$/);
    expect(new Set(codes).size).toBe(8);
  });
});
