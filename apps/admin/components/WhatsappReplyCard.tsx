'use client';

import { useEffect, useState } from 'react';
import { api, ApiError, API_BASE } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import CopyButton from '@/components/CopyButton';
import Notice from '@/components/Notice';

type State = {
  enabled: boolean;
  welcome: string;
  monthlyCap: number;
  supportWhatsapp: string | null;
  sentThisMonth: number;
  missing: string[];
};

/** الرد الآلي على واتساب (دعم فقط). مطفأ حتى يشغّله المالك بعد ربط حساب Meta. */
export default function WhatsappReplyCard() {
  const { data, error, reload } = useFetch<State>('/admin/shop/whatsapp-reply', { live: false });
  const [welcome, setWelcome] = useState('');
  const [cap, setCap] = useState('1000');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!data) return;
    setWelcome(data.welcome);
    setCap(String(data.monthlyCap));
  }, [data]);

  const capValue = Number(cap);
  const invalid = !welcome.trim() || !Number.isInteger(capValue) || capValue < 1 || capValue > 100_000;
  const on = !!data?.enabled;
  const webhook = `${API_BASE}/webhooks/whatsapp`;

  async function save(enabled: boolean, done: string) {
    setBusy(true);
    setMsg(null);
    try {
      await api.put('/admin/shop/whatsapp-reply', { enabled, welcome: welcome.trim(), monthlyCap: capValue });
      reload();
      setMsg({ ok: true, text: done });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'تعذّر الحفظ. حاول مجددًا.' });
    } finally {
      setBusy(false);
    }
  }

  const input = 'surface-2 hairline w-full min-w-0 rounded-xl border px-3 py-2.5 text-base outline-none focus:border-teal';
  return (
    <section className="surface flex flex-col gap-3 rounded-2xl p-5 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">الرد الآلي على واتساب</h2>
          <p className="mt-1 text-sm text-muted">
            للدعم فقط: ترحيب، وحالة طلب صاحب الرقم، وتحويل إلى «واتساب المتجر» لمن يطلب موظفًا. لا يرسل أسعارًا ولا روابط
            شراء، لأن سياسة واتساب تمنع بيع المنتجات الرقمية عبره. استعمل له رقمًا جديدًا غير رقم الدعم.
          </p>
        </div>
        <button
          disabled={busy || !data || invalid}
          role="switch"
          aria-checked={on}
          onClick={() => void save(!on, on ? 'أُطفئ الرد الآلي.' : 'شُغّل الرد الآلي.')}
          className={`min-h-11 rounded-xl px-4 text-sm font-bold disabled:opacity-50 ${on ? 'bg-teal text-white' : 'border border-[rgb(var(--line))] text-muted'}`}
        >
          {on ? 'مفعّل' : 'مطفأ'}
        </button>
      </div>

      {data && data.missing.length > 0 && (
        <div className="text-sm text-muted">
          <p>قبل التشغيل أضف هذه المفاتيح إلى خدمة الخادم في Northflank:</p>
          <ul dir="ltr" className="mt-1 break-all text-start font-mono text-xs">
            {data.missing.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </div>
      )}
      {data && !data.supportWhatsapp && <p className="text-sm text-bad">احفظ رقم «واتساب المتجر» أولًا.</p>}

      <div className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-muted">الرابط الذي تلصقه في Meta (Callback URL)، واشترك في حقل messages</span>
        <div className="flex items-center gap-2">
          <span dir="ltr" className="min-w-0 flex-1 break-all font-mono text-xs">{webhook}</span>
          <CopyButton text={webhook} />
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-muted">رسالة الترحيب</span>
        <textarea rows={4} maxLength={900} value={welcome} onChange={(e) => setWelcome(e.target.value)} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-muted">أقصى عدد ردود في الشهر (أول 1000 مجانية عند Meta)</span>
        <input dir="ltr" inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value)} className={input} />
      </label>
      {data && <p className="text-xs text-muted">أُرسل هذا الشهر: {data.sentThisMonth}</p>}
      <button
        disabled={busy || !data || invalid}
        onClick={() => void save(on, 'حُفظت رسالة الترحيب والسقف.')}
        className="min-h-11 rounded-xl border border-[rgb(var(--line))] px-4 text-sm font-bold disabled:opacity-50"
      >
        حفظ
      </button>
      {error && <Notice text={error} />}
      {msg && <Notice text={msg.text} tone={msg.ok ? 'ok' : 'bad'} />}
    </section>
  );
}
