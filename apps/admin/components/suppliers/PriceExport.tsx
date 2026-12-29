'use client';

import { useEffect, useState } from 'react';
import ExportButton from '@/components/ExportButton';
import Notice from '@/components/Notice';
import { Chip } from '@/components/IntelBits';
import { api } from '@/lib/api';
import { useFetch } from '@/lib/hooks';
import { dateTime, num } from '@/lib/format';
import { suppliers, type PriceExportStatus, type PriceExportSupplier } from '@/lib/suppliers';
import { errText } from '@/components/suppliers/SupplierTools';

const PATH = '/admin/providers/price-export';

const STATE: Record<PriceExportSupplier['state'], { label: string; cls: string }> = {
  pending: { label: 'في الانتظار', cls: 'bg-ink-400/15 text-muted' },
  running: { label: 'يُقرأ الآن', cls: 'bg-teal/12 text-teal' },
  done: { label: 'اكتمل', cls: 'bg-ok/12 text-ok' },
  failed: { label: 'فشل', cls: 'bg-bad/10 text-bad' },
  skipped: { label: 'غير متصل', cls: 'bg-warn/12 text-warn' },
};

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${num(bytes / (1024 * 1024), 1)} م.ب` : `${num(Math.ceil(bytes / 1024))} ك.ب`);

/**
 * «تصدير أسعار الشراء (CSV)» (طلب المالك، 18 ديسمبر 2026): ملف واحد بأسعار الشراء من كل المورّدين
 * المرتبطين. يعمل على الخادم في الخلفية (مفاتيح المورّدين هناك فقط)، والحالة تُحدَّث كل 5 ثوانٍ أثناء التصدير.
 */
export function PriceExport() {
  const [fast, setFast] = useState(false);
  const { data, error, reload } = useFetch<PriceExportStatus | null>(PATH, { live: fast ? 5_000 : 30_000 });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn' | 'bad'; text: string } | null>(null);
  const running = data?.state === 'running' && !data.stale;

  useEffect(() => setFast(running), [running]);

  async function start() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await suppliers.startPriceExport();
      setNotice(
        res.started
          ? { tone: 'ok', text: 'بدأ التصدير. تظهر الأعداد هنا أولًا بأول، وقد يستغرق بضع دقائق.' }
          : res.reason === 'supplier_topups'
            ? { tone: 'warn', text: 'إضافة منتجات الشحن من المورّدين تقرأ Bulk Epin وFazerCards الآن. ابدأ التصدير بعد انتهائها.' }
            : { tone: 'warn', text: 'هناك تصدير جارٍ الآن. انتظر انتهاءه.' },
      );
      reload();
    } catch (e) {
      setNotice({ tone: 'bad', text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const last = data?.lastFile ?? null;
  const rows = data ? Object.entries(data.suppliers ?? {}) : [];

  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-extrabold">تصدير أسعار الشراء (CSV)</h2>
          <p className="text-sm text-muted">
            ملف واحد بأسعار الشراء الحالية من كل المورّدين المرتبطين: GamesDrop وReloadly (البطاقات وشحن الهاتف) وBulk Epin وFoxReload وFazerCards حسب
            الاتصال، مع القيمة والدولة والرسوم والتوفر ونوع التسليم ووقت قراءة السعر، والمنتج المرتبط في متجرك إن وُجد.
          </p>
          <p className="mt-1 text-sm text-muted">
            التصدير يقرأ الأسعار فقط: لا يشتري شيئًا ولا يغيّر أي منتج أو سعر، والملف لا يحوي مفاتيح المورّدين ولا بيانات الزبائن.
          </p>
        </div>
        <button
          type="button"
          onClick={start}
          disabled={busy || running}
          className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50"
        >
          {running ? 'جارٍ التصدير…' : busy ? 'جارٍ البدء…' : 'ابدأ التصدير'}
        </button>
      </div>

      {error && <Notice text={error} />}
      {notice && <Notice text={notice.text} tone={notice.tone} />}

      {data && (
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            {running && <>بدأ {dateTime(data.startedAt)}، كُتب حتى الآن {num(data.totalRows)} صفًّا.</>}
            {data.state === 'running' && data.stale && <>توقف التصدير السابق دون أن يكتمل (أُعيد تشغيل الخادم غالبًا). ابدأه من جديد.</>}
            {data.state === 'done' && <>آخر تصدير اكتمل {dateTime(data.finishedAt)}: {num(data.totalRows)} صفًّا.</>}
            {data.state === 'failed' && <>فشل آخر تصدير {dateTime(data.finishedAt)}{data.error ? `: ${data.error}` : '.'}</>}
          </p>
          {rows.length > 0 && (
            <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {rows.map(([name, s]) => (
                <li key={name} className="flex flex-col gap-1 rounded-xl bg-ink-400/5 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold">{name}</span>
                    <Chip label={STATE[s.state]?.label ?? s.state} cls={STATE[s.state]?.cls ?? 'bg-ink-400/15 text-muted'} />
                  </div>
                  <span className="text-sm text-muted">{num(s.rows)} صفًّا</span>
                  {s.reason && <span className="text-xs text-muted">{s.reason}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {data === null && !error && <p className="text-sm text-muted">لم يُصدَّر أي ملف بعد.</p>}

      {last && (
        <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
          <p className="text-sm">
            آخر ملف جاهز: {num(last.rows)} صفًّا، {size(last.size)} مضغوطًا، اكتمل {dateTime(last.finishedAt)}.
          </p>
          <div className="flex flex-wrap gap-2">
            <ExportButton path={`${PATH}/file?plain=1`} filename={last.name.replace(/\.gz$/, '')} label="تنزيل الملف" primary />
            <ExportButton path={`${PATH}/file`} filename={last.name} label="نسخة مضغوطة (.gz)" />
          </div>
          <p className="text-xs text-muted">
            «تنزيل الملف» يعطيك CSV يُفتح مباشرة في Excel أو Google Sheets. النسخة المضغوطة أصغر بكثير وأسرع تنزيلًا، وتُفكّ أولًا (7-Zip
            مثلًا) ثم تُفتح. الملف يبقى على الخادم حتى التصدير التالي أو إعادة تشغيل الخادم.
          </p>
        </div>
      )}
      <PrepaidCardsReview canRefresh={!!last && !running} />
      <VoucherPreparation />
    </section>
  );
}

type CardRow = {
  key: string; supplier: string; offerId: string; name: string; network: string;
  face: number; faceMax: number | null; currency: string; country: string | null;
  region: string | null; costUsd: number | null; suggestedSellUsd: number | null;
  pricedAt: string | null; available: boolean; linked: string | null;
  supplierMr: 'allowed' | 'blocked' | 'unknown'; priceSource: string;
};
type CardSnapshot = { savedAt: string; source: 'upload' | 'export'; scanned: number; skipped: number; rows: CardRow[] };

function PrepaidCardsReview({ canRefresh }: { canRefresh: boolean }) {
  const { data, error, reload } = useFetch<CardSnapshot | null>(`${PATH}/cards`, { live: false });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [network, setNetwork] = useState('');
  const [supplier, setSupplier] = useState('');
  const [unlinked, setUnlinked] = useState(false);
  const [page, setPage] = useState(0);
  const all = data?.rows ?? [];
  const q = query.trim().toLowerCase();
  const matches = all.filter((r) =>
    (!network || r.network === network) && (!supplier || r.supplier === supplier) &&
    (!unlinked || !r.linked) && (!q || [r.name, r.offerId, r.country, r.region, r.currency].some((x) => x?.toLowerCase().includes(q))));
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / 30) - 1));
  async function refresh(file?: File) {
    setBusy(true); setMessage(null);
    try {
      const body = file ? new FormData() : undefined;
      if (file && body) body.append('file', file);
      const result = await api.post<CardSnapshot>(`${PATH}/cards/${file ? 'upload' : 'refresh'}`, body);
      setMessage({ tone: 'ok', text: `حُفظ ${num(result.rows.length)} عرضًا للمراجعة الخاصة.` });
      setPage(0); reload();
    } catch (e) { setMessage({ tone: 'bad', text: errText(e) }); }
    finally { setBusy(false); }
  }
  const money = (n: number | null) => n === null ? 'غير مؤكد' : `${num(n, 2)} $`;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line p-4">
      <div>
        <h3 className="text-base font-extrabold">بطاقات الدفع — مراجعة الموردين</h3>
        <p className="text-sm text-muted">Visa وMastercard وAmerican Express. القائمة خاصة بالموظفين وليست معروضة للبيع. لا يُعد توفر العرض إثباتًا لحق إعادة بيعه أو أهلية الزبون.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void refresh()} disabled={!canRefresh || busy} className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50">
          {busy ? 'جارٍ التحديث…' : 'فرز آخر تصدير'}
        </button>
        <label className="flex min-h-11 items-center gap-2 rounded-xl border border-line px-3 text-sm">
          رفع نسخة CSV مضغوطة (5 م.ب)
          <input type="file" accept=".gz,.csv" disabled={busy} aria-label="رفع ملف الأسعار" className="max-w-48 text-xs" onChange={(e) => {
            const file = e.target.files?.[0]; e.target.value = '';
            if (file) void refresh(file);
          }} />
        </label>
      </div>
      {error && <Notice text={error} />}
      {message && <Notice text={message.text} tone={message.tone} />}
      {data && <>
        <div className="grid gap-2 sm:grid-cols-3">
          {['Visa', 'Mastercard', 'American Express'].map((n) => <div key={n} className="rounded-xl bg-ink-400/5 p-3"><div className="text-sm text-muted">{n}</div><div className="text-xl font-bold">{num(all.filter((r) => r.network === n).length)}</div></div>)}
        </div>
        <p className="text-xs text-muted">حُفظت اللقطة: {dateTime(data.savedAt)} · فُحص {num(data.scanned)} صفًا · {num(all.length)} مرشح · {num(data.skipped)} مستبعد من عروض الشبكات. الأسعار تاريخية وتحتاج تحديد التكلفة الحالية قبل البيع. التصدير قد يكون جزئيًا.</p>
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="البحث في البطاقات" placeholder="اسم البطاقة، الدولة أو المعرّف" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} className="min-h-10 rounded-lg border border-line bg-transparent px-3 text-sm" />
          <select aria-label="شبكة البطاقة" value={network} onChange={(e) => { setNetwork(e.target.value); setPage(0); }} className="min-h-10 rounded-lg border border-line bg-transparent px-2">
            <option value="">كل الشبكات</option>{['Visa', 'Mastercard', 'American Express'].map((x) => <option key={x}>{x}</option>)}
          </select>
          <select aria-label="المورد" value={supplier} onChange={(e) => { setSupplier(e.target.value); setPage(0); }} className="min-h-10 rounded-lg border border-line bg-transparent px-2">
            <option value="">كل الموردين</option>{Array.from(new Set(all.map((r) => r.supplier))).map((x) => <option key={x}>{x}</option>)}
          </select>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={unlinked} onChange={(e) => { setUnlinked(e.target.checked); setPage(0); }} />غير المرتبطة فقط</label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line text-start text-muted">
              {['العرض / المورد', 'القيمة / المنطقة', 'تكلفة التصدير', 'سعر استرشادي +10%', 'التوفر / التحقق', 'الربط في التصدير'].map((x) => <th key={x} className="p-2 text-start">{x}</th>)}
            </tr></thead>
            <tbody>{matches.slice(current * 30, current * 30 + 30).map((r) => (
              <tr key={r.key} className="border-b border-line align-top">
                <td className="p-2 font-bold">{r.name}<div className="text-xs font-normal text-muted">{r.supplier} · {r.offerId}</div></td>
                <td className="p-2">{num(r.face, 2)}{r.faceMax !== null ? `–${num(r.faceMax, 2)}` : ''} {r.currency}<div className="text-xs text-muted">{r.country ?? 'غير محدد'} {r.region ?? ''}</div></td>
                <td className="p-2">{money(r.costUsd)}<div className="text-xs text-muted">{r.priceSource} · {dateTime(r.pricedAt)}</div></td>
                <td className="p-2">{r.faceMax !== null ? 'تسعير متغير' : money(r.suggestedSellUsd)}</td>
                <td className="p-2">{r.available ? 'متوفر في الملف' : 'غير متوفر'}<div className="text-xs text-warn">{r.supplierMr === 'allowed' ? 'المورد: MR مسموح' : r.supplierMr === 'blocked' ? 'المورد: MR محظور' : 'MR غير مؤكد'} · يحتاج تحققًا</div></td>
                <td className="p-2 break-all">{r.linked ?? 'غير مرتبط'}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        {!matches.length && <p className="text-sm text-muted">لا توجد نتائج مطابقة.</p>}
        <div className="flex items-center justify-between gap-2 text-sm">
          <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="rounded-lg border border-line p-2 disabled:opacity-40">السابق</button>
          <span>{num(matches.length)} نتيجة · صفحة {current + 1} / {Math.max(1, Math.ceil(matches.length / 30))}</span>
          <button type="button" disabled={(current + 1) * 30 >= matches.length} onClick={() => setPage(current + 1)} className="rounded-lg border border-line p-2 disabled:opacity-40">التالي</button>
        </div>
      </>}
    </div>
  );
}



function VoucherPreparation() {
  const { data, reload } = useFetch<{ running: boolean; result: { created: number; enabled: number; skipped: number; errors: number; approved: boolean } | null }>(`${PATH}/cards/prepare`, { live: 5000 });
  const [merchantReference, setMerchant] = useState('');
  const [issuerReference, setIssuer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function prepare(enable: boolean) {
    setBusy(true); setError('');
    try {
      await api.post(`${PATH}/cards/prepare`, enable ? { approval: { merchantReference, issuerReference } } : {});
      reload();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  }
  return <section className="flex flex-col gap-3 rounded-xl border border-line p-4">
    <h3 className="font-extrabold">تحضير قسائم Rewarble Mastercard</h3>
    <p className="text-sm text-muted">يُعاد التحقق من العرض الحي والرمز والسعر قبل إدراجه؛ لا شراء أثناء التحضير. التفعيل للمالك فقط بعد موافقة التوزيع وتأكيد أهلية العملاء في موريتانيا من المصدر.</p>
    <button disabled={busy || data?.running} onClick={() => void prepare(false)} className="min-h-11 rounded-xl border border-line px-4 font-bold disabled:opacity-50">تحضير المسودات المؤهلة</button>
    <label className="text-sm">مرجع الموافقة المكتوبة على إعادة التوزيع<input className="mt-1 block w-full rounded-lg border border-line bg-transparent p-2" value={merchantReference} maxLength={250} onChange={e => setMerchant(e.target.value)} /></label>
    <label className="text-sm">مرجع تأكيد المصدر لأهلية موريتانيا<input className="mt-1 block w-full rounded-lg border border-line bg-transparent p-2" value={issuerReference} maxLength={250} onChange={e => setIssuer(e.target.value)} /></label>
    <button disabled={busy || data?.running || merchantReference.trim().length < 8 || issuerReference.trim().length < 8} onClick={() => void prepare(true)} className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50">تفعيل القسائم المؤكدة والممولة</button>
    {error && <Notice text={error} />}
    {data?.running && <p className="text-sm">التحقق جارٍ…</p>}
    {data?.result && <p className="text-sm">آخر تشغيل: {num(data.result.created)} مضافة، {num(data.result.enabled)} مفعلة، {num(data.result.skipped)} مستبعدة، {num(data.result.errors)} أخطاء.</p>}
  </section>;
}
