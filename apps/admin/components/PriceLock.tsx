'use client';

import { useState } from 'react';
import { ApiError, isPriceLocked, lockedStopOf, setPriceLock } from '@/lib/api';

/**
 * زر «تجميد سعر البيع» (قاعدة المالك، 18 ديسمبر 2026). دون تجميد: إن ارتفع سعر المورّد يُرفع سعر البيع
 * تلقائيًا ليبقى الربح. مع التجميد: لا يتغيّر سعر البيع أبدًا، وإن بلغ سعر الشراء سعر البيع يتوقف البيع
 * ويصل تنبيه عاجل، ثم يعود وحده حين ينزل سعر المورّد.
 */
export default function PriceLock({ productId, metadata }: { productId: string; metadata: unknown }) {
  const [locked, setLocked] = useState(isPriceLocked(metadata));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = lockedStopOf(metadata);

  async function toggle() {
    const next = !locked;
    setBusy(true);
    setError(null);
    try {
      await setPriceLock(productId, next);
      setLocked(next);
    } catch (e) {
      setError(
        e instanceof ApiError ? (e.status === 403 ? 'ليست لديك صلاحية تعديل الأسعار.' : e.message) : 'تعذّر الحفظ، حاول مجددًا.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="surface flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 font-extrabold">
            تجميد سعر البيع
            {locked && <span className="rounded-full bg-teal/12 px-2.5 py-0.5 text-[11px] font-bold text-teal">سعر مجمّد</span>}
          </h2>
          <p className="text-sm text-muted">
            {locked
              ? 'سعر بيعك ثابت لا يغيّره الفحص اليومي. إن بلغ سعر الشراء سعر البيع يتوقف البيع ويصلك تنبيه، ويعود وحده حين ينزل.'
              : 'غير مجمّد: إن ارتفع سعر المورّد يُرفع سعر بيعك تلقائيًا بالنسبة نفسها ليبقى ربحك، ويصلك تنبيه.'}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={locked}
          aria-label="تجميد سعر البيع"
          disabled={busy}
          onClick={() => void toggle()}
          className={`min-h-11 rounded-xl px-4 font-bold transition disabled:opacity-60 ${
            locked ? 'border border-[rgb(var(--line))] hover:border-teal' : 'bg-teal text-white'
          }`}
        >
          {busy ? 'جارٍ الحفظ…' : locked ? 'فكّ التجميد' : 'جمّد سعر البيع'}
        </button>
      </div>
      {locked && stop && (
        <p role="status" className="rounded-xl border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">
          {`البيع متوقف: سعر الشراء${stop.cost !== undefined ? ` ${stop.cost}$` : ''} بلغ سعر البيع${stop.sellUsd !== undefined ? ` ${stop.sellUsd}$` : ''}. ارفع السعر أو فكّ التجميد، أو انتظر نزول سعر المورّد.`}
        </p>
      )}
      {!locked && stop && (
        <p className="text-sm text-muted">فُكّ التجميد: في الفحص اليومي التالي يُرفع سعر البيع ويعود المنتج للبيع.</p>
      )}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
    </section>
  );
}
