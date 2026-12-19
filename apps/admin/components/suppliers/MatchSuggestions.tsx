'use client';

import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog, Empty, Skeleton } from '@/components/IntelBits';
import { dateTime, num } from '@/lib/format';
import { money, suppliers, type MatchApplyResult, type MatchList } from '@/lib/suppliers';
import { errText } from '@/components/suppliers/SupplierTools';

/** يُحدَّد مسبقًا ما كان توفيره 2% فأكثر فقط؛ الباقي يختاره المالك بنفسه. */
const PRESELECT_SAVING = 2;
/** أقصى عدد في طلب ربط واحد (حدّ الخادم)؛ الأكثر يُرسل على دفعات. */
const BATCH = 200;

/**
 * «منتجات أرخص عند هذا المورّد» (Bulk Epin وFazerCards): منتجات نبيعها عبر GamesDrop أو Reloadly ولها عرض
 * مطابق أرخص هنا، من آخر ملف لتصدير أسعار الشراء. المالك يراجع القائمة ويربط المحدد بضغطة واحدة؛ الخادم
 * يعيد الحساب ولا يربط إلا ما بقي مقترحًا، ولا يغيّر سعر بيع.
 */
export function MatchSuggestions({ providerId, supplier, active }: { providerId: string; supplier: string; active: boolean }) {
  const [data, setData] = useState<MatchList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** المنتجات المحددة (افتراضيًا: توفير 2% فأكثر). */
  const [on, setOn] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [result, setResult] = useState<MatchApplyResult | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await suppliers.matchSuggestions(providerId);
      setData(list);
      setOn(new Set(list.items.filter((i) => i.savingPercent >= PRESELECT_SAVING).map((i) => i.productId)));
      setNames((prev) => ({ ...prev, ...Object.fromEntries(list.items.map((i) => [i.productId, i.productName])) }));
    } catch (e) {
      setLoadError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [providerId]);

  useEffect(() => {
    void load();
  }, [load]);

  const items = data?.items ?? [];
  const chosen = items.filter((i) => on.has(i.productId));

  function toggle(id: string) {
    setOn((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function apply() {
    setBusy(true);
    setApplyError(null);
    const total: MatchApplyResult = { linked: 0, items: [], skipped: [] };
    const pairs = chosen.map((i) => ({ productId: i.productId, providerSku: i.providerSku }));
    try {
      for (let k = 0; k < pairs.length; k += BATCH) {
        if (pairs.length > BATCH) setProgress(`الدفعة ${num(k / BATCH + 1)} من ${num(Math.ceil(pairs.length / BATCH))}…`);
        const res = await suppliers.applyMatches(providerId, pairs.slice(k, k + BATCH));
        total.linked += res.linked;
        total.items.push(...res.items);
        total.skipped.push(...res.skipped);
      }
      setResult(total);
      setConfirm(false);
      await load();
    } catch (e) {
      // ما رُبط قبل الخطأ يبقى مربوطًا ويُعرض
      if (total.linked || total.skipped.length) setResult(total);
      setApplyError(errText(e));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const button = 'min-h-11 rounded-xl border border-line px-4 font-semibold disabled:opacity-50';
  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div>
        <h2 className="text-lg font-extrabold">منتجات أرخص عند هذا المورّد</h2>
        <p className="text-sm text-muted">
          {`منتجات نبيعها اليوم عبر GamesDrop أو Reloadly، ولها عند ${supplier} عرض مطابق أرخص. الأسعار من آخر ملف لتصدير أسعار الشراء`}
          {data?.exportFinishedAt ? ` (${dateTime(data.exportFinishedAt)}).` : '.'}
        </p>
      </div>
      {!active && <p className="text-sm text-bad">المورّد متوقف. شغّله من تبويب «الحالة والرصيد» قبل الربط.</p>}
      {loading && !data && <Skeleton rows={3} h="h-16" />}
      {loadError && (
        <div className="flex flex-col gap-2">
          <p role="alert" className="text-sm text-bad">{loadError}</p>
          <button className={button} onClick={() => void load()}>أعد المحاولة</button>
        </div>
      )}
      {data && items.length === 0 && <Empty>{data.reason ?? 'لا توجد اقتراحات الآن.'}</Empty>}
      {items.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button className={button} onClick={() => setOn(new Set(items.map((i) => i.productId)))} disabled={busy}>حدّد الكل</button>
            <button className={button} onClick={() => setOn(new Set())} disabled={busy}>ألغِ تحديد الكل</button>
            <span className="text-muted">{`${num(chosen.length)} من ${num(items.length)} محدد`}</span>
          </div>
          <p className="text-xs text-muted">
            {`حدّدنا مسبقًا ما توفيره ${num(PRESELECT_SAVING)}% فأكثر فقط. راجع الباقي وحدّده بنفسك إن أردت.${chosen.length > BATCH ? ` سيُربط المحدد على دفعات من ${num(BATCH)}.` : ''}`}
          </p>
          <ul className="flex max-h-[28rem] flex-col gap-2 overflow-y-auto">
            {items.map((i) => (
              <li key={i.productId}>
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1 size-5 flex-none accent-teal"
                    checked={on.has(i.productId)}
                    onChange={() => toggle(i.productId)}
                    disabled={busy}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="font-semibold"><bdi>{i.productName}</bdi></span>
                    <span className="text-xs text-muted">
                      {'عرض المورّد: '}<bdi dir="ltr">{i.offerName}</bdi>
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-muted">{`${i.currentSupplier}:`}</span>
                      <span dir="ltr">{money(i.currentCost, 'USD')}</span>
                      <span aria-hidden>←</span>
                      <b dir="ltr" className="text-ok">{money(i.newCost, 'USD')}</b>
                      <span className="rounded-full bg-ok/12 px-2 py-0.5 text-xs font-bold text-ok">{`أرخص ${num(i.savingPercent, 1)}%`}</span>
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <button
            className="min-h-12 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50"
            disabled={busy || !active || chosen.length === 0}
            onClick={() => {
              setApplyError(null);
              setConfirm(true);
            }}
          >
            {`اربط المحدد (${num(chosen.length)})`}
          </button>
        </>
      )}
      {result && (
        <div role="status" className="flex flex-col gap-2 rounded-xl bg-ink-400/5 p-3 text-sm">
          <p className="font-bold text-teal">{`رُبط ${num(result.linked)} منتجًا بـ ${supplier} وشُغّل شراؤها التلقائي.`}</p>
          {result.skipped.length > 0 && (
            <>
              <p className="font-semibold text-warn">{`لم يُربط ${num(result.skipped.length)}:`}</p>
              <ul className="flex flex-col gap-1">
                {result.skipped.map((s, k) => (
                  <li key={`${s.productId}-${k}`} className="text-xs">
                    <bdi className="font-semibold">{names[s.productId] ?? 'منتج'}</bdi>{`: ${s.reason}`}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {confirm && (
        <ConfirmDialog
          title={`ربط ${num(chosen.length)} منتجًا بـ ${supplier}؟`}
          body={
            <>
              {progress && <p role="status" className="mb-2 font-semibold text-teal">{progress}</p>}
              <ul className="flex list-disc flex-col gap-1.5 ps-5">
                <li>{`يُشترى من ${supplier} تلقائيًا حين يكون أرخص وقت الطلب، ولا يُدفع له أكثر مما ندفعه اليوم للمورّد الحالي.`}</li>
                <li>أسعار البيع لا تتغيّر.</li>
                <li>المورّد الحالي يبقى احتياطًا: إن رُفض الشراء هنا يُشترى منه كالمعتاد.</li>
                <li>{`اشحن رصيدك عند ${supplier} حتى تمرّ المشتريات منه؛ بلا رصيد يُشترى من المورّد الحالي.`}</li>
              </ul>
            </>
          }
          confirmLabel="اربط الآن"
          busy={busy}
          error={applyError}
          onConfirm={() => void apply()}
          onCancel={() => setConfirm(false)}
        />
      )}
    </section>
  );
}
