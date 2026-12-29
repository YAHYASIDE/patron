'use client';

import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import Notice from '@/components/Notice';

type Setup = { secret: string; otpauthUrl: string };

const INPUT =
  'surface-2 hairline rounded-xl border px-3.5 py-2.5 text-[15px] outline-none transition focus:border-teal';
const PRIMARY =
  'rounded-xl bg-teal px-5 py-2.5 text-sm font-bold text-white transition hover:bg-teal-deep disabled:opacity-60';
const SECONDARY = 'surface-2 hairline rounded-xl border px-5 py-2.5 text-sm font-bold transition hover:border-teal disabled:opacity-60';

const errorText = (e: unknown, fallback: string) =>
  e instanceof ApiError
    ? e.code === 'TOTP_INVALID'
      ? 'رمز التحقق غير صحيح.'
      : e.code === 'WRONG_PASSWORD'
        ? 'كلمة المرور غير صحيحة.'
        : e.message
    : fallback;

/**
 * التحقق بخطوتين لحساب الموظف: تطبيق مصادقة على الهاتف يعطي رمزًا من 6 أرقام يُطلب
 * بعد كلمة المرور عند الدخول. الرابط `otpauth://` يفتح التطبيق مباشرة على الهاتف.
 */
export default function TwoFactorCard({
  enabled,
  backupLeft,
  onChanged,
}: {
  enabled: boolean;
  backupLeft?: number;
  onChanged: () => void;
}) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function start() {
    setBusy(true);
    setMsg(null);
    try {
      setSetup(await api.post<Setup>('/auth/2fa/setup'));
      setCode('');
    } catch (e) {
      setMsg({ ok: false, text: errorText(e, 'تعذّر بدء التفعيل.') });
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api.post<{ backupCodes: string[] }>('/auth/2fa/enable', { code: code.replace(/\s+/g, '') });
      setBackupCodes(res.backupCodes);
      setSetup(null);
      setCode('');
    } catch (e) {
      setMsg({ ok: false, text: errorText(e, 'تعذّر التفعيل.') });
    } finally {
      setBusy(false);
    }
  }

  async function copyCodes() {
    if (!backupCodes) return;
    try {
      await navigator.clipboard.writeText(backupCodes.join('\n'));
      setCopied(true);
    } catch {
      setMsg({ ok: false, text: 'تعذّر النسخ؛ انسخ الرموز يدويًا.' });
    }
  }

  function finish() {
    setBackupCodes(null);
    setCopied(false);
    setMsg({ ok: true, text: 'تم تفعيل التحقق بخطوتين.' });
    onChanged();
  }

  async function turnOff() {
    setBusy(true);
    setMsg(null);
    try {
      await api.post('/auth/2fa/disable', { password, code: code.replace(/\s+/g, '').toLowerCase() });
      setDisabling(false);
      setPassword('');
      setCode('');
      setMsg({ ok: true, text: 'تم إيقاف التحقق بخطوتين.' });
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: errorText(e, 'تعذّر الإيقاف.') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="surface rounded-2xl p-5 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold">التحقق بخطوتين</h2>
        <span
          className={`rounded-full px-3 py-1 text-xs font-bold ${
            enabled && !backupCodes ? 'bg-ok/10 text-ok' : 'surface-2 text-muted'
          }`}
        >
          {enabled && !backupCodes ? 'مفعّل' : 'غير مفعّل'}
        </span>
      </div>
      <p className="mt-1 text-sm text-muted">
        بعد كلمة المرور يُطلب رمز من 6 أرقام من تطبيق مصادقة على هاتفك (Google Authenticator أو Microsoft
        Authenticator أو غيرهما)، فلا تكفي كلمة المرور وحدها لمن عرفها.
      </p>

      {backupCodes ? (
        <div className="mt-4 flex flex-col gap-3">
          <Notice tone="warn" text="احفظها في مكان آمن؛ تظهر مرة واحدة. كل رمز يُستعمل مرة واحدة بدل رمز التطبيق إن فقدت هاتفك." />
          <ul dir="ltr" className="surface-2 hairline grid grid-cols-2 gap-2 rounded-xl border p-4 font-mono text-[15px]">
            {backupCodes.map((c) => (
              <li key={c} className="select-all text-center">
                {c}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button onClick={copyCodes} className={SECONDARY}>
              {copied ? 'نُسخت ✓' : 'نسخ الرموز'}
            </button>
            <button onClick={finish} className={PRIMARY}>
              حفظتها
            </button>
          </div>
        </div>
      ) : enabled ? (
        <div className="mt-4 flex flex-col gap-3">
          {typeof backupLeft === 'number' && (
            <p className="text-sm text-muted">
              الرموز الاحتياطية الباقية: <b>{backupLeft}</b>
            </p>
          )}
          {disabling ? (
            <div className="flex flex-col gap-2">
              <input
                type="password"
                autoComplete="current-password"
                placeholder="كلمة المرور"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={INPUT}
              />
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="رمز التحقق أو رمز احتياطي"
                dir="ltr"
                maxLength={12}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className={`${INPUT} text-center`}
              />
              <div className="flex flex-wrap gap-2">
                <button onClick={turnOff} disabled={busy || !password || !code.trim()} className={PRIMARY}>
                  {busy ? 'جارٍ…' : 'تأكيد الإيقاف'}
                </button>
                <button
                  onClick={() => {
                    setDisabling(false);
                    setPassword('');
                    setCode('');
                  }}
                  className={SECONDARY}
                >
                  إلغاء
                </button>
              </div>
            </div>
          ) : (
            <div>
              <button onClick={() => setDisabling(true)} className={SECONDARY}>
                إيقاف
              </button>
            </div>
          )}
        </div>
      ) : setup ? (
        <div className="mt-4 flex flex-col gap-3">
          <p className="text-sm">١. افتح الرابط على هاتفك ليضيف تطبيق المصادقة الحساب، أو أدخل السر يدويًا فيه.</p>
          <a href={setup.otpauthUrl} className={`${PRIMARY} self-start`}>
            فتح في تطبيق المصادقة
          </a>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted">السر (للإدخال اليدوي)</span>
            <code dir="ltr" className="surface-2 hairline select-all break-all rounded-xl border px-3.5 py-2.5 text-center font-mono text-[15px]">
              {setup.secret}
            </code>
          </div>
          <p className="text-sm">٢. اكتب الرمز الذي يظهر في التطبيق للتأكيد.</p>
          <div className="flex gap-2">
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="123456"
              dir="ltr"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              className={`${INPUT} min-w-0 flex-1 text-center tracking-[0.3em]`}
            />
            <button onClick={confirm} disabled={busy || code.length !== 6} className={PRIMARY}>
              {busy ? 'جارٍ…' : 'تأكيد'}
            </button>
          </div>
          <button onClick={() => setSetup(null)} className="self-start text-sm text-muted underline">
            إلغاء
          </button>
        </div>
      ) : (
        <div className="mt-4">
          <button onClick={start} disabled={busy} className={PRIMARY}>
            {busy ? 'جارٍ…' : 'تفعيل'}
          </button>
        </div>
      )}

      {msg && <p className={`mt-3 text-sm font-semibold ${msg.ok ? 'text-ok' : 'text-bad'}`}>{msg.text}</p>}
    </section>
  );
}
