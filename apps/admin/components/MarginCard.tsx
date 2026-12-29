'use client';

import { useEffect, useState } from 'react';
import { ApiError, isPriceLocked, marginOf, previewProductMargin, setProductMargin, type MarginPreview } from '@/lib/api';

/**
 * «هامش الربح لهذا المنتج» (طلب المالك، 19 ديسمبر 2026): 10% افتراضيًا للمنتجات المضافة من المورّدين، ويغيّره
 * المالك لكل منتج. الحفظ يعيد تسعير المنتج فورًا (الدولار وكل سعر ثابت، مقرّبًا لأعلى، ولا ينزل تحت التكلفة)، والفحص
 * الليلي يرفع السعر إلى هذا الهامش حين يغلو المورّد. سعر مجمّد: يُحفظ الهامش ولا يتغيّر السعر.
 */
export default function MarginCard({ productId, metadata, onRepriced }: { productId: string; metadata: unknown; onRepriced?: () => void }) {
  const current = marginOf(metadata);
  const locked = isPriceLocked(metadata);
  const [value, setValue] = useState(current !== null ? String(current) : '');
  const [saved, setSaved] = useState<number | null>(current);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'warn' | 'bad'; text: string } | null>(null);
  const [preview, setPreview] = useState<MarginPreview | null>(null);

  const parsed = Number(value.replace(',', '.'));
  const valid = value.trim() !== '' && Number.isFinite(parsed) && parsed >= 1 && parsed <= 500;
  const wanted = valid ? Math.round(parsed * 100) / 100 : null;

  // معاينة السعر الجديد قبل الحفظ (لا كتابة): يرى المالك السعر بالدولار والأوقية، وهل سينخفض
  useEffect(() => {
    if (wanted === null) {
      setPreview(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      previewProductMargin(productId, wanted)
        .then((p) => live && setPreview(p))
        .catch(() => live && setPreview(null));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [productId, wanted]);

  async function save(next: number | null) {
    // هامش أقل يخفض سعر البيع الآن: تأكيد صريح بالسعرين (المعاينة تُقرأ الآن إن لم تكن لهذا الهامش)
    if (next !== null) {
      const p = preview && preview.marginPercent === next ? preview : await previewProductMargin(productId, next).catch(() => null);
      if (p?.lowers) {
        const ok = window.confirm(
          `هذا الهامش يخفض سعر البيع الآن من ${p.currentSellPrice.toFixed(2)}$ إلى ${p.sellPrice.toFixed(2)}$` +
            (p.mru !== null ? ` (نحو ${p.mru} أوقية)` : '') + '. هل تريد المتابعة؟',
        );
        if (!ok) return;
      }
    }
    setBusy(true);
    setNote(null);
    try {
      const res = await setProductMargin(productId, next);
      setSaved(res.marginPercent);
      setValue(res.marginPercent !== null ? String(res.marginPercent) : '');
      if (res.repriced) {
        setNote({
          tone: 'ok',
          text: `حُفظ الهامش وأُعيد تسعير المنتج: سعر البيع الآن ${res.sellPrice.toFixed(2)}$` +
            (res.mru !== null ? ` (نحو ${res.mru} أوقية)` : '') + (res.lowered ? '، وهو أقل من السابق' : '') + '.',
        });
        onRepriced?.();
      } else if (res.reason === 'locked') {
        setNote({ tone: 'warn', text: 'حُفظ الهامش، لكن سعر البيع مجمّد فلم يتغيّر. فكّ التجميد ليُطبَّق الهامش.' });
      } else if (res.reason === 'no_cost') {
        setNote({ tone: 'warn', text: 'حُفظ الهامش، لكن سعر الشراء غير معروف بعد فلم يتغيّر السعر. يُطبَّق في الفحص التالي.' });
      } else {
        setNote({ tone: 'ok', text: `عاد المنتج إلى الهامش الافتراضي (${res.defaultMarginPercent}%) دون تغيير سعره الآن.` });
      }
    } catch (e) {
      setNote({
        tone: 'bad',
        text: e instanceof ApiError ? (e.status === 403 ? 'ليست لديك صلاحية تعديل الأسعار.' : e.message) : 'تعذّر الحفظ، حاول مجددًا.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="surface flex flex-col gap-3 p-4">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 font-extrabold">
          هامش الربح لهذا المنتج
          <span className="rounded-full bg-teal/12 px-2.5 py-0.5 text-[11px] font-bold text-teal">
            {saved !== null ? `${saved}%` : 'افتراضي'}
          </span>
        </h2>
        <p className="text-sm text-muted">
          المنتجات المضافة من المورّدين تُسعَّر بتكلفة الشراء + 10%. اكتب هامشًا آخر لهذا المنتج وحده: يُعاد تسعيره الآن، ويرفع الفحص اليومي سعره
          إلى هذا الهامش حين يرتفع سعر المورّد. هامش أقل من الحالي يخفض سعر البيع الآن. لا ينزل السعر أبدًا تحت التكلفة.
          {locked && ' سعر هذا المنتج مجمّد: يُحفظ الهامش ولا يتغيّر السعر حتى تفكّ التجميد.'}
        </p>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void save(Math.round(parsed * 100) / 100);
        }}
      >
        <label className="flex flex-col gap-1 text-sm font-semibold">
          الهامش (%)
          <input
            type="number"
            inputMode="decimal"
            min={1}
            max={500}
            step={0.5}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="10"
            dir="ltr"
            className="surface-2 hairline w-32 rounded-xl border px-3 py-2.5 outline-none focus:border-teal"
          />
        </label>
        <button type="submit" disabled={busy || !valid} className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50">
          {busy ? 'جارٍ الحفظ…' : 'احفظ وأعد التسعير'}
        </button>
        {saved !== null && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(null)}
            className="min-h-11 rounded-xl border border-[rgb(var(--line))] px-4 font-bold hover:border-teal disabled:opacity-50"
          >
            العودة إلى الافتراضي
          </button>
        )}
      </form>
      {value.trim() !== '' && !valid && <p className="text-sm text-bad">اكتب رقمًا بين 1 و500.</p>}
      {valid && preview && preview.marginPercent === wanted && !preview.reason && (
        <p role="status" className={`text-sm ${preview.lowers ? 'font-semibold text-warn' : 'text-muted'}`}>
          {preview.lowers ? 'سينخفض سعر البيع الآن: ' : 'سعر البيع بعد الحفظ: '}
          {`${preview.currentSellPrice.toFixed(2)}$ ← ${preview.sellPrice.toFixed(2)}$`}
          {preview.mru !== null && ` (نحو ${preview.mru} أوقية)`}
          {preview.costBase !== null && `، على تكلفة ${preview.costBase}$`}.
        </p>
      )}
      {valid && preview?.costStale && (
        <p className="text-sm text-warn">
          سعر الشراء المحفوظ أقدم وأقل من سعر المورّد اليوم، فحُسب السعر على حدّ الشراء الحالي للمورّد.
        </p>
      )}
      {note && (
        <p role="status" className={`text-sm ${note.tone === 'bad' ? 'text-bad' : note.tone === 'warn' ? 'text-warn' : 'text-ok'}`}>
          {note.text}
        </p>
      )}
    </section>
  );
}
