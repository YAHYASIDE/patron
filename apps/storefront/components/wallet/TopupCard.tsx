'use client';

import { useEffect, useRef, useState } from 'react';
import { locale, money } from '@/lib/format';
import { compressImage } from '@/lib/image';
import { useMe } from '@/lib/session';
import { useT, tNow } from '@/lib/i18n';
import { TOPUP_STATUS, topups, topupError, type Topup } from '@/lib/topups';
import Countdown from '../Countdown';
import { CheckIcon } from '../icons';
import { CopyText, field } from '../usdt/shared';

const when = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : undefined;

type Step = { t: string; d?: string; state: 'done' | 'now' | 'todo' };

/** مراحل طلب الشحن كما يعيشها الزبون. */
function Timeline({ topup }: { topup: Topup }) {
  const t = useT();
  const s = topup.status;
  if (s === 'REJECTED' || s === 'CANCELLED' || s === 'EXPIRED') {
    return (
      <div className="mt-3 rounded-xl border border-bad/25 bg-bad/5 p-3.5 text-sm">
        <div className="font-bold text-bad">
          {s === 'REJECTED' ? t('رُفض طلب الشحن') : s === 'EXPIRED' ? t('انتهت مهلة التحويل') : t('أُلغي طلب الشحن')}
        </div>
        <p className="mt-0.5 text-muted">
          {s === 'REJECTED'
            ? topup.rejectReason
              ? t('السبب: {reason}', { reason: topup.rejectReason })
              : t('راسلنا على واتساب لمعرفة السبب.')
            : t('إن كنت حوّلت المبلغ، راسلنا على واتساب مع رقم الطلب.')}
        </p>
        <p className="mt-1 text-xs text-muted">{t('لم يُضف شيء إلى رصيدك.')}</p>
      </div>
    );
  }
  const done = s === 'APPROVED';
  const steps: Step[] = [
    { t: t('طلبت الشحن'), d: when(topup.createdAt), state: 'done' },
    {
      t: t('حوّلت المبلغ وأرسلت الإيصال'),
      d: when(topup.submittedAt),
      state: s === 'AWAITING_TRANSFER' ? 'now' : 'done',
    },
    {
      t: done ? t('تأكّدنا من وصول المبلغ') : t('نراجع تحويلك'),
      d: done ? when(topup.reviewedAt) : s === 'UNDER_REVIEW' ? t('نتحقّق من وصول المبلغ إلى حسابنا') : undefined,
      state: done ? 'done' : s === 'UNDER_REVIEW' ? 'now' : 'todo',
    },
    {
      t: t('أُضيف إلى رصيدك'),
      d: done && topup.creditedAmount ? money(topup.creditedAmount, topup.currency) : undefined,
      state: done ? 'done' : 'todo',
    },
  ];
  return (
    <ol className="mt-3" aria-label={t('حالة الطلب')}>
      {steps.map((st, i) => (
        <li key={st.t} className="relative flex gap-3 pb-4 last:pb-0">
          {i < steps.length - 1 && (
            <span
              aria-hidden
              className={`absolute start-[13px] top-7 h-[calc(100%-24px)] w-0.5 ${st.state === 'done' ? 'bg-ok' : 'bg-[rgb(var(--line))]'}`}
            />
          )}
          <span
            className={`relative grid h-7 w-7 flex-none place-items-center rounded-full ${
              st.state === 'done' ? 'bg-ok text-white' : st.state === 'now' ? 'bg-teal/15 text-teal ring-2 ring-teal' : 'bg-[rgb(var(--surface-2))] text-muted'
            }`}
          >
            {st.state === 'done' ? (
              <CheckIcon size={14} />
            ) : (
              <span className={`h-2 w-2 rounded-full ${st.state === 'now' ? 'bg-teal motion-safe:animate-pulse' : 'bg-current'}`} />
            )}
          </span>
          <div className="pt-0.5">
            <div className={`text-sm font-bold ${st.state === 'todo' ? 'text-muted' : ''}`}>{st.t}</div>
            {st.d && <div className="tnum mt-0.5 text-xs text-muted">{st.d}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** التحويل والإيصال لطلب بانتظار التحويل (أو تصحيحه وهو قيد المراجعة). */
function PayPanel({ topup, onChange, onClose }: { topup: Topup; onChange: () => void; onClose?: () => void }) {
  const t = useT();
  const { me } = useMe();
  const [payerPhone, setPayerPhone] = useState(topup.payerPhone ?? '');
  const [reference, setReference] = useState(topup.reference ?? '');
  const [image, setImage] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const ownNumber = me?.phone?.replace(/^\+222/, '') ?? '';
  useEffect(() => {
    if (ownNumber) setPayerPhone((v) => v || ownNumber);
  }, [ownNumber]);

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) return setError(tNow('اختر صورة (لقطة شاشة للتحويل).'));
    setError(null);
    setImage(await compressImage(file));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (payerPhone.trim().length < 4) return setError(tNow('اكتب الرقم الذي حوّلت منه.'));
    if (!image && topup.proofCount === 0) return setError(tNow('أرفق صورة التحويل (لقطة شاشة من التطبيق).'));
    setBusy(true);
    setError(null);
    try {
      // الإيصال يُحفظ ولا يُحذف: صورة جديدة تُضاف إلى ما سبقها
      if (image) {
        await topups.uploadProof(topup.id, image);
        setImage(null);
      }
      await topups.submit(topup.id, { payerPhone: payerPhone.trim(), reference: reference.trim() || undefined });
      onClose?.();
      onChange();
    } catch (err) {
      setError(topupError(err, tNow('تعذّر إرسال التحويل.')));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!window.confirm(tNow('إلغاء طلب الشحن هذا؟'))) return;
    setBusy(true);
    try {
      await topups.cancel(topup.id);
      onChange();
    } catch (err) {
      setError(topupError(err, tNow('تعذّر إلغاء الطلب.')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-4 border-t border-[rgb(var(--line))] pt-4">
      <div className="surface-2 rounded-xl p-4">
        <p className="text-sm">
          {t('حوّل بالضبط')} <b className="tnum text-[rgb(var(--text))]">{money(topup.amount, topup.currency)}</b> {t('إلى')}{' '}
          <b>{topup.account.method}</b>
          {topup.account.name ? ` (${topup.account.name})` : ''}
        </p>
        <div className="mt-2.5">
          <CopyText text={topup.account.number} />
        </div>
        <p className="mt-2.5 text-xs text-muted">
          {t('اكتب رقم الطلب')} <b dir="ltr">{topup.number}</b> {t('في ملاحظة التحويل إن أمكن.')}
        </p>
        {topup.expiresAt && (
          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-warn">
            {t('الوقت المتبقّي للتحويل:')} <Countdown endsAt={topup.expiresAt} onEnd={onChange} />
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <div className="text-sm font-bold">3. {t('صورة التحويل')}</div>
        <input ref={fileRef} type="file" accept="image/*" onChange={pick} className="hidden" />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className={`flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 py-4 text-sm transition hover:border-teal ${image || topup.proofCount ? 'border-ok/50' : 'border-[rgb(var(--line))]'}`}
        >
          {image ? (
            <span className="font-bold text-ok">✓ {t('الصورة جاهزة')}</span>
          ) : topup.proofCount ? (
            <>
              <span className="font-bold text-ok">✓ {t('وصلتنا {n} صورة', { n: topup.proofCount })}</span>
              <span className="text-xs text-muted">{t('اضغط لإضافة صورة أخرى')}</span>
            </>
          ) : (
            <>
              <span className="font-bold text-teal">+ {t('أرفق لقطة شاشة للتحويل')}</span>
              <span className="text-xs text-muted">{t('تظهر فيها العملية والمبلغ')}</span>
            </>
          )}
        </button>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={`payer-${topup.id}`} className="text-sm font-bold">
          4. {t('الرقم الذي حوّلت منه')}
        </label>
        <input
          id={`payer-${topup.id}`}
          className={field}
          value={payerPhone}
          onChange={(e) => setPayerPhone(e.target.value)}
          maxLength={120}
          dir="ltr"
          inputMode="tel"
          placeholder={t('رقم هاتفك في التطبيق الذي دفعت به')}
        />
        <input
          className={field}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          maxLength={100}
          dir="ltr"
          placeholder={t('رقم العملية (اختياري)')}
          aria-label={t('رقم العملية (اختياري)')}
        />
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-bad/30 bg-bad/10 px-3.5 py-2.5 text-sm text-bad">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className="btn-brand min-h-11 flex-1 rounded-xl py-3 text-[15px] font-bold disabled:opacity-60">
          {busy ? t('جارٍ الإرسال…') : t('أرسلت المبلغ')}
        </button>
        {topup.status === 'AWAITING_TRANSFER' ? (
          <button type="button" onClick={cancel} disabled={busy} className="min-h-11 rounded-xl border border-[rgb(var(--line))] px-4 text-sm font-bold text-muted">
            {t('إلغاء الطلب')}
          </button>
        ) : (
          <button type="button" onClick={onClose} className="min-h-11 rounded-xl border border-[rgb(var(--line))] px-4 text-sm font-bold text-muted">
            {t('رجوع')}
          </button>
        )}
      </div>
    </form>
  );
}

/** بطاقة طلب شحن: المبلغ والحالة والمراحل، والتحويل والإيصال حين يكون بانتظارهما. */
export default function TopupCard({ topup, onChange, open = false }: { topup: Topup; onChange: () => void; open?: boolean }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const status = TOPUP_STATUS[topup.status] ?? { t: topup.status, c: 'bg-ink-400/15 text-muted' };
  const awaiting = topup.status === 'AWAITING_TRANSFER';
  return (
    <li id={`topup-${topup.id}`} className={`surface rounded-2xl p-4 shadow-card sm:p-5 ${open ? 'ring-1 ring-teal/40' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="tnum text-lg font-extrabold">{money(topup.creditedAmount ?? topup.amount, topup.currency)}</div>
          <div className="mt-0.5 text-xs text-muted">
            <span dir="ltr">{topup.number}</span> · {topup.account.method}
          </div>
        </div>
        <span className={`flex-none rounded-full px-2.5 py-1 text-xs font-bold ${status.c}`}>{t(status.t)}</span>
      </div>
      {topup.status === 'APPROVED' && topup.creditedAmount && parseFloat(topup.creditedAmount) !== parseFloat(topup.amount) && (
        <p className="mt-2 text-xs text-muted">
          {t('طلبت {a} وأُضيف {b} حسب ما وصلنا.', { a: money(topup.amount, topup.currency), b: money(topup.creditedAmount, topup.currency) })}
        </p>
      )}
      <Timeline topup={topup} />
      {awaiting && <PayPanel topup={topup} onChange={onChange} />}
      {topup.status === 'UNDER_REVIEW' &&
        (editing ? (
          <PayPanel topup={topup} onChange={onChange} onClose={() => setEditing(false)} />
        ) : (
          <button
            onClick={() => setEditing(true)}
            className="mt-3 min-h-10 rounded-xl border border-[rgb(var(--line))] px-4 py-2 text-sm font-bold text-muted"
          >
            {t('تصحيح بيانات التحويل أو إضافة إيصال')}
          </button>
        ))}
    </li>
  );
}
