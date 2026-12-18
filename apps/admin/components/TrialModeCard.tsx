'use client';

import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import Notice from '@/components/Notice';

type TrialState = {
  enabled: boolean;
  at: string | null;
  opened: number;
  unavailable: number;
  ownerHidden: number;
  byFlag: Record<string, number>;
};

/** أسماء علامات الإخفاء الآلي كما يفهمها المالك. */
const FLAG_AR: Record<string, string> = {
  airtimeHeld: 'رصيد الهاتف المحجوب (رصيد المورّد أو تكلفة فوق نصفه أو رمز PIN لم يُجرَّب)',
  airtimeGone: 'مبالغ رصيد لم يعد المشغّل يعرضها',
  airtimeStopped: 'رصيد هاتف متوقف',
  keyPaused: 'نفد عند المورّد',
  keyPruned: 'مفاتيح ألعاب أُخفيت لسعر شاذ',
  autoFrozen: 'أُخفي بقاعدة الربح القديمة',
  lockedStop: 'سعر مجمّد بلغته التكلفة',
  priceJumpStop: 'قفز سعر المورّد',
  gamesdropDraft: 'مسودات استيراد لم تُفعَّل',
  trialOnly: 'أُضيف لوضع التجربة (بطاقات Reloadly)',
};

const n = (v: number) => v.toLocaleString('ar');

/**
 * «وضع التجربة: إظهار كل منتجات الموردين» (طلب المالك، 18 ديسمبر 2026). مفتاح واحد، وتحذير واضح بأنه يُطفأ قبل الطرح.
 */
export default function TrialModeCard() {
  const { data, error, reload } = useFetch<TrialState>('/admin/store/trial-mode', { live: false });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function toggle(enabled: boolean) {
    if (!enabled && !window.confirm('إطفاء وضع التجربة يُخفي من المتجر كل ما أظهره هذا الوضع. هل تتابع؟')) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.put('/admin/store/trial-mode', { enabled });
      reload();
      setMsg({
        ok: true,
        text: enabled
          ? 'شُغّل وضع التجربة. تظهر المنتجات في المتجر خلال دقيقة، وتُضاف منتجات الموردين الناقصة في الخلفية.'
          : 'أُطفئ وضع التجربة. عاد المتجر كما كان خلال دقيقة.',
      });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'تعذّر الحفظ. حاول مجددًا.' });
    } finally {
      setBusy(false);
    }
  }

  const on = !!data?.enabled;
  const flags = Object.entries(data?.byFlag ?? {}).filter(([, c]) => c > 0);
  return (
    <section className={`surface rounded-2xl p-5 shadow-card ${on ? 'ring-2 ring-warn/60' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">وضع التجربة: إظهار كل منتجات الموردين</h2>
          <p className="mt-1 text-sm text-muted">
            يُظهر في المتجر كل ما عند الموردين، حتى ما يخفيه النظام تلقائيًا (رصيد مورّد منخفض، تكلفة أعلى من حصة الرصيد، مسودات لم
            تُفعَّل، منتجات نفدت). ما نفد عند المورّد يظهر «غير متوفّر حاليًا» ولا يُباع. ما أخفيته أنت بيدك يبقى مخفيًا دائمًا.
          </p>
        </div>
        <label className="flex min-h-11 items-center gap-2 font-semibold">
          <input
            type="checkbox"
            role="switch"
            aria-checked={on}
            className="h-5 w-5"
            checked={on}
            disabled={busy || !data}
            onChange={(e) => void toggle(e.target.checked)}
          />
          {on ? 'مفعّل' : 'مطفأ'}
        </label>
      </div>

      <div className="mt-3">
        <Notice
          tone="warn"
          text="تنبيه: هذا الوضع للتجربة فقط. أطفئه قبل طرح المتجر للعامة أو نشر التطبيق على متجر جوجل وأبل، حتى لا يرى الزبائن منتجات تحتاج مراجعتك. الشراء من المورّد لا يتجاوز رصيده أبدًا: إن لم يكفِ الرصيد يبقى الطلب لك لتسلّمه بيدك."
        />
      </div>

      {error && <div className="mt-3"><Notice text={error} /></div>}
      {msg && <div className="mt-3"><Notice tone={msg.ok ? 'ok' : 'bad'} text={msg.text} /></div>}

      {data && (
        <div className="mt-4 flex flex-col gap-2 text-sm">
          <p>
            {on ? 'يُظهر الآن ' : 'سيُظهر عند تشغيله '}
            <b>{n(data.opened)}</b> منتجًا مخفيًا تلقائيًا، منها <b>{n(data.unavailable)}</b> تظهر «غير متوفّر حاليًا». المخفي بيدك:{' '}
            <b>{n(data.ownerHidden)}</b> (لا يُمسّ).
          </p>
          {flags.length > 0 && (
            <ul className="flex flex-col gap-1 text-muted">
              {flags.map(([k, c]) => (
                <li key={k}>
                  {FLAG_AR[k] ?? k}: {n(c)}
                </li>
              ))}
            </ul>
          )}
          <p className="text-muted">
            لإخفاء منتج أظهره هذا الوضع: أظهره من صفحته ثم أخفِه، فيُعلَّم «أخفاه المالك» ولا يظهر بعدها.
          </p>
        </div>
      )}
    </section>
  );
}
