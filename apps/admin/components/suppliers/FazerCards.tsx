'use client';

/**
 * ربط FazerCards وحالته (https://reseller.fazercards.com). ملف مستقل عن SupplierTools حتى تبقى تعديلات
 * المورّدين الآخرين منفصلة. الربط لا يشتري شيئًا، ولا يوجد عند FazerCards منتج تجريبي، فالفحص بالرصيد.
 */

import { useState } from 'react';
import Notice from '@/components/Notice';
import { Chip, Sheet } from '@/components/IntelBits';
import { money, suppliers, type SupplierStatus } from '@/lib/suppliers';
import { errText, Fact } from '@/components/suppliers/SupplierTools';

export function FazerCardsConnect({ onDone, reconnect = false }: { onDone: (s: SupplierStatus) => void; reconnect?: boolean }) {
  const [apiKey, setApiKey] = useState('');
  const [limit, setLimit] = useState('20');
  const [alert, setAlert] = useState('10');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const s = await suppliers.connect({
        code: 'fazercards',
        apiKey: apiKey.trim(),
        ...(!reconnect && limit.trim() && { dailyLimit: Number(limit) }),
        ...(!reconnect && alert.trim() && { lowBalanceAlert: Number(alert) }),
      });
      setApiKey('');
      onDone(s);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const field = 'min-h-11 rounded-xl border border-line bg-transparent px-3';
  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div>
        <h2 className="text-lg font-extrabold">{reconnect ? 'تغيير مفتاح FazerCards' : 'ربط حساب FazerCards (بطاقات وشحن ومفاتيح ألعاب)'}</h2>
        <ol className="mt-2 list-decimal space-y-1 ps-5 text-sm text-muted">
          <li>
            افتح حسابك في <bdi dir="ltr">reseller.fazercards.com</bdi> ثم صفحة الملف الشخصي (Profile) وأنشئ مفتاح API (يبدأ بـ<bdi dir="ltr">fc_</bdi>).
          </li>
          <li>الصقه هنا. يُحفظ مشفّرًا ولا يظهر مرة أخرى. لا ترسله في أي محادثة ولا تشاركه مع أحد، ولا تستعمل رابط MCP مكانه.</li>
          <li>الشراء عندهم يحتاج اشتراكًا شهريًا مفعّلًا ورصيدًا بالدولار في حسابهم. الربط وحده لا يشتري شيئًا.</li>
        </ol>
      </div>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        مفتاح API
        <input type="password" autoComplete="off" dir="ltr" value={apiKey} onChange={(e) => setApiKey(e.target.value)} className={field} />
      </label>
      {!reconnect && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Num label="حد الصرف اليومي (بالدولار)" value={limit} onChange={setLimit} hint="بعده يتوقف الشراء التلقائي حتى الغد." />
          <Num label="نبّهني إذا قلّ الرصيد عن" value={alert} onChange={setAlert} hint="يصلك تنبيه في الجرس." />
        </div>
      )}
      {err && <Notice text={err} />}
      <button
        disabled={busy || apiKey.trim().length < 8}
        onClick={save}
        className="min-h-11 rounded-xl bg-teal px-5 font-bold text-white transition hover:bg-teal-deep disabled:opacity-50 sm:self-start"
      >
        {busy ? 'جار الربط…' : 'ربط الحساب'}
      </button>
    </section>
  );
}

function Num({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint: string }) {
  return (
    <label className="flex flex-col gap-1 text-sm font-semibold">
      {label}
      <input
        inputMode="decimal"
        dir="ltr"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ''))}
        className="min-h-11 rounded-xl border border-line bg-transparent px-3"
      />
      <span className="text-xs font-normal text-muted">{hint}</span>
    </label>
  );
}

