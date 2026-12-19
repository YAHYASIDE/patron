'use client';

import { useEffect, useState } from 'react';
import ExportButton from '@/components/ExportButton';
import Notice from '@/components/Notice';
import { Chip } from '@/components/IntelBits';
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
    </section>
  );
}
