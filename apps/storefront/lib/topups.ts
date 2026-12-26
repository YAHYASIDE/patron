'use client';

import { ApiError, request } from './api';
import { tNow } from './i18n';
import { postWithKey } from './usdt';
import type { ManualAccount } from './types';

// ─────────────── شكل الردود (كما يرسلها الخادم) ───────────────

export type TopupStatus = 'AWAITING_TRANSFER' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';

export type TopupOptions =
  | { enabled: false }
  | {
      enabled: true;
      region: string;
      phoneVerified: boolean;
      currencies: { code: string; decimals: number; min: string; max: string }[];
      accounts: ManualAccount[];
      note: string | null;
      maxOpenPerUser: number;
      openCount: number;
      expireHours: number;
    };

export type Topup = {
  id: string;
  number: string;
  status: TopupStatus;
  currency: string;
  amount: string;
  creditedAmount: string | null;
  account: { key: string; method: string; name: string | null; number: string };
  payerPhone: string | null;
  reference: string | null;
  proofCount: number;
  lastProofAt: string | null;
  rejectReason: string | null;
  expiresAt: string | null;
  createdAt: string;
  submittedAt: string | null;
  reviewedAt: string | null;
  closedAt: string | null;
};

// ─────────────── العميل ───────────────

export const topups = {
  options() {
    return request<TopupOptions>('/wallet/topups/options', { auth: true });
  },
  /** المفتاح يبقى في الصفحة حتى يُنشأ الطلب: إعادة المحاولة بعد انقطاع تعيد الطلب نفسه. */
  create(body: { currency: string; amount: string; accountKey: string }, key: string) {
    return postWithKey<Topup>('/wallet/topups', body, key);
  },
  list() {
    return request<{ data: Topup[]; total: number }>('/wallet/topups?limit=20', { auth: true });
  },
  uploadProof(id: string, image: Blob) {
    const body = new FormData();
    body.append('file', image, 'receipt.jpg');
    return request<{ proofId: string }>(`/wallet/topups/${encodeURIComponent(id)}/proof`, { method: 'POST', body, auth: true });
  },
  submit(id: string, body: { payerPhone: string; reference?: string }) {
    return request<Topup>(`/wallet/topups/${encodeURIComponent(id)}/submit`, { method: 'POST', body, auth: true });
  },
  cancel(id: string) {
    return request<Topup>(`/wallet/topups/${encodeURIComponent(id)}/cancel`, { method: 'POST', auth: true });
  },
};

// ─────────────── رموز الأخطاء بلغة الزبون ───────────────

const ERRORS: Record<string, string> = {
  TOPUP_DISABLED: 'شحن المحفظة غير متاح حاليًا.',
  PHONE_NOT_VERIFIED: 'أكّد رقم واتساب أولًا.',
  CURRENCY_NOT_OFFERED: 'لا يمكن شحن المحفظة بهذه العملة في بلدك.',
  TOPUP_CURRENCY_UNSUPPORTED: 'لا يمكن شحن المحفظة بهذه العملة في بلدك.',
  TOPUP_AMOUNT_INVALID: 'اكتب مبلغًا صحيحًا.',
  TOPUP_AMOUNT_OUT_OF_RANGE: 'المبلغ خارج الحدود المسموح بها.',
  TOPUP_ACCOUNT_UNAVAILABLE: 'اختر إحدى وسائل التحويل المعروضة.',
  TOPUP_LIMIT_REACHED: 'لديك طلبات شحن مفتوحة. أكملها أو ألغها قبل طلب جديد.',
  TOPUP_NOT_FOUND: 'طلب الشحن غير موجود.',
  TOPUP_INVALID_STATUS: 'لا يمكن ذلك في حالة الطلب الحالية. حدّث الصفحة.',
  PROOF_REQUIRED: 'أرفق صورة التحويل.',
  PROOF_LIMIT_REACHED: 'بلغتَ الحد الأقصى لإيصالات هذا التحويل (10). تواصل معنا إن احتجت إلى إرسال إيصال آخر.',
};

export function topupError(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.code && ERRORS[err.code]) return tNow(ERRORS[err.code]);
    if (err.status === 429) return tNow('محاولات كثيرة. انتظر دقيقة ثم أعد المحاولة.');
    if (err.status === 0) return err.message;
    return fallback;
  }
  return fallback;
}

/** حالة الطلب كما يفهمها الزبون. */
export const TOPUP_STATUS: Record<TopupStatus, { t: string; c: string }> = {
  AWAITING_TRANSFER: { t: 'بانتظار التحويل', c: 'bg-warn/12 text-warn' },
  UNDER_REVIEW: { t: 'نراجع تحويلك', c: 'bg-teal/12 text-teal' },
  APPROVED: { t: 'أُضيف إلى رصيدك', c: 'bg-ok/12 text-ok' },
  REJECTED: { t: 'مرفوض', c: 'bg-bad/12 text-bad' },
  CANCELLED: { t: 'ملغي', c: 'bg-ink-400/15 text-muted' },
  EXPIRED: { t: 'انتهت المهلة', c: 'bg-ink-400/15 text-muted' },
};
