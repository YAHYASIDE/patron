'use client';

import { useMemo, useRef, useState } from 'react';
import { money, num } from '@/lib/format';
import { useT, tNow } from '@/lib/i18n';
import { topups, topupError, type Topup, type TopupOptions } from '@/lib/topups';
import PayLogo from '../PayLogo';
import VerifyPanel from '../VerifyPanel';
import { CopyText, field } from '../usdt/shared';

const newKey = () => {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
};

/** مبالغ جاهزة داخل الحدّين: الحد الأدنى ومضاعفاته المعتادة. */
function presets(min: string, max: string): number[] {
  const lo = parseFloat(min);
  const hi = parseFloat(max);
  if (!isFinite(lo) || !isFinite(hi) || lo <= 0) return [];
  return [...new Set([1, 2, 5, 10, 20].map((k) => lo * k))].filter((v) => v <= hi).slice(0, 5);
}

/**
 * «اشحن محفظتك»: المبلغ بعملة بلد الزبون (بين الحدّين اللذين وضعهما المالك)، ثم حساب التحويل
 * من حسابات المتجر المفعّلة لبلده. الطلب يُنشأ هنا، والتحويل والإيصال في بطاقته بعد ذلك.
 */
export default function TopupForm({
  options,
  onCreated,
  onVerified,
}: {
  options: Extract<TopupOptions, { enabled: true }>;
  onCreated: (t: Topup) => void;
  onVerified: () => void;
}) {
  const t = useT();
  const [currency, setCurrency] = useState(options.currencies[0]?.code ?? '');
  const [amount, setAmount] = useState('');
  const [accountId, setAccountId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // مفتاح واحد لكل طلب بعينه: إعادة الضغط بعد انقطاع تعيد الطلب نفسه لا طلبًا ثانيًا
  const keyFor = useRef<{ body: string; key: string } | null>(null);

  const cur = options.currencies.find((c) => c.code === currency) ?? options.currencies[0];
  const account = options.accounts.find((a) => a.id === accountId) ?? options.accounts[0];
  const chips = useMemo(() => (cur ? presets(cur.min, cur.max) : []), [cur]);

  if (!options.phoneVerified) {
    return (
      <div className="surface rounded-2xl p-5 shadow-card">
        <p className="mb-3 text-sm text-muted">{t('لشحن المحفظة أكّد رقم واتساب أولًا، حتى نعرف من يحوّل إلينا.')}</p>
        <VerifyPanel onVerified={onVerified} />
      </div>
    );
  }
  if (!cur || options.accounts.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-[rgb(var(--line))] px-4 py-6 text-center text-sm text-muted">
        {t('لا توجد وسيلة تحويل لبلدك بعد. راسلنا على واتساب لنساعدك في شحن محفظتك.')}
      </p>
    );
  }
  if (options.openCount >= options.maxOpenPerUser) {
    return (
      <p className="rounded-2xl border border-warn/30 bg-warn/10 px-4 py-4 text-sm text-warn">
        {t('لديك طلبات شحن مفتوحة. أكملها أو ألغها قبل طلب جديد.')}
      </p>
    );
  }

  const value = parseFloat(amount);
  const tooLow = amount !== '' && value < parseFloat(cur.min);
  const tooHigh = amount !== '' && value > parseFloat(cur.max);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!cur || !account) return;
    const clean = amount.trim().replace(',', '.');
    if (!/^\d+(\.\d+)?$/.test(clean) || parseFloat(clean) <= 0) return setError(tNow('اكتب مبلغًا صحيحًا.'));
    if (parseFloat(clean) < parseFloat(cur.min) || parseFloat(clean) > parseFloat(cur.max)) {
      return setError(tNow('المبلغ خارج الحدود المسموح بها.'));
    }
    const body = { currency: cur.code, amount: clean, accountKey: account.id };
    const json = JSON.stringify(body);
    if (keyFor.current?.body !== json) keyFor.current = { body: json, key: newKey() };
    setBusy(true);
    setError(null);
    try {
      const created = await topups.create(body, keyFor.current.key);
      keyFor.current = null;
      setAmount('');
      onCreated(created);
    } catch (err) {
      setError(topupError(err, tNow('تعذّر إنشاء طلب الشحن.')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={create} className="surface flex flex-col gap-5 rounded-2xl p-4 shadow-card sm:p-5">
      <div className="flex flex-col gap-2.5">
        <label htmlFor="topup-amount" className="text-sm font-bold">
          1. {t('كم تريد أن تشحن؟')}
        </label>
        {options.currencies.length > 1 && (
          <div className="flex gap-2" role="group" aria-label={t('العملة')}>
            {options.currencies.map((c) => (
              <button
                type="button"
                key={c.code}
                onClick={() => setCurrency(c.code)}
                aria-pressed={cur.code === c.code}
                className={`min-h-10 rounded-xl border px-4 text-sm font-bold ${cur.code === c.code ? 'border-teal bg-teal/5 text-teal' : 'border-[rgb(var(--line))] text-muted'}`}
              >
                {c.code}
              </button>
            ))}
          </div>
        )}
        {/* اتجاه واحد للخانة ورمز العملة حتى لا يغطي الرمز الأرقام */}
        <div className="relative" dir="ltr">
          <input
            id="topup-amount"
            className={`${field} tnum pe-20 text-lg font-bold`}
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ''))}
            inputMode="decimal"
            dir="ltr"
            placeholder={num(cur.min)}
            aria-describedby="topup-limits"
          />
          <span className="pointer-events-none absolute end-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-muted">{cur.code}</span>
        </div>
        <p id="topup-limits" className={`text-xs ${tooLow || tooHigh ? 'text-bad' : 'text-muted'}`}>
          {t('الحد الأدنى {min} والحد الأقصى {max}', { min: money(cur.min, cur.code), max: money(cur.max, cur.code) })}
        </p>
        {chips.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {chips.map((v) => (
              <button
                type="button"
                key={v}
                onClick={() => setAmount(String(v))}
                className={`tnum min-h-10 rounded-full border px-3.5 text-sm font-bold ${value === v ? 'border-teal bg-teal/5 text-teal' : 'border-[rgb(var(--line))]'}`}
              >
                {money(v, cur.code)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
        <div className="text-sm font-bold">2. {t('اختر وسيلة التحويل')}</div>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {options.accounts.map((a) => (
            <button
              type="button"
              key={a.id}
              onClick={() => setAccountId(a.id)}
              aria-pressed={account?.id === a.id}
              className={`flex min-h-12 items-center gap-2.5 rounded-xl border px-3 py-2.5 text-start transition ${account?.id === a.id ? 'border-teal bg-teal/5 ring-1 ring-teal' : 'border-[rgb(var(--line))]'}`}
            >
              <PayLogo logo={a.logo} name={a.method} size={34} />
              <span className="min-w-0 text-[13px] font-bold leading-tight">{a.method}</span>
            </button>
          ))}
        </div>
        {account && (
          <div className="surface-2 mt-3 rounded-xl p-4">
            <div className="flex items-center gap-3">
              <PayLogo logo={account.logo} name={account.method} size={44} />
              <div className="min-w-0">
                <div className="font-bold">{account.method}</div>
                {account.accountName && <div className="text-sm text-muted">{account.accountName}</div>}
              </div>
            </div>
            <div className="mt-3">
              <CopyText text={account.accountNumber} />
            </div>
            {account.instructions && <p className="mt-2 text-xs text-muted">{account.instructions}</p>}
          </div>
        )}
        {options.note && <p className="mt-2 text-xs text-muted">{options.note}</p>}
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-bad/30 bg-bad/10 px-3.5 py-2.5 text-sm text-bad">
          {error}
        </p>
      )}

      <button type="submit" disabled={busy || !amount} className="btn-brand rounded-xl py-3 text-[15px] font-bold disabled:opacity-60">
        {busy ? t('جارٍ الإرسال…') : t('متابعة إلى التحويل')}
      </button>
      <p className="-mt-2 text-center text-xs text-muted">
        {t('لا يُضاف شيء إلى رصيدك قبل أن نتأكّد من وصول المبلغ إلى حسابنا.')}
      </p>
    </form>
  );
}
