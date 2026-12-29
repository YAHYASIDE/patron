'use client';

import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { createPasskey, passkeyCancelled, passkeySupported } from '@/lib/passkey';
import Notice from '@/components/Notice';

type Passkey = { id: string; deviceName: string | null; createdAt: string; lastUsedAt: string | null };

/**
 * بصمة الإصبع (أندرويد) وبصمة الوجه (آيفون) للدخول إلى لوحة التحكم: تُضاف من الجهاز نفسه،
 * ثم يكفي زر «الدخول بالبصمة» في صفحة الدخول. البصمة لا تغادر الهاتف.
 */
export default function PasskeysCard() {
  const { data, reload } = useFetch<Passkey[]>('/auth/passkeys', { live: false });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [supported, setSupported] = useState(true);
  useEffect(() => setSupported(passkeySupported()), []);

  async function add() {
    setBusy(true);
    setMsg(null);
    try {
      const { challengeId, options } = await api.post<{ challengeId: string; options: Record<string, unknown> }>(
        '/auth/passkeys/register/options',
      );
      const response = await createPasskey(options);
      await api.post('/auth/passkeys/register/verify', { challengeId, response });
      setMsg({ ok: true, text: 'أُضيفت البصمة. يمكنك الآن الدخول بها من صفحة الدخول على هذا الجهاز.' });
      reload();
    } catch (e) {
      if (!passkeyCancelled(e)) {
        setMsg({
          ok: false,
          text:
            e instanceof ApiError
              ? e.code === 'PASSKEY_EXISTS'
                ? 'بصمة هذا الجهاز مضافة من قبل.'
                : e.message
              : 'تعذّر إضافة البصمة على هذا الجهاز.',
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove(p: Passkey) {
    if (!confirm(`حذف البصمة «${p.deviceName ?? 'جهاز'}»؟ لن يدخل بها هذا الجهاز بعد الآن.`)) return;
    try {
      await api.del(`/auth/passkeys/${p.id}`);
      reload();
    } catch {
      setMsg({ ok: false, text: 'تعذّر حذف البصمة.' });
    }
  }

  return (
    <section className="surface rounded-2xl p-5 shadow-card">
      <h2 className="text-base font-bold">البصمة وبصمة الوجه</h2>
      <p className="mt-1 text-sm text-muted">
        ادخل إلى لوحة التحكم ببصمة الإصبع (أندرويد) أو بصمة الوجه (آيفون) بدل كلمة المرور. أضفها من كل جهاز تستعمله.
      </p>

      {data && data.length > 0 && (
        <ul className="mt-4 flex flex-col divide-y divide-[rgb(var(--line))]">
          {data.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
              <div className="min-w-0">
                <div className="truncate font-semibold">{p.deviceName ?? 'جهاز'}</div>
                <div className="text-xs text-muted">
                  أُضيفت {dateTime(p.createdAt)}
                  {p.lastUsedAt && ` · آخر دخول ${dateTime(p.lastUsedAt)}`}
                </div>
              </div>
              <button type="button" onClick={() => remove(p)} className="shrink-0 text-sm font-bold text-bad hover:underline">
                حذف
              </button>
            </li>
          ))}
        </ul>
      )}

      {supported ? (
        <button
          type="button"
          onClick={add}
          disabled={busy}
          className="mt-4 rounded-xl bg-teal px-5 py-2.5 text-sm font-bold text-white transition hover:bg-teal-deep disabled:opacity-60"
        >
          {busy ? 'جارٍ الإضافة…' : 'أضف بصمة هذا الجهاز'}
        </button>
      ) : (
        <p className="mt-4 text-sm text-muted">هذا المتصفح لا يدعم البصمة. جرّب Chrome على أندرويد أو Safari على آيفون.</p>
      )}

      {msg && (
        <div className="mt-3">
          <Notice tone={msg.ok ? 'ok' : 'bad'} text={msg.text} />
        </div>
      )}
    </section>
  );
}
