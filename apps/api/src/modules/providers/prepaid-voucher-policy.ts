/** مسار القسائم منفصل عن معرفات GamesDrop العادية، وعن بطاقات التحويل المالي. */
export const VOUCHER_SKU_PREFIX = 'RWMC-';
export const VOUCHER_APPROVAL = 'rewarbleMrApproval';

// حتى SKU قديم أو تالف لا يُعامل كمنتج GamesDrop عادي.
export function isVoucherSku(sku: unknown): sku is string {
  return typeof sku === 'string' && sku.startsWith(VOUCHER_SKU_PREFIX);
}
export function voucherIdentity(sku: string) {
  const m = /^RWMC-([1-9]\d{0,14})-(USD|EUR)-([1-9]\d{0,5}(?:\.\d{1,2})?)$/.exec(sku);
  return m ? { id: Number(m[1]), currency: m[2], face: Number(m[3]) } : null;
}
export function voucherOfferId(sku: string): number {
  return isVoucherSku(sku) ? voucherIdentity(sku)?.id ?? NaN : Number(sku);
}
export function makeVoucherSku(id: string, currency: string, face: number): string {
  return VOUCHER_SKU_PREFIX + id + '-' + currency + '-' + face;
}

/** تطابق الهوية والمبلغ والعملة من المصدر الحي وليس تكلفة الشراء وحدها. */
export function matchesVoucherCatalog(sku: string, offer: { sku: string; productName: string; offerName: string; region?: string;
  countryCompatibility?: string; inStock: boolean; needsPlayerId: boolean; needsServer: boolean }): boolean {
  const v = voucherIdentity(sku);
  if (!v || v.id === 999 || offer.sku !== String(v.id) || !offer.inStock || offer.needsPlayerId || offer.needsServer
    || offer.countryCompatibility !== 'allowed' || !/^Rewarble MasterCard GLB$/i.test(offer.productName) || !/^Global$/i.test(offer.region ?? '')) return false;
  const symbol = v.currency === 'USD' ? '$' : '€';
  return [String(v.face), v.face.toFixed(2)].some(n => offer.offerName.toLowerCase() === ('Rewarble MasterCard ' + symbol + n + ' Gift Card').toLowerCase());
}

/** تسجيل إذن التوزيع وأهلية البلد ليس مجرد موافقة على نشر الكود. */
export function voucherApproved(config: Record<string, unknown> | undefined): boolean {
  const a = config?.[VOUCHER_APPROVAL];
  if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
  const r = a as Record<string, unknown>;
  return (config?.countryCode ?? 'MR') === 'MR' && r.country === 'MR'
    && typeof r.merchantReference === 'string' && r.merchantReference.trim().length >= 8
    && typeof r.issuerReference === 'string' && r.issuerReference.trim().length >= 8;
}
