'use client';

import { useEffect, useState } from 'react';
import Notice from '@/components/Notice';
import { Chip } from '@/components/IntelBits';
import { useFetch } from '@/lib/hooks';
import { dateTime, num } from '@/lib/format';
import { suppliers, type TopupsStatus, type TopupsSupplierRun } from '@/lib/suppliers';
import { errText } from '@/components/suppliers/SupplierTools';

const PATH = '/admin/providers/supplier-topups';

const LABEL: Record<string, string> = { bulkepin: 'Bulk Epin', fazercards: 'FazerCards' };

function runChip(r: TopupsSupplierRun) {
  if (r.state === 'skipped') return <Chip label="غير متصل" cls="bg-warn/12 text-warn" />;
  if (r.state === 'failed') return <Chip label="فشلت القراءة" cls="bg-bad/10 text-bad" />;
  return r.complete ? <Chip label="قراءة كاملة" cls="bg-ok/12 text-ok" /> : <Chip label="قراءة ناقصة" cls="bg-warn/12 text-warn" />;
}

/**
 * «كل منتجات الشحن من المورّدين» (طلب المالك، 19 ديسمبر 2026): كل عروض الشحن المباشر عند Bulk Epin وFazerCards
 * تصبح منتجات بسعر أرخص مورّد + 10%، مربوطة بالمورّدين معًا. أول تشغيل بهذا الزر، ثم كل ليلة وحده.
 */
export function SupplierTopups() {
  const [fast, setFast] = useState(false);
  const { data, error, reload } = useFetch<TopupsStatus>(PATH, { live: fast ? 5_000 : 60_000 });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn' | 'bad'; text: string } | null>(null);
  const running = !!data?.running;

  useEffect(() => setFast(running), [running]);

  async function start() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await suppliers.startTopups();
      setNotice(
        res.started
          ? { tone: 'ok', text: 'بدأت الإضافة في الخلفية. قراءة المورّدين تأخذ بضع دقائق، والنتيجة تظهر هنا عند انتهائها.' }
          : { tone: 'warn', text: 'الإضافة جارية الآن. انتظر انتهاءها.' },
      );
      reload();
    } catch (e) {
      setNotice({ tone: 'bad', text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const last = data?.lastRun ?? null;
  const excluded = last ? Object.entries(last.excluded ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]) : [];

  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-extrabold">كل منتجات الشحن من المورّدين</h2>
          <p className="text-sm text-muted">
            يقرأ كل عروض الشحن المباشر عند Bulk Epin وFazerCards، ويضيف كل عرض منتجًا واحدًا في متجرك بسعر أرخص مورّد + 10%، مربوطًا بالمورّدين
            معًا: عند الشراء يُشترى من الأرخص لحظتها، وإن رُفض يُجرَّب الآخر. ما نبيعه أصلًا عبر GamesDrop يُربط بهما دون تغيير سعره.
          </p>
          <p className="mt-1 text-sm text-muted">
            لا يشتري شيئًا ولا يحذف شيئًا. لا يُضاف ما يطلب بريدًا أو كلمة سر، ولا التسليم اليدوي، ولا رصيد موريتانيا. ما اختفى عند كل
            المورّدين يُخفى ويعود وحده، وما أخفيته أنت أو جمّدت سعره لا يُظهره أبدًا. بعد أول تشغيل يعمل وحده كل ليلة.
          </p>
        </div>
        <button
          type="button"
          onClick={start}
          disabled={busy || running}
          className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50"
        >
          {running ? 'جارٍ العمل…' : busy ? 'جارٍ البدء…' : last ? 'شغّل الآن' : 'أضف منتجات الشحن'}
        </button>
      </div>

      {error && <Notice text={error} />}
      {notice && <Notice text={notice.text} tone={notice.tone} />}
      {data && !last && !running && <p className="text-sm text-muted">لم يُشغَّل بعد. اضغط الزر لأول مرة، وبعدها يعمل وحده كل ليلة.</p>}

      {last && (
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            آخر تشغيل {dateTime(last.at)}
            {last.finishedAt ? `، انتهى ${dateTime(last.finishedAt)}` : ' (لم ينتهِ)'}.
          </p>
          <ul className="grid gap-2 sm:grid-cols-2">
            {Object.entries(last.suppliers ?? {}).map(([code, r]) => (
              <li key={code} className="flex flex-col gap-1 rounded-xl bg-ink-400/5 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold">{LABEL[code] ?? code}</span>
                  {r && runChip(r)}
                </div>
                <span className="text-sm text-muted">{num(r?.offers ?? 0)} عرض شحن</span>
                {r?.reason && <span className="text-xs text-muted">{r.reason}</span>}
              </li>
            ))}
          </ul>
          <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            <Stat label="منتجات جديدة" value={last.created} />
            <Stat label="رُبطت بمنتج GamesDrop" value={last.merged} />
            <Stat label="موجودة من قبل" value={last.existing} />
            <Stat label="أُخفيت لاختفائها" value={last.hidden} />
            <Stat label="عادت للظهور" value={last.shown} />
            <Stat label="رُفع سعرها" value={last.raised} />
            <Stat label="حذفتها أنت (لا تُعاد)" value={last.deletedKept} />
            <Stat label="تعذّرت إضافتها" value={last.failed} />
          </dl>
          {excluded.length > 0 && (
            <div className="flex flex-col gap-1">
              <p className="text-sm font-bold">لم يُضف (بحسب السبب)</p>
              <ul className="flex flex-wrap gap-1.5">
                {excluded.map(([k, n]) => (
                  <li key={k}>
                    <Chip label={`${data?.reasons?.[k] ?? k}: ${num(n)}`} cls="bg-ink-400/15 text-muted" />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-line p-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-lg font-extrabold">{num(value ?? 0)}</dd>
    </div>
  );
}
