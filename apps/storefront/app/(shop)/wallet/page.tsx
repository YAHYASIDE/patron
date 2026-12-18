'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { isAuthed, me, shop } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import { money } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { dayTime } from '@/components/my/when';
import TopupForm from '@/components/wallet/TopupForm';
import TopupCard from '@/components/wallet/TopupCard';
import { topups, type Topup, type TopupOptions } from '@/lib/topups';

type Txn = {
  id: string;
  type: string;
  amount: string;
  currency?: string;
  currencyCode?: string;
  balanceAfter?: string;
  description?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  createdAt: string;
};

const TYPES: Record<string, string> = {
  TOPUP: 'شحن الرصيد',
  ORDER_PAYMENT: 'دفع طلب',
  REFUND: 'استرجاع مبلغ',
  ADMIN_ADJUSTMENT: 'تعديل من المتجر',
  CASHBACK: 'مكافأة',
};

/** "+500 أوقية" / "−40 MRU": the sign stays glued to the digits in either direction. */
function signed(amount: number, cur: string) {
  const text = money(Math.abs(amount), cur);
  const cut = text.lastIndexOf(' ');
  const sign = amount > 0 ? '+' : amount < 0 ? '−' : '';
  return (
    <>
      <bdi dir="ltr">
        {sign}
        {text.slice(0, cut)}
      </bdi>{' '}
      {text.slice(cut + 1)}
    </>
  );
}

