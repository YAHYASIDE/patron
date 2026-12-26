'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useFetch } from '@/lib/hooks';
import { dateTime, moneyIn, num } from '@/lib/format';
import Notice from '@/components/Notice';
import WalletTopupSettings from '@/components/WalletTopupSettings';
import { STATUS, type TopupRow, type TopupStatus } from '@/lib/topups';

type ListResp = { data: TopupRow[]; total: number; page: number; limit: number; counts: Partial<Record<TopupStatus, number>> };

// قائمة العمل أولًا: ما ينتظر قرار المالك الآن
const TABS: { key: TopupStatus | ''; label: string }[] = [
  { key: 'UNDER_REVIEW', label: 'للمراجعة' },
  { key: 'AWAITING_TRANSFER', label: 'بانتظار التحويل' },
  { key: 'APPROVED', label: 'أُضيفت' },
  { key: 'REJECTED', label: 'مرفوضة' },
  { key: 'CANCELLED', label: 'ملغاة' },
  { key: 'EXPIRED', label: 'منتهية' },
  { key: '', label: 'الكل' },
];

/** طلبات شحن المحافظ بالتحويل اليدوي حسب الحالة، وشروط الشحن. */
export default function WalletTopupsPage() {
  const [view, setView] = useState<'list' | 'settings'>('list');
  const [status, setStatus] = useState<TopupStatus | ''>('UNDER_REVIEW');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(q.trim()), 350);
    return () => clearTimeout(timer);
  }, [q]);
  useEffect(() => setPage(1), [status, search]);

  const qs = new URLSearchParams({ page: String(page), limit: '30' });
  if (status) qs.set('status', status);
  if (search) qs.set('search', search);
  const list = useFetch<ListResp>(view === 'list' ? `/admin/wallet/topups?${qs.toString()}` : null);
  const counts = list.data?.counts ?? {};
  const rows = list.data?.data ?? [];
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.limit)) : 1;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold">شحن المحافظ</h1>
          <p className="mt-1 text-sm text-muted">تحقّق من وصول التحويل إلى حسابك ثم وافق ليُضاف المبلغ إلى محفظة الزبون مرة واحدة.</p>
        </div>
        <div className="surface-2 flex rounded-xl p-1 text-sm font-bold">
          {(['list', 'settings'] as const).map((v) => (
            <button key={v} onClick={() => setView(v)} className={`min-h-10 rounded-lg px-4 ${view === v ? 'bg-teal text-white' : 'text-muted'}`}>
              {v === 'list' ? 'الطلبات' : 'الإعدادات'}
            </button>
          ))}
        </div>
      </div>

      {view === 'settings' ? (
        <WalletTopupSettings />
      ) : (
        <>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="ابحث برقم الطلب أو المرجع أو رقم الزبون أو اسمه"
            className="surface hairline rounded-xl border px-4 py-3 text-[15px] outline-none focus:border-teal"
          />

          <div className="flex gap-2 overflow-x-auto pb-1">
            {TABS.map((tab) => (
              <button
                key={tab.key || 'all'}
                onClick={() => setStatus(tab.key)}
                className={
                  'inline-flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-bold transition ' +
                  (status === tab.key ? 'bg-teal text-white' : 'surface-2 text-muted hover:text-[rgb(var(--text))]')
                }
              >
                {tab.label}
                {tab.key && counts[tab.key] ? <span className="tnum">({counts[tab.key]})</span> : null}
              </button>
            ))}
          </div>

          {list.error && <Notice text={list.error} />}

          <div className="flex flex-col gap-2">
            {list.loading && !list.data && (
              <div className="surface rounded-2xl px-5 py-8 text-center text-sm text-muted shadow-card">جارٍ التحميل…</div>
            )}
            {!list.loading && rows.length === 0 && !list.error && (
              <div className="surface rounded-2xl px-5 py-8 text-center text-sm text-muted shadow-card">لا توجد طلبات هنا.</div>
            )}
            {rows.map((t) => (
              <Link
                key={t.id}
                href={`/wallet-topups/${t.id}`}
                className="surface flex flex-col gap-2 rounded-2xl p-4 text-sm shadow-card transition hover:opacity-80 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="tnum text-base font-extrabold">{moneyIn(t.amount, t.currency)}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${STATUS[t.status].cls}`}>{STATUS[t.status].label}</span>
                    {t.creditedAmount && t.creditedAmount !== t.amount && (
                      <span className="text-xs font-bold text-teal">أُضيف {moneyIn(t.creditedAmount, t.currency)}</span>
                    )}
                  </div>
                  <span className="truncate text-xs text-muted">
                    {t.user?.fullName} · <span dir="ltr">{t.user?.phone ?? ''}</span> · <span dir="ltr">{t.number}</span>
                  </span>
                  <span className="truncate text-xs text-muted">
                    إلى {t.accountMethod}
                    {t.payerPhone && (
                      <>
                        {' '}
                        · من <span dir="ltr">{t.payerPhone}</span>
                      </>
                    )}
                    {typeof t.proofCount === 'number' && ` · ${num(t.proofCount)} إيصال`}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 sm:flex-col sm:items-end">
                  <span className="text-xs text-muted">{dateTime(t.submittedAt ?? t.createdAt)}</span>
                </div>
              </Link>
            ))}
          </div>

          {pages > 1 && (
            <div className="flex items-center justify-center gap-3 text-sm">
              <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="surface-2 min-h-10 rounded-xl px-4 font-bold disabled:opacity-40">
                السابق
              </button>
              <span className="tnum text-muted">
                {page} / {pages}
              </span>
              <button disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="surface-2 min-h-10 rounded-xl px-4 font-bold disabled:opacity-40">
                التالي
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
