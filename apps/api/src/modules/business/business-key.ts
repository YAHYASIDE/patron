import { randomUUID } from 'crypto';
import type { CryptoService } from '../../common/crypto/crypto.service';

/** النواة المقترحة في PATRON-115: لا مسار ولا مفتاح فعلي قبل توصيل الحارس وقاعدة البيانات. */
export const BUSINESS_HMAC_LABEL = 'business-api-key';
export const BUSINESS_SETTING_KEY = 'business.api';
export const BUSINESS_SCOPES = ['catalog:read'] as const;
export type BusinessScope = (typeof BUSINESS_SCOPES)[number];

type KeyCrypto = Pick<CryptoService, 'hmac' | 'timingSafeEquals' | 'randomToken'>;
const KEY_RE = /^pbk_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;

/** 32 بايت عشوائية بصيغة base64url؛ لا فراغات أو لاحقة أو ترميز بديل. */
export function parseKey(raw: string): { keyId: string; secret: string } | null {
  const m = KEY_RE.exec(raw);
  return m && m[0] === raw ? { keyId: m[1], secret: m[2] } : null;
}

/** الواجهة مغلقة افتراضيًا ولا تفتحها قيم truthy غير true. */
export function businessEnabled(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw) && (raw as { enabled?: unknown }).enabled === true;
}

/** بصمة مربوطة بمعرّف المفتاح، حتى لا تصلح بصمة سجل لمعرّف آخر. */
function hashKey(crypto: KeyCrypto, parsed: { keyId: string; secret: string }): string {
  return crypto.hmac(parsed.keyId + ':' + parsed.secret, BUSINESS_HMAC_LABEL);
}

/** داخلي فقط: يعاد المفتاح الخام مرة واحدة؛ تحفظ البصمة والبادئة ولا يحفظ السر. */
export function issueBusinessKey(crypto: KeyCrypto) {
  const keyId = randomUUID();
  const key = 'pbk_' + keyId + '_' + crypto.randomToken(32);
  const parsed = parseKey(key);
  if (!parsed) throw new Error('Invalid generated business key');
  return { keyId, key, prefix: 'pbk_' + keyId.slice(0, 8), keyHash: hashKey(crypto, parsed), isActive: false as const, scopes: [...BUSINESS_SCOPES] };
}

/** تحقّق البصمة فقط؛ الحارس اللاحق مسؤول عن الإبطال والتفعيل والصلاحيات وحدود المعدل. */
export function verifyBusinessKeyHash(crypto: KeyCrypto, raw: string, keyId: string, keyHash: string): boolean {
  const parsed = parseKey(raw);
  if (!parsed || parsed.keyId !== keyId || keyHash.length !== 64 || !/^[0-9a-f]{64}$/.test(keyHash)) return false;
  return crypto.timingSafeEquals(hashKey(crypto, parsed), keyHash);
}
