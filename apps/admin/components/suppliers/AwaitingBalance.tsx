'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import { money, num } from '@/lib/format';
import Notice from '@/components/Notice';
import { Chip, ConfirmDialog, Empty } from '@/components/IntelBits';

/** إعداد التسليم المؤجَّل كما يعيده الخادم (catalog/deferred.ts). */
type DeferredSettings = { enabled: boolean; timeoutMinutes: number; maxOpenItems: number; maxOpenValueUsd: number };
type AwaitingItem = {
  id: string;
  orderId: string;
  orderNumber: string;
  productNameAr: string;
  quantity: number;
  saleUsd: number;
  needUsd: number;
  deadline: string | null;
  fundedNow: boolean;
  /** في طلبه استرجاع يدوي غير مربوط بالبند: لا تسليم ولا استرجاع آلي، يحسمه الموظف من صفحة الطلب. */
  staffRefund?: boolean;
};
type Batch = {
  providerId: string | null;
  code: string | null;
  name: string | null;
  balanceUsd: number | null;
  items: AwaitingItem[];
  saleUsd: number;
  needUsd: number;
  shortUsd: number;
  requiredBalanceUsd?: number;
  firstDeadline: string | null;
};
type BalanceFailureRow = {
  id: string; orderId: string; orderNumber: string; productNameAr: string;
  providerId: string | null; name: string; code: string; requiredUsd: number | null;
  share: number; previousShortUsd: number | null; balanceUsd: number | null; shortUsd: number | null;
};
type Overview = {
  settings: DeferredSettings;
  /** pausedItems: منها ما بيع فوريًا ثم نفد الرصيد عند الشراء (يُحسب في الحدّين). */
  load: { items: number; valueUsd: number; pausedItems?: number };
  batches: Batch[];
  now: string;
};

/** الدقائق الباقية حتى الموعد (0 إن مرّ). */
function minutesLeft(iso: string | null, now: number): number | null {
  if (!iso) return null;
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 60_000));
}

/**
 * «بانتظار الرصيد» (قرار المالك، 19 ديسمبر 2026): بنود دُفعت ولم يكفِ لها رصيد أي مورّد، فلم تُرسل إلى أي مورّد. لكل مورّد:
 * المبلغ الذي يكفي شحنه والوقت الباقي، ولكل بند «سلّم الآن» (إن كفى الرصيد) و«استرجع الآن إلى المحفظة». يتحدّث كل 30 ثانية.
 */
