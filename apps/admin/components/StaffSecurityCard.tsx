'use client';

import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import Notice from '@/components/Notice';

type Staff = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  roles: string[];
  twoFaEnabled: boolean;
  passkeyCount: number;
  lastLoginAt: string | null;
  isBlocked: boolean;
};

/**
 * حماية دخول الموظفين، للمالك وحده: من فعّل التحقق بخطوتين ومن أضاف بصمة، وزر إلغاء
 * التحقق لموظف فقد هاتفه (يدخل بعدها بكلمة المرور ويعيد التفعيل). لغير المالك لا تظهر.
 */
export default function StaffSecurityCard() {
  const { data, error, reload } = useFetch<Staff[]>('/admin/users/staff-security', { live: false });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // الخادم يرد 403 لغير المالك: البطاقة لا تظهر أصلًا
  if (error || !data) return null;

  async function reset(s: Staff) {
    const who = s.fullName || s.email || s.phone || 'هذا الموظف';
    if (!confirm(`إلغاء التحقق بخطوتين عن «${who}»؟ سيدخل بكلمة المرور وحدها حتى يعيد تفعيله.`)) return;
    setBusyId(s.id);
    setMsg(null);
    try {
      await api.post(`/admin/users/${s.id}/2fa/reset`);
      setMsg({ ok: true, text: `أُلغي التحقق بخطوتين عن «${who}».` });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'تعذّر الإلغاء.' });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="surface rounded-2xl p-5 shadow-card">
      <h2 className="text-base font-bold">حماية دخول الموظفين</h2>
      <p className="mt-1 text-sm text-muted">من فعّل التحقق بخطوتين ومن أضاف بصمة. ألغِ التحقق لموظف فقد هاتفه.</p>

      <ul className="mt-4 flex flex-col divide-y divide-[rgb(var(--line))]">
        {data.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <div className="min-w-0">
              <div className="truncate font-semibold">
                {s.fullName || '—'}
                {s.isBlocked && <span className="ms-2 text-xs font-bold text-bad">موقوف</span>}
              </div>
              <div className="truncate text-xs text-muted" dir="ltr">
                {s.email ?? s.phone ?? ''}
              </div>
              <div className="mt-1 flex flex-wrap gap-1.5 text-xs">
                <span className={`rounded-full px-2 py-0.5 font-bold ${s.twoFaEnabled ? 'bg-ok/10 text-ok' : 'surface-2 text-muted'}`}>
                  {s.twoFaEnabled ? 'التحقق بخطوتين مفعّل' : 'بلا تحقق بخطوتين'}
                </span>
                <span className="surface-2 rounded-full px-2 py-0.5 text-muted">
                  {s.passkeyCount ? `بصمات: ${s.passkeyCount}` : 'بلا بصمة'}
                </span>
                <span className="surface-2 rounded-full px-2 py-0.5 text-muted">{s.roles.join('، ')}</span>
              </div>
              {s.lastLoginAt && <div className="mt-1 text-xs text-muted">آخر دخول {dateTime(s.lastLoginAt)}</div>}
            </div>
            {s.twoFaEnabled && (
              <button
                type="button"
                onClick={() => reset(s)}
                disabled={busyId === s.id}
                className="shrink-0 rounded-xl border border-bad/40 px-4 py-2 text-sm font-bold text-bad transition hover:bg-bad/10 disabled:opacity-60"
              >
                {busyId === s.id ? 'جارٍ الإلغاء…' : 'إلغاء التحقق بخطوتين'}
              </button>
            )}
          </li>
        ))}
      </ul>

      {msg && (
        <div className="mt-3">
          <Notice tone={msg.ok ? 'ok' : 'bad'} text={msg.text} />
        </div>
      )}
    </section>
  );
}
