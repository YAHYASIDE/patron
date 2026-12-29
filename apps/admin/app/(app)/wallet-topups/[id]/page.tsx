'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import { dateTime, moneyIn, num } from '@/lib/format';
import CopyButton from '@/components/CopyButton';
import Notice from '@/components/Notice';
import { STATUS, errText, latin, type TopupDetail } from '@/lib/topups';

const input = 'surface-2 hairline w-full min-w-0 rounded-xl border px-3.5 py-2.5 text-[15px] outline-none focus:border-teal';

/**
 * طلب شحن واحد: من طلب وكم، إلى أي حساب حوّل، كل الإيصالات (الأحدث هو الحالي)، ثم القرار:
 * إضافة المبلغ إلى المحفظة (مرة واحدة، وبمبلغ آخر مع سبب مكتوب) أو الرفض بسبب يراه الزبون.
 */
export default function WalletTopupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const res = useFetch<TopupDetail>(`/admin/wallet/topups/${id}`);
  const [t, setT] = useState<TopupDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(null);
  const [other, setOther] = useState(false);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState(false);

  useEffect(() => {
    if (res.data) setT(res.data);
  }, [res.data]);

  if (res.error && !t) return <Notice text={res.error} />;
  if (!t) return <div className="surface min-h-40 rounded-2xl p-5 text-sm text-muted shadow-card">جارٍ التحميل…</div>;

  async function act(path: 'approve' | 'reject', body: unknown, done: string) {
    setBusy(true);
    setMsg(null);
    try {
      setT(await api.post<TopupDetail>(`/admin/wallet/topups/${id}/${path}`, body));
      setMsg({ text: done, tone: 'ok' });
      setRejecting(false);
      setOther(false);
      setReason('');
    } catch (e) {
      setMsg({ text: errText(e), tone: 'bad' });
      res.reload();
    } finally {
      setBusy(false);
    }
  }

  const s = t.status;
  const credit = other && amount ? latin(amount) : t.amount;
  const differs = other && !!amount && latin(amount) !== t.amount;
  const canReject = s === 'UNDER_REVIEW' || s === 'AWAITING_TRANSFER';

  function approve() {
    if (!t) return;
    const sum = moneyIn(credit, t.currency);
    const text = differs
      ? `سيُضاف ${sum} بدل ${moneyIn(t.amount, t.currency)} إلى محفظة ${t.user?.fullName ?? 'الزبون'}. هل وصل هذا المبلغ إلى حسابك؟`
      : `سيُضاف ${sum} إلى محفظة ${t.user?.fullName ?? 'الزبون'}. هل وصل المبلغ كاملًا إلى حسابك في ${t.accountMethod}؟`;
    if (!window.confirm(text)) return;
    void act('approve', differs ? { amount: latin(amount), note: note.trim() } : note.trim() ? { note: note.trim() } : {}, `أُضيف ${sum} إلى محفظة الزبون.`);
  }

  return (
    <div className="flex flex-col gap-5">
      <nav className="flex items-center gap-1.5 text-sm text-muted">
        <Link href="/wallet-topups" className="hover:text-[rgb(var(--text))]">
          شحن المحافظ
        </Link>
        <span>/</span>
        <span dir="ltr" className="truncate text-[rgb(var(--text))]">
          {t.number}
        </span>
      </nav>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="tnum text-2xl font-extrabold">{moneyIn(t.amount, t.currency)}</h1>
        <span className={`rounded-full px-3 py-1 text-xs font-bold ${STATUS[s].cls}`}>{STATUS[s].label}</span>
      </div>

      {msg && <Notice text={msg.text} tone={msg.tone} />}

      {/* القرار أولًا: على الهاتف يظهر دون تمرير */}
      <section className="surface flex flex-col gap-3 rounded-2xl p-5 shadow-card">
        <h2 className="text-base font-bold">القرار</h2>
        {s === 'UNDER_REVIEW' && (
          <div className="flex flex-col gap-2">
            <p className="text-sm">
              تأكّد من وصول <b className="tnum">{moneyIn(t.amount, t.currency)}</b> إلى حسابك في <b>{t.accountMethod}</b>
              {t.payerPhone && (
                <>
                  {' '}
                  من الرقم{' '}
                  <b dir="ltr" className="tnum">
                    {t.payerPhone}
                  </b>
                </>
              )}
              .
            </p>
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input type="checkbox" checked={other} onChange={(e) => setOther(e.target.checked)} className="h-4 w-4 accent-teal" />
              وصل مبلغ مختلف
            </label>
            {other && (
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-muted">المبلغ الذي وصل فعلًا ({t.currency})</span>
                <input className={`${input} tnum`} dir="ltr" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={t.amount} />
                <span className="text-xs text-muted">أكثر من المبلغ المطلوب يحتاج صلاحية «تعديل الأرصدة».</span>
              </label>
            )}
            <textarea
              className={input}
              rows={2}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={differs ? 'سبب اختلاف المبلغ (مطلوب، يبقى في السجل)' : 'ملاحظة داخلية (اختيارية)'}
            />
            <button
              disabled={busy || (differs && note.trim().length === 0)}
              onClick={approve}
              className="min-h-11 rounded-xl bg-teal py-3 text-sm font-bold text-white transition hover:bg-teal-deep disabled:opacity-60"
            >
              وصل المبلغ: أضف {moneyIn(credit, t.currency)} إلى المحفظة
            </button>
          </div>
        )}

        {canReject &&
          (rejecting ? (
            <div className="flex flex-col gap-2">
              <textarea
                className={input}
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={300}
                placeholder="سبب الرفض (يراه الزبون)"
              />
              {s === 'UNDER_REVIEW' && <p className="text-xs text-warn">إن كان جزء من المبلغ قد وصلك فأعده للزبون بالطريقة نفسها.</p>}
              <div className="flex gap-2">
                <button
                  disabled={busy || reason.trim().length < 3}
                  onClick={() => {
                    if (window.confirm(`رفض طلب شحن ${moneyIn(t.amount, t.currency)}؟ لن يُضاف شيء إلى المحفظة.`))
                      void act('reject', { reason: reason.trim() }, 'رُفض الطلب وأُبلغ الزبون.');
                  }}
                  className="min-h-10 flex-1 rounded-xl bg-bad py-2.5 text-sm font-bold text-white disabled:opacity-60"
                >
                  تأكيد الرفض
                </button>
                <button onClick={() => setRejecting(false)} className="surface-2 min-h-10 rounded-xl px-4 text-sm font-bold text-muted">
                  رجوع
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setRejecting(true)} className="min-h-10 rounded-xl border border-bad/40 py-2.5 text-sm font-bold text-bad">
              رفض الطلب
            </button>
          ))}

        {s === 'AWAITING_TRANSFER' && <p className="text-xs text-muted">الزبون لم يرسل الإيصال بعد؛ تظهر الموافقة بعد إرساله.</p>}
        {s === 'APPROVED' && t.walletTransaction && (
          <p className="text-sm">
            أُضيف <b className="tnum">{moneyIn(t.walletTransaction.amount, t.currency)}</b> إلى المحفظة، ورصيدها بعده{' '}
            <b className="tnum">{moneyIn(t.walletTransaction.balanceAfter, t.currency)}</b>.
          </p>
        )}
        {!canReject && s !== 'APPROVED' && <p className="text-sm text-muted">لا إجراء مطلوب: الطلب في حالة نهائية.</p>}
      </section>

      <section className="surface flex flex-col gap-3 rounded-2xl p-5 shadow-card">
        <h2 className="text-base font-bold">الحساب الذي حوّل إليه</h2>
        <div className="text-sm">
          <b>{t.accountMethod}</b>
          {t.accountName && <span className="text-muted"> · {t.accountName}</span>}
        </div>
        <div className="surface-2 flex items-center justify-between gap-2 rounded-xl px-3 py-2.5">
          <span dir="ltr" className="min-w-0 select-all break-all font-mono text-sm font-bold">
            {t.accountNumber}
          </span>
          <CopyButton text={t.accountNumber} />
        </div>
      </section>

      <section className="surface grid grid-cols-2 gap-x-4 gap-y-2 rounded-2xl p-5 text-sm shadow-card sm:grid-cols-4">
        <Info label="المبلغ المطلوب" value={moneyIn(t.amount, t.currency)} strong />
        {t.creditedAmount && <Info label="المبلغ المضاف" value={moneyIn(t.creditedAmount, t.currency)} strong />}
        <Info label="الزبون" value={t.user?.fullName ?? '—'} />
        <Info label="واتساب" value={t.user?.phone ?? '—'} ltr />
        <Info label="رقمه موثّق" value={t.user?.phoneVerifiedAt ? 'نعم' : 'لا'} />
        <Info label="شحنات مقبولة سابقًا" value={num(t.approvedBefore)} />
        <Info label="حوّل من" value={t.payerPhone ?? '—'} ltr />
        <Info label="رقم العملية" value={t.reference ?? '—'} ltr />
        <Info label="أُنشئ" value={dateTime(t.createdAt)} />
        {t.submittedAt && <Info label="أرسل الإيصال" value={dateTime(t.submittedAt)} />}
        {t.reviewedBy && <Info label="راجعه" value={t.reviewedBy.fullName} />}
        {t.reviewedAt && <Info label="رُوجع في" value={dateTime(t.reviewedAt)} />}
        {t.reviewNote && <Info label="ملاحظة المراجعة" value={t.reviewNote} />}
        {t.rejectReason && <Info label="سبب الرفض" value={t.rejectReason} />}
      </section>

      <section className="surface flex flex-col gap-3 rounded-2xl p-5 shadow-card">
        <h2 className="text-base font-bold">
          الإيصالات <span className="tnum text-sm font-semibold text-muted">({num(t.proofs.length)})</span>
        </h2>
        {t.proofs.length === 0 ? (
          <p className="text-sm text-muted">لم يرفع الزبون أي إيصال بعد.</p>
        ) : (
          <>
            <p className="text-xs text-muted">كل إيصال رفعه الزبون محفوظ؛ الأحدث هو المعتمد.</p>
            <div className="flex flex-wrap gap-3">
              {t.proofs.map((p, i) => (
                <ProofThumb key={p.id} topupId={t.id} proofId={p.id} current={i === 0} at={p.createdAt} />
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function Info({ label, value, strong, ltr }: { label: string; value: string; strong?: boolean; ltr?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="text-xs text-muted">{label}</span>
      <span dir={ltr ? 'ltr' : undefined} className={`break-all text-start ${strong ? 'tnum font-extrabold text-teal' : 'font-semibold'}`}>
        {value}
      </span>
    </div>
  );
}

/** إيصال واحد يُجلب بمفتاح الموظف إلى رابط محلي؛ اللمس يكبّره. */
function ProofThumb({ topupId, proofId, current, at }: { topupId: string; proofId: string; current: boolean; at: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [big, setBig] = useState(false);

  useEffect(() => {
    let made: string | null = null;
    api
      .imageUrl(`/admin/wallet/topups/${topupId}/proof?proofId=${encodeURIComponent(proofId)}`)
      .then((u) => {
        made = u;
        setUrl(u);
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [topupId, proofId]);

  return (
    <div className="flex w-28 flex-col gap-1">
      {url ? (
        <button onClick={() => setBig(true)} className="relative" aria-label="عرض الإيصال">
          {/* eslint-disable-next-line @next/next/no-img-element -- رابط محلي */}
          <img
            src={url}
            alt="إيصال التحويل"
            className={`h-36 w-28 rounded-xl border object-cover ${current ? 'border-teal border-2' : 'border-[rgb(var(--line))] opacity-80'}`}
          />
          {current && <span className="absolute start-1.5 top-1.5 rounded-full bg-teal px-2 py-0.5 text-[10px] font-bold text-white">الحالي</span>}
        </button>
      ) : (
        <div className="surface-2 grid h-36 w-28 place-items-center rounded-xl p-2 text-center text-xs text-muted">{error ?? 'جارٍ التحميل…'}</div>
      )}
      <span className="text-[11px] text-muted">{dateTime(at)}</span>
      {big && url && (
        <div onClick={() => setBig(false)} className="fixed inset-0 z-50 grid place-items-center bg-black/80 p-4" role="dialog" aria-label="إيصال التحويل">
          {/* eslint-disable-next-line @next/next/no-img-element -- رابط محلي */}
          <img src={url} alt="إيصال التحويل" className="max-h-full max-w-full rounded-xl" />
        </div>
      )}
    </div>
  );
}
