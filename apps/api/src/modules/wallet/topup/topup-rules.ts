import { Prisma, WalletTopupStatus } from '@prisma/client';
import { ManualAccount, isUsable } from '../../payments/gateways/manual.gateway';

/** إعداد شحن المحفظة في system_settings، يعدّله المالك من «الإعدادات». */
export const TOPUP_SETTINGS_KEY = 'wallet.topup';

/** المبالغ نصوص (الأرقام العشرية في JSON تفقد الدقة). */
export interface TopupSettings {
  enabled: boolean;
  /** أقل مبلغ لكل عملة؛ عملة بلا حدّين لا تُشحن بها المحفظة. */
  min: Record<string, string>;
  max: Record<string, string>;
  /** طلبات مفتوحة (بانتظار التحويل أو قيد المراجعة) لكل زبون في وقت واحد. */
  maxOpenPerUser: number;
  /** طلب لم يُحوَّل له شيء بعد هذه المدة ينتهي. */
  expireHours: number;
}

/** قيم احتياطية فقط حين لا يوجد إعداد محفوظ؛ المالك يغيّرها من لوحة التحكم. */
export const DEFAULT_TOPUP_SETTINGS: TopupSettings = {
  enabled: true,
  min: { MRU: '100', USD: '5', EUR: '5', XOF: '3000', DZD: '700' },
  max: { MRU: '50000', USD: '500', EUR: '500', XOF: '300000', DZD: '70000' },
  maxOpenPerUser: 3,
  expireHours: 48,
};

const DECIMAL_RE = /^\d{1,10}(\.\d{1,4})?$/;

function amountMap(raw: unknown, fallback: Record<string, string>): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...fallback };
  const out: Record<string, string> = {};
  for (const [rawCode, v] of Object.entries(raw as Record<string, unknown>)) {
    const code = rawCode.trim().toUpperCase();
    const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
    if (/^[A-Z]{3}$/.test(code) && DECIMAL_RE.test(s) && new Prisma.Decimal(s).gt(0)) out[code] = s;
  }
  return out;
}

function intIn(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** يقرأ المحفوظ ويملأ ما نقص بالقيم الاحتياطية. */
export function normalizeTopupSettings(raw: unknown): TopupSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof TopupSettings, unknown>>;
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : DEFAULT_TOPUP_SETTINGS.enabled,
    min: amountMap(r.min, DEFAULT_TOPUP_SETTINGS.min),
    max: amountMap(r.max, DEFAULT_TOPUP_SETTINGS.max),
    maxOpenPerUser: intIn(r.maxOpenPerUser, 1, 20, DEFAULT_TOPUP_SETTINGS.maxOpenPerUser),
    expireHours: intIn(r.expireHours, 1, 720, DEFAULT_TOPUP_SETTINGS.expireHours),
  };
}

export interface AmountProblem {
  error: 'TOPUP_AMOUNT_INVALID' | 'TOPUP_AMOUNT_OUT_OF_RANGE' | 'TOPUP_CURRENCY_UNSUPPORTED';
  message: string;
  min?: string;
  max?: string;
}

/** سبب رفض المبلغ أو null إن كان مقبولًا (داخل الحدّين وبعدد منازل العملة). */
export function amountProblem(amount: Prisma.Decimal, currency: string, decimals: number, s: TopupSettings): AmountProblem | null {
  const min = s.min[currency];
  const max = s.max[currency];
  if (!min || !max) {
    return { error: 'TOPUP_CURRENCY_UNSUPPORTED', message: `The wallet cannot be topped up in ${currency}` };
  }
  if (amount.lte(0) || amount.decimalPlaces() > Math.max(0, decimals)) {
    return { error: 'TOPUP_AMOUNT_INVALID', message: `Enter an amount in ${currency} with at most ${decimals} decimals`, min, max };
  }
  if (amount.lt(min) || amount.gt(max)) {
    return { error: 'TOPUP_AMOUNT_OUT_OF_RANGE', message: `Choose between ${min} and ${max} ${currency}`, min, max };
  }
  return null;
}

/** المناطق كما في المتجر حين لا توجد دولة مفعّلة: كل دولة أخرى تدفع بالدولار. */
const FALLBACK_REGIONS: Record<string, string[]> = {
  MR: ['MRU'],
  ML: ['XOF', 'USD'],
  DZ: ['DZD', 'USD'],
  NE: ['XOF', 'USD'],
  XX: ['USD'],
};
const HOME = 'MR';
const OTHER = 'XX';

export interface TopupMarket {
  /** الدولة التي تُعرض حساباتها (أو XX لكل دولة أخرى). */
  region: string;
  currencies: string[];
}

/**
 * سوق الزبون كما يحسبه المتجر (lib/regions.ts → regionOf): دولته إن كانت مفعّلة، وإلا دولة
 * المتجر الأساسية وعملتها. بلا دول مفعّلة تبقى المناطق القديمة.
 */
export function topupMarket(served: Array<{ code: string; currency: string; currencies: string[] }>, country: string | null): TopupMarket {
  if (served.length) {
    const home = served.find((m) => m.code === HOME) ?? served[0];
    const m = (country && served.find((r) => r.code === country)) || home;
    return { region: m.code, currencies: [...new Set([m.currency, ...m.currencies].map((c) => c.toUpperCase()))] };
  }
  const region = country && FALLBACK_REGIONS[country] ? country : OTHER;
  return { region, currencies: [...FALLBACK_REGIONS[region]] };
}

/** حسابات التحويل التي تُعرض لهذه المنطقة: الفرز نفسه الذي في صفحة الدفع (مفعّل وله رقم). */
export function accountsForRegion(accounts: ManualAccount[], region: string): ManualAccount[] {
  return accounts.filter((a) => isUsable(a) && (!a.countries.length || a.countries.includes(region)));
}

/** الحالات المفتوحة: تُعدّ في سقف الطلبات المفتوحة لكل زبون. */
export const OPEN_STATUSES: WalletTopupStatus[] = ['AWAITING_TRANSFER', 'UNDER_REVIEW'];
/** يُرفع الإيصال فيها فقط. */
export const PROOF_STATUSES: WalletTopupStatus[] = ['AWAITING_TRANSFER', 'UNDER_REVIEW'];