/** The ledger comes back as a list (or a page of one); either way, the rows. */
async function loadHistory(): Promise<Txn[]> {
  const r = (await me.walletTransactions()) as unknown;
  if (Array.isArray(r)) return r as Txn[];
  const data = (r as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? (data as Txn[]) : [];
}

/** The wallet (#18): balance per currency and the latest movements. */
export default function WalletPage() {
  const router = useRouter();
  const t = useT();
  useEffect(() => {
    if (!isAuthed()) router.replace('/login?next=/wallet');
  }, [router]);

  const balances = useFetch(() => shop.wallet(), []);
  const history = useFetch(loadHistory, []);
  // شحن المحفظة: ما يعرضه المتجر (العملات والحدود والحسابات) وطلبات الزبون
  const [options, setOptions] = useState<TopupOptions | null>(null);
  const [requests, setRequests] = useState<Topup[] | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const reloadTopups = useCallback(() => {
    topups.options().then(setOptions).catch(() => setOptions({ enabled: false }));
    topups
      .list()
      .then((r) => setRequests(r.data))
      .catch(() => setRequests([]));
  }, []);
  useEffect(() => {
    if (isAuthed()) reloadTopups();
  }, [reloadTopups]);
  // طلب أُضيف رصيده: الرصيد والسجل يُقرآن من جديد
  const refreshAll = useCallback(() => {
    reloadTopups();
    balances.reload();
    history.reload();
  }, [reloadTopups, balances, history]);
  const open = (requests ?? []).filter((r) => r.status === 'AWAITING_TRANSFER' || r.status === 'UNDER_REVIEW');
  const closed = (requests ?? []).filter((r) => r.status !== 'AWAITING_TRANSFER' && r.status !== 'UNDER_REVIEW');
  // empty wallets are noise; with no money at all, the empty card says so
  const wallets = (balances.data ?? []).filter((w) => parseFloat(w.balance) !== 0);

  return (
    <div className="mx-auto max-w-[760px] px-4 py-8">
      <h1 className="text-2xl font-extrabold">{t('المحفظة')}</h1>

      <section className="mt-5 grid gap-3 sm:grid-cols-2">
        {balances.loading && <p className="text-sm text-muted">{t('جارٍ التحميل…')}</p>}
        {balances.error && (
          <p className="rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad sm:col-span-2">
            {t('تعذّر تحميل رصيدك الآن.')}
          </p>
        )}
        {!balances.loading && !balances.error && wallets.length === 0 && (
          <div className="surface rounded-2xl p-5 shadow-card sm:col-span-2">
            <div className="text-sm text-muted">{t('الرصيد')}</div>
            <div className="tnum mt-1 text-3xl font-extrabold text-teal">0</div>
            <p className="mt-2 text-sm text-muted">{t('لا يوجد رصيد بعد.')}</p>
          </div>
        )}
        {wallets.map((w) => (
          <div key={w.currencyCode} className="surface rounded-2xl p-5 shadow-card">
            <div className="text-sm text-muted">{t('الرصيد')} · {w.currencyCode}</div>
            <div className="tnum mt-1 break-all text-3xl font-extrabold text-teal">{money(w.balance, w.currencyCode)}</div>
          </div>
        ))}
      </section>
      <p className="mt-3 text-xs text-muted">{t('يُستعمل الرصيد للدفع عند إتمام الطلب حين يكفي المبلغ.')}</p>

      {options?.enabled && (
        <section className="mt-8" aria-labelledby="topup-title">
          <div className="flex items-center justify-between gap-3">
            <h2 id="topup-title" className="text-lg font-extrabold">
              {t('اشحن محفظتك')}
            </h2>
            {!showForm && (
              <button onClick={() => setShowForm(true)} className="btn-brand min-h-10 rounded-xl px-4 text-sm font-bold">
                + {t('طلب شحن جديد')}
              </button>
            )}
          </div>
          <p className="mt-1 text-sm text-muted">
            {t('حوّل المبلغ إلى أحد حساباتنا وأرسل صورة التحويل، ونضيفه إلى رصيدك بعد التأكّد من وصوله.')}
          </p>
          {showForm && (
            <div className="mt-3">
              <TopupForm
                options={options}
                onVerified={reloadTopups}
                onCreated={(created) => {
                  setShowForm(false);
                  setFresh(created.id);
                  setRequests((list) => [created, ...(list ?? []).filter((r) => r.id !== created.id)]);
                  reloadTopups();
                  setTimeout(() => document.getElementById(`topup-${created.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
                }}
              />
              <button onClick={() => setShowForm(false)} className="mt-2 min-h-10 text-sm font-bold text-muted">
                {t('إغلاق')}
              </button>
            </div>
          )}
          {open.length > 0 && (
            <ul className="mt-4 flex flex-col gap-3">
              {open.map((r) => (
                <TopupCard key={r.id} topup={r} onChange={refreshAll} open={r.id === fresh} />
              ))}
            </ul>
          )}
          {closed.length > 0 && (
            <details className="mt-4">
              <summary className="cursor-pointer text-sm font-bold text-teal">{t('طلبات الشحن السابقة ({n})', { n: closed.length })}</summary>
              <ul className="mt-3 flex flex-col gap-3">
                {closed.map((r) => (
                  <TopupCard key={r.id} topup={r} onChange={refreshAll} />
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      <h2 className="mt-8 text-lg font-extrabold">{t('سجلّ الحركات')}</h2>
      {history.loading && <p className="mt-3 text-sm text-muted">{t('جارٍ التحميل…')}</p>}
      {history.error && (
        <p className="mt-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad">
          {t('تعذّر تحميل السجلّ الآن.')}
        </p>
      )}
      {!history.loading && !history.error && (history.data?.length ?? 0) === 0 && (
        <p className="mt-3 rounded-2xl border border-[rgb(var(--line))] p-8 text-center text-sm text-muted">
          {t('لا توجد حركات بعد.')}
        </p>
      )}
      <ul className="surface mt-3 divide-y divide-[rgb(var(--line))] overflow-hidden rounded-2xl shadow-card empty:hidden">
        {history.data?.map((x) => {
          const cur = x.currencyCode ?? x.currency ?? 'USD';
          const amount = parseFloat(x.amount);
          const order = x.referenceType === 'order' && x.referenceId;
          return (
            <li key={x.id} className="flex items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="text-sm font-bold">{t(TYPES[x.type] ?? x.type)}</div>
                {x.description && <div className="break-words text-xs text-muted">{describe(x.description, t)}</div>}
                <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted">
                  <span>{dayTime(x.createdAt)}</span>
                  {order && (
                    <Link href={`/orders/${x.referenceId}`} className="font-semibold text-teal hover:underline">
                      {t('عرض الطلب')}
                    </Link>
                  )}
                </div>
              </div>
              <div className="flex-none text-end">
                <div className={`tnum text-sm font-extrabold ${amount < 0 ? 'text-bad' : 'text-ok'}`}>
                  {signed(amount, cur)}
                </div>
                {x.balanceAfter !== undefined && (
                  <div className="tnum text-[11px] text-muted">
                    {t('الرصيد: {amount}', { amount: money(x.balanceAfter, cur) })}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The shop writes its own ledger lines in English ("Order PTN-…", "Refund for
 * order PTN-…"); the customer reads them in their language. An owner's reason
 * for a manual adjustment is shown as they wrote it.
 */
function describe(text: string, t: (ar: string, vars?: Record<string, string | number>) => string): string {
  const topup = /^Top-up (\S+)$/.exec(text);
  if (topup) return t('شحن المحفظة {n}', { n: topup[1] });
  const refund = /^Refund for order (\S+)$/.exec(text);
  if (refund) return t('استرجاع الطلب {n}', { n: refund[1] });
  const order = /^Order (\S+)$/.exec(text);
  if (order) return t('الطلب {n}', { n: order[1] });
  return text;
}
