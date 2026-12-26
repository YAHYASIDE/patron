import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'crypto';

/**
 * رموز TOTP وفق RFC 6238 (فوق HOTP في RFC 4226) دون مكتبة خارجية: HMAC-SHA1، خطوة كل
 * 30 ثانية، 6 أرقام، وتُقبل الخطوة السابقة واللاحقة (±1) لفرق الساعة بين الهاتف والخادم.
 * السر 20 بايت عشوائيًا بترميز base32 (RFC 4648، دون حشو) كما تقرؤه تطبيقات المصادقة.
 */

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_WINDOW = 1;
const SECRET_BYTES = 20;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  // المسافات والحشو والأحرف الصغيرة مقبولة: بعض التطبيقات تعرض السر مقسّمًا
  const clean = text.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32 secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** سر جديد: 20 بايت عشوائيًا بترميز base32. */
export const generateTotpSecret = () => base32Encode(randomBytes(SECRET_BYTES));

/** رقم الخطوة (كل 30 ثانية منذ 1970) للحظة `nowMs`. */
export const totpStep = (nowMs: number = Date.now()) => Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);

/** رمز HOTP للخطوة `step` (RFC 4226 §5.3: الاقتطاع الديناميكي). */
export function totpCode(secret: Buffer, step: number, digits: number = TOTP_DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/**
 * يتحقق من رمز من 6 أرقام بالسر (base32) ويعيد الخطوة التي طابقها، أو `null`.
 * الخطوة المعادة يخزّنها المستدعي (`twoFaLastStep`) فلا يُقبل الرمز نفسه مرتين.
 */
export function verifyTotp(secretBase32: string, code: string, nowMs: number = Date.now(), window: number = TOTP_WINDOW): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretBase32);
  const current = totpStep(nowMs);
  let matched: number | null = null;
  // تُفحص كل الخطوات في النافذة دائمًا: زمن الرد لا يكشف أي خطوة طابقت
  for (let step = current - window; step <= current + window; step++) {
    if (timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code)) && matched === null) matched = step;
  }
  return matched;
}

/** رابط `otpauth://` الذي يفتح تطبيق المصادقة مباشرة (أو يُرسم رمز QR منه). */
export function otpauthUrl(label: string, secretBase32: string, issuer = 'Patron'): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}`
    + `?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}`;
}

export const BACKUP_CODE_COUNT = 8;
const BACKUP_CODE_LENGTH = 10;
const BACKUP_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** رموز احتياطية جديدة: 8 رموز، كل رمز 10 أحرف من [a-z0-9] باختيار عشوائي متساوي الاحتمال. */
export function generateBackupCodes(count = BACKUP_CODE_COUNT): string[] {
  return Array.from({ length: count }, () =>
    Array.from({ length: BACKUP_CODE_LENGTH }, () => BACKUP_ALPHABET[randomInt(BACKUP_ALPHABET.length)]).join(''));
}

export const isBackupCodeShape = (code: string) => /^[a-z0-9]{10}$/.test(code);