/** سبب عدم الاتصال بكلمات يتصرّف بها المالك. */
function problemText(p: SupplierStatus['problem']): string {
  const code = p?.code ? ` (${p.code})` : '';
  switch (p?.reason) {
    case 'invalid_token':
      return `FazerCards رفض المفتاح${code}. أنشئ مفتاحًا جديدًا من الملف الشخصي عندهم وانسخه كاملًا، ثم «تغيير المفتاح».`;
    case 'forbidden':
      return `FazerCards رفض الطلب${code}. غالبًا الاشتراك الشهري غير مفعّل أو الحساب موقوف؛ راجع صفحة الاشتراك عندهم.`;
    case 'timeout':
      return 'FazerCards لم يرد في الوقت المحدد. أعد المحاولة بعد دقائق.';
    case 'unreachable':
      return 'خادم المتجر لم يستطع الوصول إلى FazerCards. أعد المحاولة بعد دقائق، وإن تكرر فأخبر من يدير المتجر تقنيًا.';
    case 'supplier_error':
      return `FazerCards عنده عطل الآن${code}. أعد المحاولة لاحقًا.`;
    default:
      return `FazerCards لم يقبل المفتاح أو لا يرد الآن${code}. اربط الحساب بمفتاحك.`;
  }
}

export function FazerCardsStatus({ s, onChange }: { s: SupplierStatus; onChange: (s: SupplierStatus) => void }) {
  const [rekey, setRekey] = useState(false);
  const [toggling, setToggling] = useState(false);
  const cur = s.balance?.currency ?? '';
  const low = s.balance && s.lowBalanceAlert !== null && s.balance.balance < s.lowBalanceAlert;

  async function toggle() {
    setToggling(true);
    try {
      onChange(await suppliers.limits(s.id, { isActive: !s.isActive }));
    } finally {
      setToggling(false);
    }
  }

  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-extrabold">FazerCards</h2>
          {s.connected ? <Chip label="متصل" cls="bg-ok/12 text-ok" /> : <Chip label="غير متصل" cls="bg-bad/10 text-bad" />}
          {!s.isActive && <Chip label="موقوف" cls="bg-ink-400/15 text-muted" />}
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={toggle} disabled={toggling} className="min-h-10 rounded-xl border border-line px-4 text-sm font-bold">
            {s.isActive ? 'إيقاف المورّد' : 'تشغيل المورّد'}
          </button>
          <button onClick={() => setRekey(true)} className="min-h-10 rounded-xl border border-line px-4 text-sm font-bold">
            {s.connected ? 'تغيير المفتاح' : 'ربط المفتاح'}
          </button>
        </div>
      </div>

      {!s.connected && <Notice text={problemText(s.problem)} />}

      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Fact k="الرصيد" v={s.balance ? money(s.balance.balance, cur) : '—'} warn={!!low} />
        <Fact k="صُرف اليوم" v={money(s.spentToday, cur)} />
        <Fact k="حد الصرف اليومي" v={s.dailyLimit === null ? 'بلا حد' : money(s.dailyLimit, cur)} />
        <Fact k="منتجات مربوطة" v={String(s.linkedProducts)} />
      </dl>
      {low && <p className="rounded-lg bg-warn/10 px-3 py-2 text-sm font-semibold text-warn">الرصيد منخفض: اشحن حسابك عند FazerCards.</p>}
      <p className="text-sm text-muted">
        لا يوجد عند FazerCards منتج تجريبي، فلا «طلب تجريبي» هنا: ظهور الرصيد يعني أن المفتاح يعمل. كل منتج تربطه يبدأ والتسليم
        التلقائي مطفأ حتى تفعّله أنت.
      </p>

      {rekey && (
        <Sheet title={s.connected ? 'تغيير مفتاح FazerCards' : 'ربط مفتاح FazerCards'} onClose={() => setRekey(false)}>
          <FazerCardsConnect
            reconnect={s.connected}
            onDone={(n) => {
              setRekey(false);
              onChange(n);
            }}
          />
        </Sheet>
      )}
    </section>
  );
}
