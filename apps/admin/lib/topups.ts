/** أشكال وتسميات مشتركة بين صفحات «شحن المحافظ» في لوحة التحكم. */
import { ApiError } from './api';

export type TopupStatus = 'AWAITING_TRANSFER' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';

export type TopupRow = {
  id: string;
  number: string;
  status: TopupStatus;
  currency: string;
  amount: string;
  creditedAmount: string | null;
  accountKey: string;
  accountMethod: string;
  accountName: string | null;
  accountNumber: string;
  payerPhone: string | null;
  reference: string | null;
  reviewNote: string | null;
  rejectReason: string | null;
  reviewedAt: string | null;
  submittedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  proofCount?: number;
  user?: { id: string; fullName: string; phone: string | null; email?: string | null; phoneVerifiedAt?: string | null; createdAt?: string };
};

export type TopupDetail = TopupRow & {
  reviewedBy: { id: string; fullName: string } | null;
  walletTransaction: { id: string; amount: string; balanceAfter: string; createdAt: string } | null;
  proofs: { id: string; createdAt: string; size: number; mime: string }[];
  approvedBefore: number;
};

export type TopupSettings = {
  enabled: boolean;
  min: Record<string, string>;
  max: Record<string, string>;
  maxOpenPerUser: number;
  expireHours: number;
};

export const STATUS: Record<TopupStatus, { label: string; cls: string }> = {
  AWAITING_TRANSFER: { label: 'بانتظار التحويل', cls: 'bg-warn/12 text-warn' },
  UNDER_REVIEW: { label: 'للمراجعة', cls: 'bg-warn/15 text-warn' },
  APPROVED: { label: 'أُضيف إلى المحفظة', cls: 'bg-ok/12 text-ok' },
  REJECTED: { label: 'مرفوض', cls: 'bg-bad/12 text-bad' },
  CANCELLED: { label: 'ألغاه الزبون', cls: 'surface-2 text-muted' },
  EXPIRED: { label: 'انتهت مهلته', cls: 'surface-2 text-muted' },
};

/** «41,5» و«٤١٫٥» تُقرأ 41.5. */
export const latin = (s: string) =>
  s
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[٫,]/g, '.')
    .trim();

/** رسائل الخادم المعروفة بالعربية، وغيرها كما جاءت. */
export function errText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'تعذّر تنفيذ العملية';
  const m = e.message;
  let r: RegExpMatchArray | null;
  if ((r = m.match(/cannot exceed (\S+) (\S+)/))) return `المبلغ المضاف لا يتجاوز ${r[1]} ${r[2]} (الحد الأعلى في الإعدادات).`;
  if (/Write why/.test(m)) return 'اكتب سبب اختلاف المبلغ المضاف عن المبلغ المطلوب.';
  if (/positive amount/.test(m)) return 'أدخل مبلغًا أكبر من صفر بعدد المنازل العشرية لعملة الطلب.';
  if (/is \w+ and cannot/.test(m)) return 'حالة الطلب لا تسمح بهذا الإجراء الآن.';
  if ((r = m.match(/Set both the minimum and the maximum for (\w+)/))) return `ضع الحد الأدنى والحد الأعلى معًا لعملة ${r[1]}.`;
  if ((r = m.match(/The maximum for (\w+) must be at least/))) return `الحد الأعلى لعملة ${r[1]} يجب ألا يقل عن حدها الأدنى.`;
  if ((r = m.match(/The (min|max) for (\w+) must be a positive/))) return `${r[1] === 'min' ? 'الحد الأدنى' : 'الحد الأعلى'} لعملة ${r[2]} يجب أن يكون رقمًا موجبًا.`;
  if ((r = m.match(/Unknown currency: (.+)/))) return `عملة غير معروفة: ${r[1]}`;
  if (/not found/i.test(m)) return 'الطلب غير موجود.';
  return m;
}
