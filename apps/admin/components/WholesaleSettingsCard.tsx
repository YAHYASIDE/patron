'use client';

import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import Notice from '@/components/Notice';
import { parsePositive, type WholesaleSettings } from '@/lib/agents';

/**
 * «سعر الجملة للمندوبين» (قرار المالك، 19 ديسمبر 2026): المندوب يشحن محفظته ويشتري بسعر أقل من سعر الزبون ثم
 * يعيد البيع. مطفأ افتراضيًا؛ كل حفظ يُسجَّل في سجل التدقيق. يعمل فقط للمندوبين الذين فُعِّل لهم من صفحتهم.
 */
export default function WholesaleSettingsCard() {
  const { data, error, reload } = useFetch<WholesaleSettings>('/admin/agents/wholesale/settings', { live: false });
  const [margin, setMargin] = useState('5');
  const [minimum, setMinimum] = useState('1');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!data) return;
    setMargin(String(data.marginPercent));
    setMinimum(String(data.minMarginPercent));
  }, [data]);

  // الحد الأدنى قد يكون صفرًا؛ الهامش رقم موجب
  const minValue = minimum.trim() === '0' ? 0 : parsePositive(minimum);
  const marginValue = margin.trim() === '0' ? 0 : parsePositive(margin);
  const invalid = minValue === null || marginValue === null || minValue > 100 || marginValue > 100 || marginValue < minValue;

  async function save(enabled: boolean, done: string) {
    if (invalid) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.put('/admin/agents/wholesale/settings', { enabled, marginPercent: marginValue, minMarginPercent: minValue });
      reload();
      setMsg({ ok: true, text: done });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'تعذّر الحفظ. حاول مجددًا.' });
    } finally {
      setBusy(false);
    }
  }

  const on = !!data?.enabled;
  const input = 'surface-2 hairline min-h-11 w-full min-w-0 rounded-xl border px-3 py-2.5 text-base outline-none focus:border-teal';
  return (
    <section className="surface flex flex-col gap-3 rounded-2xl p-5 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">سعر الجملة للمندوبين</h2>
          <p className="mt-1 text-sm text-muted">
            المندوب يشحن محفظته ويشتري بسعر الجملة (التكلفة + الهامش) ثم يعيد البيع بسعر المتجر. الدفع من المحفظة فقط، ولا قسائم ولا
            عمولة على مشتريات الجملة. لا يُباع أبدًا تحت التكلفة + الحد الأدنى، ولا فوق سعر الزبون. يعمل فقط للمندوبين الذين تفعّله
            لهم من صفحة كل مندوب.
          </p>
        </div>
        <button
          disabled={busy || !data || invalid}
          role="switch"
          aria-checked={on}
          onClick={() => void save(!on, on ? 'أُطفئ سعر الجملة: كل المندوبين يشترون بسعر الزبون.' : 'شُغّل سعر الجملة للمندوبين المفعّل لهم.')}
          className={`min-h-11 rounded-xl px-4 text-sm font-bold disabled:opacity-50 ${on ? 'bg-teal text-white' : 'border border-[rgb(var(--line))] text-muted'}`}
        >
          {on ? 'مفعّل' : 'مطفأ'}
        </button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-muted">الهامش فوق التكلفة %</span>
          <input dir="ltr" inputMode="decimal" value={margin} onChange={(e) => setMargin(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-muted">الحد الأدنى فوق تكلفة المورّد %</span>
          <input dir="ltr" inputMode="decimal" value={minimum} onChange={(e) => setMinimum(e.target.value)} className={input} />
        </label>
      </div>
      {invalid && <p className="text-xs text-bad">اكتب نسبًا بين 0 و100، والهامش لا يقلّ عن الحد الأدنى.</p>}
      <button
        disabled={busy || !data || invalid}
        onClick={() => void save(on, 'حُفظ الهامش والحد الأدنى.')}
        className="min-h-11 rounded-xl border border-[rgb(var(--line))] px-4 text-sm font-bold disabled:opacity-50"
      >
        حفظ النسب
      </button>
      {error && <Notice text={error} />}
      {msg && <Notice text={msg.text} tone={msg.ok ? 'ok' : 'bad'} />}
    </section>
  );
}
