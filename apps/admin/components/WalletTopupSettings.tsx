'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import Notice from '@/components/Notice';
import { errText, latin, type TopupSettings } from '@/lib/topups';

type Currency = { code: string; nameAr?: string };

const input = 'surface-2 hairline w-full min-w-0 rounded-xl border px-3 py-2 text-[15px] outline-none focus:border-teal';

/**
 * شروط شحن المحفظة التي يضعها المالك: تشغيل الخدمة، الحد الأدنى والأعلى لكل عملة، عدد الطلبات
 * المفتوحة لكل زبون ومهلة التحويل. الحسابات التي يحوّل إليها الزبون هي حسابات التحويل نفسها
 * في «وسائل الدفع»، ولا يُضاف هنا أي حساب.
 */
export default function WalletTopupSettings() {
  const cfg = useFetch<TopupSettings>('/admin/wallet/topup-settings', { live: false });
  const currencies = useFetch<Currency[]>('/catalog/currencies', { live: false });
  const [form, setForm] = useState<TopupSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(null);

  useEffect(() => {
    if (cfg.data) setForm(cfg.data);
  }, [cfg.data]);

  if (cfg.error) return <Notice text={cfg.error} />;
  if (!form) return <div className="surface min-h-40 rounded-2xl p-5 text-sm text-muted shadow-card">جارٍ التحميل…</div>;

  const set = (patch: Partial<TopupSettings>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const codes = [...new Set([...Object.keys(form.min), ...Object.keys(form.max), ...(currencies.data ?? []).map((c) => c.code)])];

  async function save() {
    if (!form) return;
    setBusy(true);
    setMsg(null);
    try {
      // عملة بخانتين فارغتين = لا شحن بها
      const clean = (m: Record<string, string>) =>
        Object.fromEntries(Object.entries(m).map(([k, v]) => [k, latin(v)]).filter(([, v]) => v !== ''));
      const saved = await api.put<TopupSettings>('/admin/wallet/topup-settings', {
        enabled: form.enabled,
        min: clean(form.min),
        max: clean(form.max),
        maxOpenPerUser: Number(form.maxOpenPerUser),
        expireHours: Number(form.expireHours),
      });
      setForm(saved);
      setMsg({ text: 'حُفظت إعدادات شحن المحفظة.', tone: 'ok' });
    } catch (e) {
      setMsg({ text: errText(e), tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="wallet-topup" className="surface flex scroll-mt-20 flex-col gap-5 rounded-2xl p-5 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">شحن المحفظة بالتحويل</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            يحوّل الزبون إلى أحد حساباتك المفعّلة في{' '}
            <Link href="/payment-methods" className="font-bold text-teal underline">
              وسائل الدفع
            </Link>{' '}
            ويرسل الإيصال، ولا يُضاف شيء إلى محفظته قبل موافقتك.
          </p>
        </div>
        <label className="flex min-h-10 items-center gap-2 text-sm font-bold">
          <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} className="h-5 w-5 accent-teal" />
          {form.enabled ? 'الشحن مفعّل' : 'الشحن متوقف'}
        </label>
      </div>

      <div>
        <h3 className="text-sm font-bold">المبلغ المسموح لكل عملة</h3>
        <p className="mt-0.5 text-xs text-muted">اترك الخانتين فارغتين لعملة لا تُشحن بها المحفظة. الزبون يرى فقط عملات دولته المفعّلة.</p>
        <div className="mt-2 flex flex-col gap-2">
          {codes.map((code) => (
            <div key={code} className="grid grid-cols-[3.5rem_1fr_1fr] items-end gap-2">
              <span dir="ltr" className="pb-2.5 font-mono text-sm font-bold">
                {code}
              </span>
              <label className="flex min-w-0 flex-col gap-1">
                <span className="text-xs font-semibold text-muted">الأدنى</span>
                <input
                  className={`${input} tnum`}
                  dir="ltr"
                  inputMode="decimal"
                  value={form.min[code] ?? ''}
                  onChange={(e) => set({ min: { ...form.min, [code]: e.target.value } })}
                  placeholder="—"
                  aria-label={`أقل مبلغ ${code}`}
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span className="text-xs font-semibold text-muted">الأعلى</span>
                <input
                  className={`${input} tnum`}
                  dir="ltr"
                  inputMode="decimal"
                  value={form.max[code] ?? ''}
                  onChange={(e) => set({ max: { ...form.max, [code]: e.target.value } })}
                  placeholder="—"
                  aria-label={`أكبر مبلغ ${code}`}
                />
              </label>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-xs font-semibold text-muted">طلبات مفتوحة لكل زبون (1–20)</span>
          <input
            className={`${input} tnum`}
            dir="ltr"
            inputMode="numeric"
            value={String(form.maxOpenPerUser)}
            onChange={(e) => set({ maxOpenPerUser: Number(latin(e.target.value)) || 0 })}
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-xs font-semibold text-muted">مهلة التحويل بالساعات (1–720)</span>
          <input
            className={`${input} tnum`}
            dir="ltr"
            inputMode="numeric"
            value={String(form.expireHours)}
            onChange={(e) => set({ expireHours: Number(latin(e.target.value)) || 0 })}
          />
        </label>
      </div>
      <p className="-mt-3 text-xs text-muted">طلب لم يُرفق له إيصال خلال المهلة ينتهي وحده. الطلب الذي أُرفق إيصاله لا ينتهي أبدًا ويبقى لقرارك.</p>

      {msg && <Notice text={msg.text} tone={msg.tone} />}
      <button
        onClick={save}
        disabled={busy}
        className="min-h-10 self-start rounded-xl bg-teal px-6 py-2.5 text-sm font-bold text-white transition hover:bg-teal-deep disabled:opacity-60"
      >
        {busy ? 'جارٍ الحفظ…' : 'حفظ الإعدادات'}
      </button>
    </section>
  );
}
