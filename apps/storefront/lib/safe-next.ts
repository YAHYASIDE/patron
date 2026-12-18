/**
 * Where to go after signing in: only a path inside the shop. Browsers drop
 * tabs and line breaks from URLs, so "/\t/evil.example" becomes
 * "//evil.example" — those characters are removed before the check, and the
 * result must resolve to this very origin.
 * يُعاد الفحص بعد التطبيع أيضًا: "/..//evil.example" و"/./\\evil.example"
 * تصيران "//evil.example" بعد أن يحذف URL مقاطع النقطة، وهذا رابط لموقع آخر.
 */
export function safeNext(asked: string | null): string {
  const clean = (asked ?? '').replace(/[\t\n\r]/g, '');
  if (!/^\/(?![/\\])/.test(clean)) return '/';
  try {
    const url = new URL(clean, 'https://shop.invalid');
    const out = `${url.pathname}${url.search}${url.hash}`;
    return url.origin === 'https://shop.invalid' && /^\/(?![/\\])/.test(out) ? out : '/';
  } catch {
    return '/';
  }
}
