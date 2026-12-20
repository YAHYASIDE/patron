/** مسار القسائم منفصل عن معرفات GamesDrop العادية، وعن بطاقات التحويل المالي. */
export const VOUCHER_SKU_PREFIX = 'RWMC-';
export const VOUCHER_APPROVAL = 'rewarbleMrApproval';

export function isVoucherSku(sku: unknown): sku is string {
  return typeof sku === 'string' && /^RWMC-[1-9]\d{0,14}$/.test(sku);
}

export function voucherOfferId(sku: string): number {
  return Number(isVoucherSku(sku) ? sku.slice(VOUCHER_SKU_PREFIX.length) : sku);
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
