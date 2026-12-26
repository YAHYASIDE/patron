import * as bcrypt from 'bcryptjs';
import { CryptoService } from '../../src/common/crypto/crypto.service';

// 32 bytes as hex — required by the constructor for the AES key.
const KEY = 'a'.repeat(64);
const config = { getOrThrow: () => KEY } as any;

describe('CryptoService — password hashing (Argon2id)', () => {
  const crypto = new CryptoService(config);

  it('hashes with Argon2id and verifies the correct password', async () => {
    const hash = await crypto.hashPassword('Str0ngPass!');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await crypto.verifyPassword('Str0ngPass!', hash)).toBe(true);
    expect(await crypto.verifyPassword('WrongPass!', hash)).toBe(false);
  });

  it('still verifies legacy bcrypt hashes (no forced reset on migration)', async () => {
    const legacy = await bcrypt.hash('Str0ngPass!', 10);
    expect(legacy.startsWith('$2')).toBe(true);
    expect(await crypto.verifyPassword('Str0ngPass!', legacy)).toBe(true);
    expect(await crypto.verifyPassword('nope', legacy)).toBe(false);
  });

  it('flags a legacy hash for rehash but not an Argon2id hash', async () => {
    const legacy = await bcrypt.hash('x', 10);
    const modern = await crypto.hashPassword('x');
    expect(crypto.passwordNeedsRehash(legacy)).toBe(true);
    expect(crypto.passwordNeedsRehash(modern)).toBe(false);
  });

  it('fakeVerify always resolves false without throwing (timing normaliser)', async () => {
    await expect(crypto.fakeVerify('anything')).resolves.toBe(false);
  });

  it('returns false for a malformed hash rather than throwing', async () => {
    await expect(crypto.verifyPassword('x', 'not-a-real-hash')).resolves.toBe(false);
  });
});

describe('CryptoService — keyed HMAC for stored codes', () => {
  const crypto = new CryptoService(config);

  it('is deterministic, never the plain SHA-256, and differs per label', () => {
    const a = crypto.hmac('u1:PHONE_LOGIN:482913', 'otp-code');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(crypto.hmac('u1:PHONE_LOGIN:482913', 'otp-code')).toBe(a);
    expect(a).not.toBe(crypto.sha256('u1:PHONE_LOGIN:482913'));
    expect(crypto.hmac('u1:PHONE_LOGIN:482913', 'other')).not.toBe(a);
  });

  it('depends on the server key: a stolen database alone cannot test the million codes', () => {
    const other = new CryptoService({ getOrThrow: () => 'b'.repeat(64) } as any);
    expect(other.hmac('u1:PHONE_LOGIN:482913', 'otp-code')).not.toBe(crypto.hmac('u1:PHONE_LOGIN:482913', 'otp-code'));
  });
});

describe('CryptoService — encryption key rotation', () => {
  const OLD = 'a'.repeat(64);
  const NEW = 'c'.repeat(64);
  const withKeys = (current: string, previous?: string) =>
    new CryptoService({ getOrThrow: () => current, get: () => previous } as any);

  it('reads what the old key wrote once the old key is set as previous, and writes with the new key', () => {
    const before = withKeys(OLD).encrypt('CODE-123');
    const rotated = withKeys(NEW, OLD);
    expect(rotated.open(before)).toEqual({ plain: 'CODE-123', keyIndex: 1 });
    expect(rotated.open(rotated.encrypt('CODE-123'))).toEqual({ plain: 'CODE-123', keyIndex: 0 });
    expect(rotated.previousKeyCount).toBe(1);
  });

  it('without the previous key, old data stays unreadable (GCM refuses the wrong key)', () => {
    const before = withKeys(OLD).encrypt('CODE-123');
    expect(() => withKeys(NEW).decrypt(before)).toThrow();
  });

  it('ignores a previous key equal to the current one or malformed, and accepts several', () => {
    expect(withKeys(NEW, `${NEW}, zz`).previousKeyCount).toBe(0);
    const third = 'd'.repeat(64);
    const c = withKeys(NEW, `${OLD},${third}`);
    expect(c.previousKeyCount).toBe(2);
    expect(c.open(withKeys(third).encrypt('x')).keyIndex).toBe(2);
  });
});
