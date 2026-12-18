'use client';

/**
 * ربط Bulk Epin وحالته (طلب المالك، 18 ديسمبر 2026): مفتاح API واحد يُحفظ مشفّرًا، والرصيد بالدولار.
 * لا يوفّر المورّد طلبًا تجريبيًا، فلا زر تجربة هنا: الربط نفسه يتحقق من المفتاح بقراءة الرصيد.
 */

import { useState } from 'react';
import Notice from '@/components/Notice';
import { Chip, Sheet } from '@/components/IntelBits';
import { money, suppliers, type SupplierStatus } from '@/lib/suppliers';
import { errText, Fact, NumberField, type CatalogKind } from './SupplierTools';

/** أنواع كتالوج Bulk Epin التي يُشترى منها آليًا. */
export const BULKEPIN_KINDS: CatalogKind[] = [
  { value: 'topups', label: 'شحن مباشر للألعاب' },
  { value: 'giftcards', label: 'بطاقات هدايا' },
  { value: 'gamekeys', label: 'مفاتيح ألعاب' },
];

export function BulkEpinConnect({ onDone, reconnect = false }: { onDone: (s: SupplierStatus) => void; reconnect?: boolean }) {
  const [key, setKey] = useState('');
  const [limit, setLimit] = useState('20');
  const [alert, setAlert] = useState('10');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const s = await suppliers.connect({
        code: 'bulkepin',
        apiKey: key.trim(),
        ...(limit.trim() && { dailyLimit: Number(limit) }),
        ...(alert.trim() && { lowBalanceAlert: Number(alert) }),
      });
      setKey('');
      onDone(s);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div>
        <h2 className="text-lg font-extrabold">{reconnect ? 'تغيير مفتاح Bulk Epin' : 'ربط حساب Bulk Epin'}</h2>
        <p className="mt-1 text-sm text-muted">انسخ المفتاح من لوحة Bulk Epin ← منطقة المطوّرين، ولا ترسله في أي محادثة.</p>
        <ol className="mt-2 list-decimal space-y-1 ps-5 text-sm text-muted">
          <li>
            سجّل الدخول في <bdi dir="ltr">bulkepin.com</bdi> وافتح «API &amp; Keys» ثم أنشئ مفتاحًا جديدًا.
          </li>
          <li>الصقه هنا. يُحفظ مشفّرًا ولا يظهر مرة أخرى.</li>
          <li>الشراء من رصيدك المدفوع مسبقًا عندهم بالدولار، فاشحن رصيدًا صغيرًا أولًا.</li>
        </ol>
      </div>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        مفتاح API
        <input
          type="password"
          autoComplete="off"
          dir="ltr"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          className="min-h-11 rounded-xl border border-line bg-transparent px-3"
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField label="حد الصرف اليومي (بالدولار)" value={limit} onChange={setLimit} hint="بعده يتوقف الشراء التلقائي حتى الغد." />
        <NumberField label="نبّهني إذا قلّ الرصيد عن" value={alert} onChange={setAlert} hint="يصلك تنبيه في الجرس." />
      </div>
      <p className="rounded-lg bg-ink-400/5 px-3 py-2 text-xs text-muted">
        الربط لا يربط أي منتج ولا يشتري شيئًا. بعده قارن الأسعار، ثم اربط ما تريد من صفحة المورّد، والتسليم التلقائي يبقى مطفأً حتى تفعّله.
      </p>
      {err && <Notice text={err} />}
      <button
        disabled={busy || key.trim().length < 8}
        onClick={save}
        className="min-h-11 rounded-xl bg-teal px-5 font-bold text-white transition hover:bg-teal-deep disabled:opacity-50 sm:self-start"
      >
        {busy ? 'جار الربط…' : 'ربط الحساب'}
      </button>
    </section>
  );
}

/** سبب عدم اتصال Bulk Epin بكلمات يتصرّف بها المالك (رمز المورّد بين قوسين). */
function problemText(p: SupplierStatus['problem']): string {
  const code = p?.code ? ` (${p.code})` : '';
  switch (p?.reason) {
    case 'invalid_token':
      return `Bulk Epin رفض المفتاح${code}. أنشئ مفتاحًا جديدًا من «API & Keys» عندهم وانسخه كاملًا، ثم «تغيير المفتاح».`;
    case 'forbidden':
      return `Bulk Epin رفض الطلب${code}: قد تكون محفظتك عندهم موقوفة. راجع حسابك أو دعمهم.`;
    case 'timeout':
      return 'Bulk Epin لم يرد في الوقت المحدد. أعد المحاولة بعد دقائق.';
    case 'unreachable':
      return 'خادم المتجر لم يستطع الوصول إلى Bulk Epin. أعد المحاولة بعد دقائق، وإن تكرر فأخبر من يدير المتجر تقنيًا.';
    case 'supplier_error':
      return `Bulk Epin عنده عطل الآن${code}. أعد المحاولة لاحقًا.`;
    default:
      return `Bulk Epin لم يقبل المفتاح أو لا يرد الآن${code}. تأكد من المفتاح ثم أعد الربط.`;
  }
}

export function BulkEpinStatus({ s, onChange }: { s: SupplierStatus; onChange: (s: SupplierStatus) => void }) {
  const [rekey, setRekey] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cur = s.balance?.currency ?? 'USD';
  const low = s.balance && s.lowBalanceAlert !== null && s.balance.balance < s.lowBalanceAlert;

  async function toggle() {
    setToggling(true);
    setErr(null);
    try {
      onChange(await suppliers.limits(s.id, { isActive: !s.isActive }));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setToggling(false);
    }
  }

  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-extrabold">Bulk Epin</h2>
          {s.connected ? <Chip label="متصل" cls="bg-ok/12 text-ok" /> : <Chip label="غير متصل" cls="bg-bad/10 text-bad" />}
          {!s.isActive && <Chip label="موقوف" cls="bg-ink-400/15 text-muted" />}
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={toggle} disabled={toggling} className="min-h-10 rounded-xl border border-line px-4 text-sm font-bold">
            {s.isActive ? 'إيقاف المورّد' : 'تشغيل المورّد'}
          </button>
          <button onClick={() => setRekey(true)} className="min-h-10 rounded-xl border border-line px-4 text-sm font-bold">
            تغيير المفتاح
          </button>
        </div>
      </div>

      {!s.connected && <Notice text={problemText(s.problem)} />}
      {err && <Notice text={err} />}

      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Fact k="الرصيد" v={s.balance ? money(s.balance.balance, cur) : '—'} warn={!!low} />
        <Fact k="صُرف اليوم" v={money(s.spentToday, cur)} />
        <Fact k="حد الصرف اليومي" v={s.dailyLimit === null ? 'بلا حد' : money(s.dailyLimit, cur)} />
        <Fact k="منتجات مربوطة" v={String(s.linkedProducts)} />
      </dl>
      {low && <p className="rounded-lg bg-warn/10 px-3 py-2 text-sm font-semibold text-warn">الرصيد منخفض: اشحن حسابك عند Bulk Epin.</p>}
      <p className="rounded-xl bg-ink-400/5 p-3 text-sm text-muted">
        لا يوفّر Bulk Epin طلبًا تجريبيًا، فالتحقق من الربط هو قراءة الرصيد أعلاه. كل طلب شراء يحمل مفتاحًا لا يتكرر، فإعادة المحاولة بعد انقطاع
        لا تخصم مرتين.
      </p>

      {rekey && (
        <Sheet title="تغيير مفتاح Bulk Epin" onClose={() => setRekey(false)}>
          <BulkEpinConnect
            reconnect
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