export function AwaitingBalance() {
  const { data, error, reload } = useFetch<Overview>('/admin/deferred', { live: 30_000 });
  const failures = useFetch<BalanceFailureRow[]>('/admin/deferred/balance-failures', { live: 30_000 });
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [ask, setAsk] = useState<AwaitingItem | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  async function act(item: AwaitingItem, kind: 'deliver' | 'refund') {
    setBusy(item.id);
    setMsg(null);
    try {
      await api.post(`/admin/deferred/items/${item.id}/${kind}`);
      setMsg({
        ok: true,
        text: kind === 'deliver' ? `أُرسل «${item.productNameAr}» إلى المورّد.` : `أُعيد ثمن «${item.productNameAr}» إلى محفظة الزبون.`,
      });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'تعذّر التنفيذ. حاول مجددًا.' });
    } finally {
      setBusy(null);
    }
  }

  const batches = data?.batches ?? [];
  const total = batches.reduce((n, b) => n + b.items.length, 0);
  return (
    <section id="awaiting" className="surface flex flex-col gap-4 rounded-2xl p-5 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">بانتظار الرصيد{total > 0 ? ` (${num(total)})` : ''}</h2>
          <p className="mt-1 text-sm text-muted">
            طلبات دُفعت ولم يكفِ لها رصيد أي مورّد، فلم تُرسل إلى أي مورّد. اشحن المبلغ المذكور فتُسلَّم وحدها خلال دقيقة، وإلا يعود
            ثمنها إلى محفظة الزبون تلقائيًا عند انتهاء المهلة.
          </p>
        </div>
        {data && (
          <Chip
            label={`مفتوح: ${num(data.load.items)} / ${num(data.settings.maxOpenItems)} بند · ${money(data.load.valueUsd)} / ${money(data.settings.maxOpenValueUsd)}${data.load.pausedItems ? ` · منها ${num(data.load.pausedItems)} بيعت فورية ثم نفد الرصيد` : ''}`}
            cls="bg-ink-400/10 text-muted"
          />
        )}
      </div>

      <div id="balance-failures" className="rounded-xl border border-bad/30 p-3">
        <h3 className="font-extrabold text-bad">طلبات مدفوعة فشلت بسبب رصيد المورّد {failures.data?.length ? `(${num(failures.data.length)})` : ''}</h3>
        {failures.error && <Notice text={failures.error} />}
        {!failures.data && !failures.error && <p className="mt-2 text-sm text-muted">جارٍ التحقق…</p>}
        {failures.data?.length === 0 && <p className="mt-2 text-sm text-muted">لا توجد طلبات مدفوعة فاشلة بسبب الرصيد.</p>}
        {failures.data?.map(f => (
          <div key={f.id} className="mt-3 rounded-lg border border-bad/20 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-extrabold">{f.name}</span>
              {f.providerId && <Link href={`/suppliers/${f.providerId}`} className="font-bold text-teal">فتح المورّد</Link>}
            </div>
            <p className="mt-1">{f.productNameAr} · <Link className="font-bold text-teal" href={`/orders/${f.orderId}`}><span dir="ltr">{f.orderNumber}</span></Link></p>
            <p className="mt-1 text-muted">
              {f.share < 1 ? `حد الشراء ${num(f.share * 100)}% من الرصيد. ` : ''}
              {f.requiredUsd !== null && `الرصيد المطلوب: ${money(f.requiredUsd)}. `}
              {f.balanceUsd !== null ? `الرصيد الحالي: ${money(f.balanceUsd)}.` : 'الرصيد الحالي غير مؤكّد.'}
            </p>
            {f.shortUsd !== null ? <p className="mt-1 font-bold text-bad">{f.shortUsd > 0 ? `الناقص: ${money(f.shortUsd)}` : 'الرصيد يكفي الآن وفق المبلغ المطلوب عند الفشل'}</p> : f.previousShortUsd !== null && <p className="mt-1 font-bold text-bad">كان ينقص {money(f.previousShortUsd)} عند الفشل.</p>}
            <p className="mt-1 text-xs text-muted">طلب فاشل، راجعه من صفحة الطلب قبل أي إعادة محاولة أو استرجاع.</p>
          </div>
        ))}
      </div>
      {error && <Notice text={error} />}
      {msg && <Notice text={msg.text} tone={msg.ok ? 'ok' : 'bad'} />}
      {data && batches.length === 0 && <Empty>لا شيء ينتظر الرصيد الآن.</Empty>}

      {batches.map((b) => {
        const left = minutesLeft(b.firstDeadline, now);
        return (
          <div key={b.providerId ?? 'none'} className="rounded-xl border border-[rgb(var(--line))] p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-extrabold">{b.name ?? 'بلا مورّد مفعّل'}</h3>
                <p className="mt-0.5 text-xs text-muted">
                  {b.providerId
                    ? `الرصيد الآن ${b.balanceUsd === null ? 'غير معروف' : money(b.balanceUsd)} · يلزم ${money(b.needUsd)} لشراء ${num(b.items.length)} بند (الأرخص لهذه المنتجات)`
                    : 'لا رابط مفعّل عند مورّد نشط لهذه البنود: تُسترجع عند الموعد ما لم تُفعّل الرابط.'}
                </p>
                {b.requiredBalanceUsd !== undefined && b.requiredBalanceUsd > b.needUsd && <p className="mt-1 text-xs font-bold text-warn">الرصيد المطلوب مع حد الشراء: {money(b.requiredBalanceUsd)}</p>}
              </div>
              {b.providerId && b.shortUsd > 0 && (
                <span className="rounded-full bg-bad/10 px-3 py-1 text-sm font-extrabold text-bad">
                  اشحن {money(b.shortUsd)} على الأقل{left !== null ? ` خلال ${num(left)} دقيقة` : ''}
                </span>
              )}
              {b.providerId && b.shortUsd === 0 && (
                <span className="rounded-full bg-ok/12 px-3 py-1 text-sm font-bold text-ok">الرصيد يكفي: تُسلَّم خلال دقيقة</span>
              )}
            </div>
            <ul className="mt-3 flex flex-col divide-y divide-[rgb(var(--line))]">
              {b.items.map((it) => {
                const m = minutesLeft(it.deadline, now);
                return (
                  <li key={it.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0">
                      <Link href={`/orders/${it.orderId}`} className="font-bold hover:text-teal">
                        {it.productNameAr} ×{it.quantity}
                      </Link>
                      <p className="text-xs text-muted">
                        <span dir="ltr">{it.orderNumber}</span> · بيع {money(it.saleUsd)} ·{' '}
                        {it.staffRefund
                          ? 'في الطلب استرجاع يدوي: لا تسليم ولا استرجاع آلي، احسمه من صفحة الطلب'
                          : m === null ? 'بلا موعد' : m > 0 ? `يُسترجع بعد ${num(m)} دقيقة` : 'انتهت المهلة: يُسترجع الآن'}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => void act(it, 'deliver')}
                        disabled={busy !== null || !it.fundedNow || !!it.staffRefund}
                        title={it.fundedNow ? undefined : 'لا يكفي رصيد أي مورّد لهذا البند بعد'}
                        className="min-h-10 rounded-xl bg-teal px-3 text-sm font-bold text-white disabled:opacity-45"
                      >
                        {busy === it.id ? 'جارٍ…' : 'سلّم الآن'}
                      </button>
                      <button
                        onClick={() => setAsk(it)}
                        disabled={busy !== null || !!it.staffRefund}
                        className="min-h-10 rounded-xl border border-bad/40 px-3 text-sm font-bold text-bad disabled:opacity-45"
                      >
                        استرجع الآن إلى المحفظة
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}

      {ask && (
        <ConfirmDialog
          title="استرجاع ثمن البند إلى المحفظة الآن؟"
          tone="bad"
          body={<>يعود ثمن «{ask.productNameAr}» ×{ask.quantity} من الطلب {ask.orderNumber} إلى محفظة الزبون، ولا يُشترى من أي مورّد بعدها. يُسجَّل باسمك.</>}
          confirmLabel="نعم، استرجع إلى المحفظة"
          busy={busy !== null}
          onConfirm={() => {
            const it = ask;
            setAsk(null);
            void act(it, 'refund');
          }}
          onCancel={() => setAsk(null)}
        />
      )}
    </section>
  );
}

/** إعداد التسليم المؤجَّل: التشغيل والمهلة والحدّان. كل حفظ يُسجَّل في سجل التدقيق. */
export function DeferredSettingsCard() {
  const { data, error, reload } = useFetch<Overview>('/admin/deferred', { live: false });
  const [timeout, setTimeoutMin] = useState('60');
  const [items, setItems] = useState('20');
  const [value, setValue] = useState('300');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!data) return;
    setTimeoutMin(String(data.settings.timeoutMinutes));
    setItems(String(data.settings.maxOpenItems));
    setValue(String(data.settings.maxOpenValueUsd));
  }, [data]);

  const int = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : null);
  const t = int(timeout);
  const n = int(items);
  const v = int(value);
  const invalid = t === null || n === null || v === null || t < 10 || t > 2880 || n > 1000 || v > 100_000;

  async function save(enabled: boolean, done: string) {
    if (invalid) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.put('/admin/deferred/settings', { enabled, timeoutMinutes: t, maxOpenItems: n, maxOpenValueUsd: v });
      reload();
      setMsg({ ok: true, text: done });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'تعذّر الحفظ. حاول مجددًا.' });
    } finally {
      setBusy(false);
    }
  }

  const on = !!data?.settings.enabled;
  const input = 'surface-2 hairline min-h-11 w-full min-w-0 rounded-xl border px-3 py-2.5 text-base outline-none focus:border-teal';
  return (
    <section className="surface flex flex-col gap-3 rounded-2xl p-5 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">التسليم المؤجَّل</h2>
          <p className="mt-1 text-sm text-muted">
            المنتج الذي لا يكفي له رصيد أي مورّد يبقى ظاهرًا «يُسلَّم خلال ساعة»، ويُدفع من المحفظة أو بالتحويل فقط. لا يُرسل إلى أي
            مورّد قبل الشحن، ويعود ثمنه إلى محفظة الزبون تلقائيًا إن انتهت المهلة. عند بلوغ أحد الحدّين يصير «غير متوفر» حتى تُحلّ
            البنود المفتوحة.
          </p>
        </div>
        <button
          disabled={busy || !data || invalid}
          role="switch"
          aria-checked={on}
          onClick={() =>
            void save(!on, on ? 'أُطفئ التسليم المؤجَّل: ما لا يكفيه رصيد المورّد يظهر «غير متوفر».' : 'شُغّل التسليم المؤجَّل.')
          }
          className={`min-h-11 rounded-xl px-4 text-sm font-bold disabled:opacity-50 ${on ? 'bg-teal text-white' : 'border border-[rgb(var(--line))] text-muted'}`}
        >
          {on ? 'مفعّل' : 'مطفأ'}
        </button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-muted">المهلة حتى الاسترجاع (دقيقة)</span>
          <input dir="ltr" inputMode="numeric" value={timeout} onChange={(e) => setTimeoutMin(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-muted">أقصى عدد بنود مفتوحة</span>
          <input dir="ltr" inputMode="numeric" value={items} onChange={(e) => setItems(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-muted">أقصى قيمة مفتوحة ($)</span>
          <input dir="ltr" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} className={input} />
        </label>
      </div>
      {invalid && <p className="text-xs text-bad">المهلة بين 10 و2880 دقيقة، والعدد حتى 1000، والقيمة حتى 100000 دولار (أرقام صحيحة).</p>}
      <button
        disabled={busy || !data || invalid}
        onClick={() => void save(on, 'حُفظت المهلة والحدّان.')}
        className="min-h-11 rounded-xl border border-[rgb(var(--line))] px-4 text-sm font-bold disabled:opacity-50"
      >
        حفظ الإعداد
      </button>
      {error && <Notice text={error} />}
      {msg && <Notice text={msg.text} tone={msg.ok ? 'ok' : 'bad'} />}
    </section>
  );
}
