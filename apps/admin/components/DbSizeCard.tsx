'use client';

import { useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import { dateTime, num } from '@/lib/format';
import Notice from '@/components/Notice';
import { arBytes, DB_SIZE_PATH, DbSize, LEVEL, MAX_CAPACITY_MB, MIN_CAPACITY_MB, saveCapacity, validCapacity } from '@/lib/db-size';

/**
 * بطاقة «مساحة قاعدة البيانات» في الإعدادات: كم امتلأ القرص (شريط أخضر/كهرماني/أحمر)، أكبر
 * الجداول، وحقل السعة الذي يعدّله المالك بعد زيادة القرص من Northflank. لا تحذف شيئًا.
 */
export default function DbSizeCard() {
  const { data, error, loading, reload } = useFetch<DbSize>(DB_SIZE_PATH, { live: false });
  const [capacity, setCapacity] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [fresh, setFresh] = useState<DbSize | null>(null);

  const d = fresh ?? data;

  useEffect(() => {
    if (data) setCapacity(String(data.capacityMb));
  }, [data]);

  async function save() {
    const n = Number(capacity);
    if (!validCapacity(n)) {
      setMsg({ ok: false, text: `اكتب السعة بالميغابايت، عددًا صحيحًا بين ${num(MIN_CAPACITY_MB)} و${num(MAX_CAPACITY_MB)}.` });
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const saved = await saveCapacity(n);
      setFresh(saved);
      setCapacity(String(saved.capacityMb));
      setMsg({ ok: true, text: `تم الحفظ. السعة الآن ${saved.capacity}، والمستعمل ${saved.percent}%.` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'تعذّر الحفظ.' });
    } finally {
      setSaving(false);
    }
  }

  const lvl = d ? LEVEL[d.level] : null;
  const width = d ? Math.max(2, Math.min(100, d.percent)) : 0;

  return (
    <section id="db-size" className="surface flex scroll-mt-20 flex-col gap-4 rounded-2xl p-5 shadow-card">
      <div>
        <h2 className="text-base font-bold">مساحة قاعدة البيانات</h2>
        <p className="mt-1 text-sm text-muted">
          إن امتلأ القرص يتوقف المتجر عن قبول الطلبات. يصلك تنبيه في صندوق الإشعارات عند {d?.thresholds.warn ?? 70}%
          وتنبيه عاجل عند {d?.thresholds.urgent ?? 85}%. لا يُحذف شيء تلقائيًا.
        </p>
      </div>

      {error && <Notice text={error} />}
      {loading && !d && <p className="text-sm text-muted">جارٍ التحميل…</p>}

      {d && lvl && (
        <>
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <span className={`text-sm font-bold ${lvl.text}`}>{lvl.label}</span>
              <span className="tnum text-sm font-bold">
                {d.percent}% <span className="font-normal text-muted">({d.size} من {d.capacity})</span>
              </span>
            </div>
            <div
              className="surface-2 h-3 w-full overflow-hidden rounded-full"
              role="progressbar"
              aria-label="نسبة امتلاء قاعدة البيانات"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(d.percent)}
            >
              <div className={`h-full rounded-full transition-all ${lvl.bar}`} style={{ width: `${width}%` }} />
            </div>
            {d.level !== 'ok' && (
              <Notice
                tone={d.level === 'urgent' ? 'bad' : 'warn'}
                text="زد مساحة القرص من Northflank، ثم حدّث السعة هنا. الإيصالات لا تُحذف أبدًا."
              />
            )}
          </div>

          {d.tables.length > 0 && (
            <div>
              <h3 className="text-sm font-bold">أكبر الجداول</h3>
              <ul className="mt-2 flex flex-col divide-y divide-[rgb(var(--line))]">
                {d.tables.slice(0, 6).map((t) => (
                  <li key={t.table} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <span className="min-w-0 truncate">
                      {t.label ?? <span dir="ltr">{t.table}</span>}
                      <span className="tnum text-xs text-muted"> · {num(t.rows)} صف</span>
                    </span>
                    <span className="tnum flex-none font-semibold">{arBytes(t.bytes)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <label htmlFor="db-capacity" className="text-sm font-bold">
              سعة القرص (ميغابايت)
            </label>
            <p className="mt-0.5 text-xs text-muted">
              عدّلها إذا زدت حجم القرص من Northflank (4096 = 4 غ.ب). النِّسب والتنبيهات تُحسب منها.
            </p>
            <div className="mt-2 flex gap-2">
              <input
                id="db-capacity"
                dir="ltr"
                inputMode="numeric"
                value={capacity}
                onChange={(e) => {
                  setCapacity(e.target.value.replace(/[^\d]/g, ''));
                  setMsg(null);
                }}
                className="surface-2 hairline min-w-0 flex-1 rounded-xl border px-3.5 py-2.5 text-[15px] outline-none transition focus:border-teal"
              />
              <button
                type="button"
                onClick={save}
                disabled={saving || capacity === String(d.capacityMb)}
                className="inline-flex min-h-11 items-center justify-center rounded-xl bg-teal px-4 py-2 text-sm font-bold text-white transition hover:bg-teal-deep disabled:opacity-50"
              >
                {saving ? 'جارٍ الحفظ…' : 'حفظ'}
              </button>
            </div>
            {msg && <p className={`mt-2 text-xs font-bold ${msg.ok ? 'text-ok' : 'text-bad'}`}>{msg.text}</p>}
          </div>

          <div className="flex items-center justify-between gap-3 text-xs text-muted">
            <span>
              آخر فحص تلقائي: {d.lastCheck ? `${dateTime(d.lastCheck.at)} (${d.lastCheck.percent}%)` : 'لم يُجرَ بعد'}
            </span>
            <button
              type="button"
              onClick={() => {
                setFresh(null);
                reload();
              }}
              className="font-bold text-teal hover:underline"
            >
              تحديث
            </button>
          </div>
        </>
      )}
    </section>
  );
}
