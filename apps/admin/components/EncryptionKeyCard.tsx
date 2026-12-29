'use client';

import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import Notice from '@/components/Notice';

type Target = { key: string; label: string; total: number; current: number; old: number; unreadable: number; reencrypted: number };
type Report = {
  previousKeys: number;
  targets: Target[];
  totals: { total: number; current: number; old: number; unreadable: number; reencrypted: number };
};

/**
 * تدوير مفتاح التشفير، للمالك وحده: يعرض كم من البيانات المشفّرة ما زال على المفتاح القديم،
 * وزرًا يعيد تشفيرها بالمفتاح الجديد. الفحص بزر لا تلقائيًا (يمرّ على كل البيانات المشفّرة).
 * لغير المالك يرد الخادم 403 فتختفي البطاقة.
 */
export default function EncryptionKeyCard() {
  const [report, setReport] = useState<Report | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (hidden) return null;

  async function check() {
    setBusy(true);
    setMsg(null);
    try {
      setReport(await api.get<Report>('/admin/security/encryption'));
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setHidden(true);
      else setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'تعذّر الفحص.' });
    } finally {
      setBusy(false);
    }
  }

  async function reencrypt() {
    if (!confirm('إعادة تشفير كل البيانات على المفتاح القديم بالمفتاح الجديد؟ العملية آمنة ولا تحذف شيئًا.')) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.post<Report>('/admin/security/encryption/reencrypt');
      setReport(r);
      setMsg({
        ok: r.totals.old === 0,
        text:
          r.totals.old === 0
            ? `تمّت إعادة التشفير (${r.totals.reencrypted}). لم يبقَ شيء على المفتاح القديم: احذف ENCRYPTION_KEY_PREVIOUS من الخادم.`
            : `تمّت إعادة التشفير (${r.totals.reencrypted})، وبقي على القديم ${r.totals.old} تغيّر أثناء العملية. أعد المحاولة.`,
      });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'تعذّرت إعادة التشفير.' });
    } finally {
      setBusy(false);
    }
  }

  const t = report?.totals;
  return (
    <section className="surface rounded-2xl p-5 shadow-card">
      <h2 className="text-base font-bold">مفتاح التشفير</h2>
      <p className="mt-1 text-sm text-muted">
        يحمي الأكواد ومفاتيح الموردين وأسرار التحقق بخطوتين. لتغييره: ضع مفتاحًا جديدًا في ENCRYPTION_KEY والقديم في
        ENCRYPTION_KEY_PREVIOUS على الخادم، ثم اضغط «أعد التشفير» هنا، ثم احذف القديم.
      </p>

      {t && (
        <dl className="mt-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <Stat k="مفاتيح قديمة على الخادم" v={report.previousKeys} />
          <Stat k="على المفتاح الحالي" v={t.current} tone="ok" />
          <Stat k="على المفتاح القديم" v={t.old} tone={t.old ? 'warn' : undefined} />
          <Stat k="غير مقروء" v={t.unreadable} tone={t.unreadable ? 'bad' : undefined} />
        </dl>
      )}
      {report && report.targets.some((x) => x.old || x.unreadable) && (
        <ul className="mt-3 flex flex-col gap-1 text-xs text-muted">
          {report.targets
            .filter((x) => x.old || x.unreadable)
            .map((x) => (
              <li key={x.key}>
                {x.label}: على القديم {x.old}
                {x.unreadable ? ` · غير مقروء ${x.unreadable}` : ''}
              </li>
            ))}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={check}
          disabled={busy}
          className="surface-2 hairline rounded-xl border px-5 py-2.5 text-sm font-bold transition hover:border-teal disabled:opacity-60"
        >
          {busy && !report ? 'جارٍ الفحص…' : 'افحص الحالة'}
        </button>
        {report && report.previousKeys > 0 && report.totals.old > 0 && (
          <button
            type="button"
            onClick={reencrypt}
            disabled={busy}
            className="rounded-xl bg-teal px-5 py-2.5 text-sm font-bold text-white transition hover:bg-teal-deep disabled:opacity-60"
          >
            {busy ? 'جارٍ إعادة التشفير…' : 'أعد التشفير بالمفتاح الجديد'}
          </button>
        )}
      </div>

      {msg && (
        <div className="mt-3">
          <Notice tone={msg.ok ? 'ok' : 'bad'} text={msg.text} />
        </div>
      )}
    </section>
  );
}

function Stat({ k, v, tone }: { k: string; v: number; tone?: 'ok' | 'warn' | 'bad' }) {
  const c = tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : tone === 'bad' ? 'text-bad' : '';
  return (
    <div className="surface-2 rounded-xl px-3 py-2">
      <dt className="text-xs text-muted">{k}</dt>
      <dd className={`text-lg font-extrabold ${c}`}>{v}</dd>
    </div>
  );
}
