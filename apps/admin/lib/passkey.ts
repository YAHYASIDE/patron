/**
 * البصمة وبصمة الوجه (WebAuthn) بواجهة المتصفح نفسها، دون مكتبة إضافية.
 * الخادم يعطي الخيارات بصيغة JSON (base64url) ويقرأ الرد بالصيغة نفسها، فهنا التحويل فقط.
 * المفتاح الخاص لا يغادر الهاتف، والبصمة نفسها لا تصل إلى الخادم أبدًا.
 */

type Json = Record<string, unknown>;

const toBytes = (b64url: string) => {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

const toB64url = (buf: ArrayBuffer | null) => {
  if (!buf) return undefined;
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** هل يدعم هذا المتصفح البصمة/بصمة الوجه؟ */
export const passkeySupported = () =>
  typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function' && !!navigator.credentials;

type Cred = { id: string; type?: string; transports?: string[] };
const credList = (list: unknown) =>
  ((list as Cred[] | undefined) ?? []).map((c) => ({
    id: toBytes(c.id),
    type: 'public-key' as const,
    transports: c.transports as AuthenticatorTransport[] | undefined,
  }));

/** إضافة بصمة هذا الجهاز: خيارات الخادم ← نافذة الهاتف ← الرد للخادم. */
export async function createPasskey(options: Json) {
  const user = options.user as { id: string; name: string; displayName: string };
  const cred = (await navigator.credentials.create({
    publicKey: {
      ...(options as unknown as PublicKeyCredentialCreationOptions),
      challenge: toBytes(options.challenge as string),
      user: { ...user, id: toBytes(user.id) },
      excludeCredentials: credList(options.excludeCredentials),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('cancelled');
  const r = cred.response as AuthenticatorAttestationResponse;
  return {
    id: cred.id,
    rawId: toB64url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults(),
    response: {
      clientDataJSON: toB64url(r.clientDataJSON),
      attestationObject: toB64url(r.attestationObject),
      transports: typeof r.getTransports === 'function' ? r.getTransports() : [],
    },
  };
}

/** الدخول بالبصمة: الهاتف يعرض البصمات المحفوظة لهذا الموقع، فلا يُكتب شيء. */
export async function getPasskey(options: Json) {
  const cred = (await navigator.credentials.get({
    publicKey: {
      ...(options as unknown as PublicKeyCredentialRequestOptions),
      challenge: toBytes(options.challenge as string),
      allowCredentials: credList(options.allowCredentials),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('cancelled');
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id,
    rawId: toB64url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults(),
    response: {
      clientDataJSON: toB64url(r.clientDataJSON),
      authenticatorData: toB64url(r.authenticatorData),
      signature: toB64url(r.signature),
      userHandle: toB64url(r.userHandle),
    },
  };
}

/** إلغاء المستخدم نافذة البصمة ليس خطأً يُعرض. */
export const passkeyCancelled = (e: unknown) =>
  e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'AbortError' || e.message === 'cancelled');
