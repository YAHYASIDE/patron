'use client';

/**
 * أدوات «المورّدون» (نُقلت من الصفحة القديمة كما هي): ربط الحساب والحالة لكل مورّد، الفحص اليومي للأسعار،
 * إضافة منتجات GamesDrop، التفعيل، والروابط. تستعملها صفحة القائمة وصفحة كل مورّد.
 */

import { useCallback, useEffect, useState } from 'react';
import Notice from '@/components/Notice';
import { useFetch } from '@/lib/hooks';
import { Chip, ConfirmDialog, Empty, Sheet, Skeleton } from '@/components/IntelBits';
import {
  money, suppliers, type ActivationPlan, type ActivationStatus, type CatalogImportState, type PriceWatchChange, type PriceWatchState, type CatalogOffer, type DraftBrand, type GamesDropDraftPreview, type ProductHit, type SupplierLink, type SupplierStatus,
} from '@/lib/suppliers';

export const errText = (e: unknown) => (e instanceof Error ? e.message : 'حدث خطأ. حاول مجددا.');

const ACTIVATION_LABEL: Record<ActivationStatus, string> = {
  ready: 'جاهز للتفعيل',
  already: 'مفعّل من قبل',
  raise: 'يُرفع سعره ثم يُفعَّل',
  locked: 'سعر البيع مجمّد وسعر المورّد فوقه، عدّله أو فكّ التجميد',
  price_rose: 'قفز سعر المورّد كثيرًا، راجعه يدويًا',
  below_cost: 'سعر بيعك لا يغطي سعر المورّد',
  out_of_stock: 'غير متوفّر الآن',
  not_found: 'لم يعد عند المورّد',
  blocked: 'لا يعمل في بلد الحساب',
  currency: 'عملة مختلفة، راجعه يدويًا',
  error: 'لم يُجب المورّد، افحص مجددًا',
};
const ACTIVATION_ORDER: ActivationStatus[] = ['ready', 'raise', 'already', 'locked', 'price_rose', 'below_cost', 'out_of_stock', 'not_found', 'blocked', 'currency', 'error'];

const CATEGORY_AR: Record<string, string> = { 'Top Up': 'شحن مباشر', 'Gift Cards': 'بطاقات وأكواد' };

/**
 * «أضف كل ما يبيعه المورّد»: كل عرض عند GamesDrop قابل للبيع وليس عندنا يُضاف ظاهرًا وبالشراء
 * التلقائي، بسعر المورّد + 10%. لا يشتري شيئًا الآن. يُضاف على دفعات حتى لا يثقل المتجر.
 */
export function CatalogImport({ active }: { active: boolean }) {
  const { data, error, reload } = useFetch<CatalogImportState>('/admin/providers/catalog-import');
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const c = data?.census ?? null;
  const last = data?.lastRun ?? null;

  async function run() {
    setConfirm(false);
    setNotice(null);
    try {
      await suppliers.runCatalogImport();
      setNotice({ ok: true, text: 'بدأت الإضافة. تظهر النتيجة هنا خلال دقائق، ويصلك تنبيه حين تنتهي.' });
      reload();
    } catch (e) {
      setNotice({ ok: false, text: errText(e) });
    }
  }

  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div>
        <h2 className="text-lg font-extrabold">منتجات عند المورّد ليست في متجرك</h2>
        <p className="text-sm text-muted">
          كل عرض عند GamesDrop متوفر ويعمل في موريتانيا وليس في متجرك يُضاف ظاهرًا للزبائن، ويُشترى تلقائيًا بعد تأكيد الدفع، بسعر المورّد + 10%.
          الإضافة لا تشتري شيئًا، ولا تغيّر منتجاتك الموجودة.
        </p>
      </div>
      {error && <Notice text={error} />}
      {!data && !error && <Skeleton rows={1} h="h-16" />}
      {data && (
        <>
          {c ? (
            <div className="flex flex-wrap gap-2 text-sm">
              <Chip label={`عروض المورّد: ${c.total}`} cls="bg-line/40" />
              <Chip label={`قابلة للبيع: ${c.canSell}`} cls="bg-line/40" />
              <Chip label={`عندك منها: ${c.alreadyLinked}`} cls="bg-ok/12 text-ok" />
              <Chip label={`ليست عندك: ${c.notLinked}`} cls="bg-warn/12 text-warn" />
              {Object.entries(c.newByCategory).map(([k, n]) => (
                <Chip key={k} label={`${CATEGORY_AR[k] ?? k}: ${n}`} cls="bg-line/40" />
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">يُحصى كتالوج المورّد بعد دقائق من آخر تحديث للمتجر.</p>
          )}
          {last && (
            <p className="text-sm">
              {`آخر إضافة: ${new Date(last.at).toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'short' })} — أُضيف ${last.created} منتجًا`}
              {last.remaining ? ` وبقي ${last.remaining} للدفعة التالية` : ''}.
            </p>
          )}
          <div>
            <button className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50"
              disabled={!active || data.running} onClick={() => setConfirm(true)}>
              {data.running ? 'جارٍ الإضافة…' : 'أضف الناقص من المورّد'}
            </button>
          </div>
        </>
      )}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-teal' : 'text-bad'}>{notice.text}</p>}
      {confirm && (
        <ConfirmDialog
          title="إضافة منتجات المورّد الناقصة؟"
          body="ستظهر للزبائن بسعر المورّد + 10%، وبعد أن تؤكّد دفع أي طلب منها يشتريه المتجر من GamesDrop تلقائيًا. تُضاف حتى 500 في كل دفعة. يمكنك إخفاء أي منتج لاحقًا."
          confirmLabel="أضف الآن"
          onConfirm={() => void run()}
          onCancel={() => setConfirm(false)}
        />
      )}
    </section>
  );
}

const WATCH_ACTION: Record<PriceWatchChange['action'], string> = {
  raised: 'ارتفع سعر المورّد فرُفع سعر البيع',
  restored: 'عاد ظاهرًا بسعر مرفوع (كان مخفيًا بالقاعدة القديمة)',
  dropped: 'انخفض سعر المورّد (سعر بيعك لم يتغيّر)',
  stopped: 'سعره مجمّد وبلغ سعر الشراء سعر البيع: توقف البيع',
  resumed: 'سعره مجمّد ونزل سعر الشراء: عاد البيع',
  thin: 'سعره مجمّد وربحه تحت الحد (البيع مستمر)',
  locked_rose: 'ارتفع سعر المورّد (سعره مجمّد فلم يتغيّر)',
  jump_stopped: 'قفز سعر المورّد أكثر من 3 أضعاف: توقف البيع وينتظرك',
  limit_raised: 'رُفعت أقصى تكلفة للشراء التلقائي',
  // من فحوص القاعدة القديمة
  rose: 'ارتفع سعره (القاعدة القديمة)',
  frozen: 'أُخفي لضعف ربحه (القاعدة القديمة)',
};
const WATCH_BAD: ReadonlyArray<PriceWatchChange['action']> = ['stopped', 'jump_stopped', 'frozen'];

/**
 * «الفحص اليومي لأسعار المورّد» (قاعدة المالك، 18 ديسمبر 2026): كل صباح يُسأل المورّد عن سعر كل منتج
 * يُباع بالشراء التلقائي. غلاء = يُرفع سعر البيع ليبقى الربح ويصلك تنبيه؛ لا يُخفى منتج بسبب السعر،
 * إلا منتجًا جمّدت سعر بيعه وبلغ سعر الشراء ذلك السعر.
 */
export function PriceWatch() {
  const { data, error, reload } = useFetch<PriceWatchState>('/admin/providers/price-watch');
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [margin, setMargin] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const on = enabled ?? data?.enabled ?? true;
  const marginText = margin || (data ? String(data.minMarginPercent) : '');
  const last = data?.lastRun ?? null;

  async function save() {
    const m = Number(marginText.replace(',', '.'));
    if (!Number.isFinite(m) || m < 0 || m > 100) {
      setNotice({ ok: false, text: 'اكتب نسبة بين 0 و100.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await suppliers.savePriceWatch({ enabled: on, minMarginPercent: Math.round(m * 100) / 100 });
      setEnabled(null);
      setMargin('');
      reload();
      setNotice({ ok: true, text: 'حُفظ.' });
    } catch (e) {
      setNotice({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function runNow() {
    setBusy(true);
    setNotice(null);
    try {
      await suppliers.runPriceWatch();
      setNotice({ ok: true, text: 'بدأ الفحص. تظهر النتيجة هنا خلال دقيقة أو اثنتين.' });
      reload();
    } catch (e) {
      setNotice({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const button = 'min-h-11 rounded-xl border border-line px-4 font-semibold disabled:opacity-50';
  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div>
        <h2 className="text-lg font-extrabold">الفحص اليومي لأسعار المورّد</h2>
        <p className="text-sm text-muted">
          كل صباح نسأل المورّد عن سعر كل منتج يُباع بالشراء التلقائي، دون شراء. إن ارتفع السعر يُرفع سعر بيعك (بالدولار وبالأوقية) بالنسبة
          نفسها فيبقى ربحك كما كان، ويصلك تنبيه لتعدّله إن أردت. إن كان ربحه السابق أقل من الحد أدناه يُرفع إلى 10% على الأقل، وإن صار سعر
          بيع بعملة ما تحت التكلفة بسبب سعر الصرف يُرفع ذلك السعر. وإن انخفض سعر المورّد يصلك تنبيه فقط ولا يُخفَّض سعر بيعك. لا يُخفى منتج
          بسبب السعر، إلا إن قفز سعر مورّده أكثر من 3 أضعاف (غالبًا تغيّر العرض): يتوقف بيعه ويصلك تنبيه عاجل لتراجعه.
        </p>
        <p className="text-sm text-muted">
          لتثبيت سعر منتج استعمل «تجميد سعر البيع» في صفحته: لا يتغيّر سعره أبدًا، وإن بلغ سعر الشراء سعر البيع يتوقف بيعه ويصلك تنبيه
          عاجل، ثم يعود وحده حين ينزل سعر المورّد.
        </p>
      </div>
      {error && <Notice text={error} />}
      {!data && !error && <Skeleton rows={1} h="h-16" />}
      {data && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-h-11 items-center gap-2 font-semibold">
              <input type="checkbox" className="h-5 w-5" checked={on} onChange={(e) => setEnabled(e.target.checked)} />
              الفحص اليومي يعمل
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-semibold">أقل ربح مقبول (%)</span>
              <input inputMode="decimal" dir="ltr" className="min-h-11 w-28 rounded-xl border border-line bg-transparent px-3"
                value={marginText} onChange={(e) => setMargin(e.target.value)} />
            </label>
            <button className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50" disabled={busy} onClick={() => void save()}>
              احفظ
            </button>
            <button className={button} disabled={busy || data.running} onClick={() => void runNow()}>
              {data.running ? 'جارٍ الفحص…' : 'افحص الآن'}
            </button>
          </div>
          {last ? (
            <div className="flex flex-col gap-2 text-sm">
              <p className="text-muted">
                {`آخر فحص: ${new Date(last.at).toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'short' })} (${last.trigger === 'manual' ? 'يدوي' : 'تلقائي'})`}
              </p>
              <div className="flex flex-wrap gap-2">
                <Chip label={`فُحص: ${last.checked}`} cls="bg-line/40" />
                <Chip label={`ارتفع: ${last.rose}`} cls={last.rose ? 'bg-warn/12 text-warn' : 'bg-line/40'} />
                <Chip label={`رُفع سعر بيعه: ${last.raised ?? 0}`} cls={last.raised ? 'bg-warn/12 text-warn' : 'bg-line/40'} />
                <Chip label={`انخفض: ${last.dropped ?? 0}`} cls="bg-line/40" />
                {(last.restored ?? 0) > 0 && <Chip label={`أُعيد للبيع: ${last.restored}`} cls="bg-ok/12 text-ok" />}
                {(last.stopped ?? 0) > 0 && <Chip label={`توقف (سعر مجمّد): ${last.stopped}`} cls="bg-bad/12 text-bad" />}
                {(last.resumed ?? 0) > 0 && <Chip label={`عاد (سعر مجمّد): ${last.resumed}`} cls="bg-ok/12 text-ok" />}
                {(last.jumped ?? 0) > 0 && <Chip label={`قفزة سعر كبيرة، متوقف: ${last.jumped}`} cls="bg-bad/12 text-bad" />}
                {(last.stale ?? 0) > 0 && <Chip label={`تغيّر أثناء الفحص فتُرك: ${last.stale}`} cls="bg-line/40" />}
                {(last.frozen ?? 0) > 0 && <Chip label={`أُخفي (القاعدة القديمة): ${last.frozen}`} cls="bg-bad/12 text-bad" />}
                <Chip label={`رُفعت أقصى تكلفته: ${last.limitRaised}`} cls="bg-line/40" />
                <Chip label={`غير متوفّر: ${last.unavailable}`} cls="bg-line/40" />
                {last.errors > 0 && <Chip label={`لم يُجب: ${last.errors}`} cls="bg-warn/12 text-warn" />}
              </div>
              {last.changes.length > 0 && (
                <div className="max-h-72 overflow-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr>
                        {['المنتج', 'ما حدث', 'سعر المورّد $', 'أقل ما يدفعه الزبون $', 'الربح'].map((h) => <th key={h} className="p-2 text-start">{h}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {last.changes.map((c) => (
                        <tr key={`${c.productId}-${c.action}`} className="border-t border-line">
                          <td className="p-2"><a className="underline" href={`/products/${c.productId}`}><bdi>{c.name}</bdi></a></td>
                          <td className={`p-2 ${WATCH_BAD.includes(c.action) ? 'text-bad' : 'text-warn'}`}>{WATCH_ACTION[c.action] ?? c.action}</td>
                          <td className="p-2">{c.from !== null && c.from !== c.to ? `${money(c.from)} ← ${money(c.to)}` : money(c.to)}</td>
                          <td className="p-2">
                            {c.sellUsdBefore !== undefined && c.sellUsdBefore !== c.sellUsd ? `${money(c.sellUsdBefore)} ← ${money(c.sellUsd)}` : money(c.sellUsd)}
                          </td>
                          <td className="p-2" dir="ltr">{`${c.marginPercent}%`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted">لم يُجرَ أي فحص بعد. أول فحص تلقائي صباح الغد، أو اضغط «افحص الآن».</p>
          )}
        </>
      )}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-teal' : 'text-bad'}>{notice.text}</p>}
    </section>
  );
}

/**
 * «تفعيل كل المتوفّر»: فحص كل منتج مربوط بسعر المورّد وتوفّره الآن، ثم إظهار الجاهز منها
 * وتشغيل شرائه التلقائي بنقرة واحدة بعد تأكيد. الشراء نفسه لا يحدث إلا بعد دفع زبون.
 */
export function ActivateAvailable({ providerId, active, dailyLimit }: { providerId: string; active: boolean; dailyLimit: number | null }) {
  const [plan, setPlan] = useState<ActivationPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [showAll, setShowAll] = useState(false);

  async function check() {
    setBusy(true);
    setNotice(null);
    try {
      setPlan(await suppliers.activationPlan(providerId));
    } catch (e) {
      setNotice({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function activate() {
    if (!plan) return;
    setConfirm(false);
    setBusy(true);
    setNotice(null);
    try {
      const readyIds = plan.items.filter((i) => i.status === 'ready' || i.status === 'raise').map((i) => i.linkId);
      const { activated, raised, skipped } = await suppliers.activateAvailable(providerId, readyIds);
      const up = raised ? ` رُفع سعر ${raised} منها ليبقى ربحك 10%.` : '';
      const left = skipped.length ? ` لم يُفعَّل ${skipped.length} لأن سعره أو توفّره تغيّر منذ الفحص؛ تجده في الجدول بسببه.` : '';
      setNotice({ ok: true, text: `فُعّل ${activated} منتجًا: ظاهرة للزبائن وتُشترى من المورّد تلقائيًا بعد تأكيد الدفع.${up}${left}` });
      setPlan(await suppliers.activationPlan(providerId));
    } catch (e) {
      setNotice({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const ready = (plan?.counts.ready ?? 0) + (plan?.counts.raise ?? 0);
  const raising = plan?.counts.raise ?? 0;
  const rows = plan ? [...plan.items].sort((a, b) => ACTIVATION_ORDER.indexOf(a.status) - ACTIVATION_ORDER.indexOf(b.status)) : [];
  const shown = showAll ? rows : rows.slice(0, 30);
  const pageButton = 'min-h-11 rounded-xl border border-line px-4 font-semibold disabled:opacity-50';
  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div>
        <h2 className="text-lg font-extrabold">تفعيل كل المتوفّر عند المورّد</h2>
        <p className="text-sm text-muted">
          نفحص كل منتج مربوط بـ GamesDrop بسعره وتوفّره الآن، دون شراء. ثم تُظهر الجاهز منها للزبائن ويُشترى تلقائيًا بعد تأكيد الدفع،
          ولا يُشترى أبدًا فوق «أقصى تكلفة» المحددة لكل منتج. إن صار سعر المورّد فوق أقصى تكلفة أو فوق سعر بيعك، يُرفع
          سعر بيعك (ولا يُخفَّض أبدًا) ليبقى ربحك 10% ثم يُفعَّل.
        </p>
      </div>
      {!active && <p className="text-sm text-bad">المورّد متوقف. شغّله من البطاقة أعلاه أولًا.</p>}
      {dailyLimit === null && (
        <p className="text-sm text-warn">لا يوجد حدّ يومي للإنفاق عند المورّد. ننصح بوضعه قبل التفعيل.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <button className={pageButton} disabled={busy} onClick={() => void check()}>
          {busy ? 'جارٍ الفحص… (قد يستغرق دقيقة أو اثنتين)' : plan ? 'افحص مجددًا' : 'افحص المتوفّر الآن'}
        </button>
        {plan && (
          <button className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50"
            disabled={busy || !active || ready === 0} onClick={() => setConfirm(true)}>
            {`إظهار وتفعيل الشراء التلقائي (${ready})`}
          </button>
        )}
      </div>
      {plan && (
        <>
          <div className="flex flex-wrap gap-2">
            {ACTIVATION_ORDER.filter((k) => plan.counts[k]).map((k) => (
              <Chip key={k} label={`${ACTIVATION_LABEL[k]}: ${plan.counts[k]}`}
                cls={k === 'ready' || k === 'already' || k === 'raise' ? 'bg-ok/12 text-ok' : 'bg-warn/12 text-warn'} />
            ))}
          </div>
          {rows.length === 0 ? (
            <Empty>لا منتجات مربوطة بهذا المورّد بعد.</Empty>
          ) : (
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    {['المنتج', 'الحالة', 'سعر المورّد $', 'أقصى تكلفة $', 'يدفع الزبون $'].map((h) => (
                      <th key={h} className="p-2 text-start">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((i) => (
                    <tr key={i.linkId} className="border-t border-line">
                      <td className="p-2"><bdi>{i.name}</bdi>{!i.visible && <span className="text-muted"> (مخفي)</span>}</td>
                      <td className={`p-2 ${i.status === 'ready' || i.status === 'already' || i.status === 'raise' ? 'text-ok' : 'text-warn'}`}>{ACTIVATION_LABEL[i.status]}</td>
                      <td className="p-2">{money(i.price)}</td>
                      <td className="p-2">{i.raise ? <>{money(i.maxCost)} ← <b>{money(i.raise.maxCost)}</b></> : money(i.maxCost)}</td>
                      <td className="p-2">
                        {i.raise && i.raise.sellPrice !== i.lowestSellUsd
                          ? <>{money(i.lowestSellUsd)} ← <b>{money(i.raise.sellPrice)}</b></>
                          : money(i.lowestSellUsd)}
                        {i.raise?.fixed.map((f) => (
                          <div key={f.currencyCode} className="text-xs text-muted">{`${money(f.from, f.currencyCode)} ← ${money(f.to, f.currencyCode)}`}</div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows.length > shown.length && (
            <button className={pageButton} onClick={() => setShowAll(true)}>{`عرض الكل (${rows.length})`}</button>
          )}
        </>
      )}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-teal' : 'text-bad'}>{notice.text}</p>}
      {confirm && (
        <ConfirmDialog
          title={`تفعيل ${ready} منتجًا؟`}
          body={`ستظهر للزبائن، وبعد أن تؤكّد دفع أي طلب منها يشتريه المتجر من GamesDrop من رصيدك ويسلّمه تلقائيًا.${raising ? ` سيُرفع سعر ${raising} منها كما في الجدول ليبقى ربحك 10%.` : ''} يمكنك إيقاف أي منتج لاحقًا من القائمة أدناه.`}
          confirmLabel="فعّل الآن"
          onConfirm={() => void activate()}
          onCancel={() => setConfirm(false)}
        />
      )}
    </section>
  );
}

export function DraftImport({ providerId }: { providerId: string }) {
  const [brands, setBrands] = useState<DraftBrand[] | null>(null);
  const [brand, setBrand] = useState('');
  const [preview, setPreview] = useState<GamesDropDraftPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [saved, setSaved] = useState(false);

  async function loadBrands() {
    setBusy(true);
    setNotice(null);
    try {
      const list = await suppliers.draftBrands(providerId);
      setBrands(list);
      setBrand(list[0]?.key ?? '');
      if (!list.length) setNotice({ ok: false, text: 'لا توجد علامات مرتبطة بهذا المورّد بعد. اربط منتجًا واحدًا على الأقل من العلامة.' });
    } catch (e) {
      setNotice({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function load() {
    if (!brand) return;
    setBusy(true);
    setNotice(null);
    setPreview(null);
    setSaved(false);
    try {
      setPreview(await suppliers.draftPreview(providerId, brand));
    } catch (e) {
      setNotice({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!preview || saved) return;
    setBusy(true);
    setNotice(null);
    try {
      const outcome = await suppliers.saveDrafts(providerId, preview.brand, preview.fingerprint);
      setSaved(true);
      setNotice({ ok: true, text: `مسودات مخفية محفوظة: ${outcome.created}. راجع الاسم والسعر في صفحة المنتجات قبل إظهارها.` });
    } catch (e) {
      setNotice({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const pageButton = 'min-h-11 rounded-xl border border-line px-4 font-semibold disabled:opacity-50';
  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div>
        <h2 className="text-lg font-extrabold">فئات ناقصة من GamesDrop</h2>
        <p className="text-sm text-muted">
          اختر علامة تبيعها (مثل ببجي)، فنعرض فئاتها المتوفرة لدى المورّد وغير الموجودة في متجرك، بسعر التكلفة + 10٪ على الأقل.
          تُحفظ مخفية مع خانات اللعبة نفسها، ولا يُفعّل الشراء التلقائي ولا يُشترى شيء.
        </p>
      </div>
      {!brands ? (
        <button className={pageButton} disabled={busy} onClick={() => void loadBrands()}>
          {busy ? 'جارٍ التحميل…' : 'اختيار علامة'}
        </button>
      ) : brands.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            العلامة
            <select className="min-h-11 w-full min-w-0 rounded-xl border border-line bg-transparent px-3"
              value={brand} disabled={busy} onChange={(e) => { setBrand(e.target.value); setPreview(null); setSaved(false); }}>
              {brands.map((b) => (
                <option key={b.key} value={b.key}>{b.label} ({b.linked} مربوط)</option>
              ))}
            </select>
          </label>
          <button className={pageButton} disabled={busy || !brand} onClick={() => void load()}>
            {busy && !preview ? 'جارٍ جلب العروض…' : 'معاينة'}
          </button>
        </div>
      )}
      {preview && (
        <>
          <p className="text-sm">
            فئات جديدة: {preview.offers.length}، موجودة مسبقًا: {preview.duplicates}،
            {' '}مستبعدة: {preview.excluded} (غير متوفرة أو غير مسموحة في بلد الحساب أو بلا سعر صالح).
          </p>
          {preview.anchors === 0 && (
            <p className="text-sm text-bad">لم نجد منتجاتك المرتبطة في نتائج المورّد لهذه العلامة، فلا نقترح شيئًا احتياطًا.</p>
          )}
          {preview.offers.length > 0 && (
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    {['الفئة', 'التكلفة $', 'البيع $', 'بالأوقية', 'بالدينار'].map((h) => (
                      <th key={h} className="p-2 text-start">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.offers.map((o) => (
                    <tr key={o.offerId} className="border-t border-line">
                      <td className="p-2"><bdi>{o.title}</bdi> <span className="text-muted">#{o.offerId}</span></td>
                      <td className="p-2">{money(o.cost)}</td>
                      <td className="p-2">{money(o.sell)}</td>
                      <td className="p-2">{o.local.MRU ?? '—'}</td>
                      <td className="p-2">{o.local.DZD ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button className={pageButton} disabled={busy} onClick={() => void load()}>تحديث المعاينة</button>
            <button className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50"
              disabled={busy || saved || !preview.offers.length} onClick={() => void save()}>
              {saved ? 'حُفظت المسودات' : 'حفظ كمسودات مخفية'}
            </button>
          </div>
        </>
      )}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-teal' : 'text-bad'}>{notice.text}</p>}
    </section>
  );
}

// ─── connect ───

export function ConnectCard({ onDone, reconnect = false }: { onDone: (s: SupplierStatus) => void; reconnect?: boolean }) {
  const [token, setToken] = useState('');
  const [limit, setLimit] = useState('20');
  const [alert, setAlert] = useState('10');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const s = await suppliers.connect({
        code: 'gamesdrop',
        apiKey: token.trim(),
        countryCode: 'MR',
        ...(limit.trim() && { dailyLimit: Number(limit) }),
        ...(alert.trim() && { lowBalanceAlert: Number(alert) }),
      });
      setToken('');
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
        <h2 className="text-lg font-extrabold">{reconnect ? 'تغيير مفتاح GamesDrop' : 'ربط حساب GamesDrop'}</h2>
        <ol className="mt-2 list-decimal space-y-1 ps-5 text-sm text-muted">
          <li>
            افتح حسابك التجاري في <bdi dir="ltr">gamesdrop.io</bdi> ثم أنشئ متجرًا (Create store).
          </li>
          <li>انسخ المفتاح (Shop Token) الذي يظهر لك والصقه هنا. يُحفظ مشفّرًا ولا يظهر مرة أخرى.</li>
          <li>اشحن رصيدًا صغيرًا في حسابهم للتجربة.</li>
        </ol>
      </div>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        مفتاح المتجر (Shop Token)
        <input
          type="password"
          autoComplete="off"
          dir="ltr"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className="min-h-11 rounded-xl border border-line bg-transparent px-3"
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField label="حد الصرف اليومي (بعملة المورّد)" value={limit} onChange={setLimit} hint="بعده يتوقف الشراء التلقائي حتى الغد." />
        <NumberField label="نبّهني إذا قلّ الرصيد عن" value={alert} onChange={setAlert} hint="يصلك تنبيه في الجرس." />
      </div>
      {err && <Notice text={err} />}
      <button
        disabled={busy || token.trim().length < 8}
        onClick={save}
        className="min-h-11 rounded-xl bg-teal px-5 font-bold text-white transition hover:bg-teal-deep disabled:opacity-50 sm:self-start"
      >
        {busy ? 'جار الربط…' : 'ربط الحساب'}
      </button>
    </section>
  );
}

export function NumberField({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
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
      {hint && <span className="text-xs font-normal text-muted">{hint}</span>}
    </label>
  );
}

// ─── status ───

/** The reason GamesDrop did not answer, in words the owner can act on (the supplier's code in brackets). */
function problemText(p: SupplierStatus['problem']): string {
  const code = p?.code ? ` (${p.code})` : '';
  switch (p?.reason) {
    case 'invalid_token':
      return `GamesDrop رفض المفتاح${code}. أنشئ مفتاحًا جديدًا في صفحة «مفاتيح API» عندهم، وانسخه كاملًا (لا تكتبه بيدك)، ثم «تغيير المفتاح». إن تكرر، اسأل GamesDrop هل حسابك مفعّل للـ API.`;
    case 'forbidden':
      return `GamesDrop رفض طلب خادم المتجر${code}. المفتاح وصلهم، لكن حسابك أو هذا المتجر غير مسموح له بعد. اسأل GamesDrop أن يفعّلوه.`;
    case 'timeout':
      return 'GamesDrop لم يرد في الوقت المحدد. أعد المحاولة بعد دقائق.';
    case 'unreachable':
      return 'خادم المتجر لم يستطع الوصول إلى GamesDrop. أعد المحاولة بعد دقائق، وإن تكرر فأخبر من يدير المتجر تقنيًا.';
    case 'supplier_error':
      return `GamesDrop عنده عطل الآن${code}. أعد المحاولة لاحقًا.`;
    default:
      return `GamesDrop لم يقبل المفتاح أو لا يرد الآن${code}. تأكد من المفتاح ثم أعد الربط.`;
  }
}

export function StatusCard({ s, onChange }: { s: SupplierStatus; onChange: (s: SupplierStatus) => void }) {
  const [rekey, setRekey] = useState(false);
  const [test, setTest] = useState<{ busy: boolean; text?: string; ok?: boolean }>({ busy: false });
  const [toggling, setToggling] = useState(false);
  const cur = s.balance?.currency ?? '';
  const low = s.balance && s.lowBalanceAlert !== null && s.balance.balance < s.lowBalanceAlert;

  async function runTest() {
    setTest({ busy: true });
    try {
      const r = await suppliers.testOrder(s.id);
      setTest({
        busy: false,
        ok: r.ok,
        text: r.ok ? `نجح الطلب التجريبي (${r.status === 'DELIVERED' ? 'تم التسليم' : 'قيد التنفيذ'}). الربط يعمل.` : `فشل الطلب التجريبي: ${r.message ?? r.error}`,
      });
    } catch (e) {
      setTest({ busy: false, ok: false, text: errText(e) });
    }
  }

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
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-extrabold">GamesDrop</h2>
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

      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Fact k="الرصيد" v={s.balance ? money(s.balance.balance, cur) : '—'} warn={!!low} />
        <Fact k="صُرف اليوم" v={money(s.spentToday, cur)} />
        <Fact k="حد الصرف اليومي" v={s.dailyLimit === null ? 'بلا حد' : money(s.dailyLimit, cur)} />
        <Fact k="منتجات مربوطة" v={String(s.linkedProducts)} />
      </dl>
      {low && <p className="rounded-lg bg-warn/10 px-3 py-2 text-sm font-semibold text-warn">الرصيد منخفض: اشحن حسابك عند GamesDrop.</p>}

      <div className="flex flex-col gap-2 rounded-xl bg-ink-400/5 p-3 text-sm">
        <p>
          <b>طلب تجريبي:</b> يستخدم المنتج التجريبي الذي يوفّره GamesDrop للاختبار، فلا يُشترى منتج حقيقي. استعمله بعد الربط
          للتأكد أن كل شيء يعمل.
        </p>
        <button
          onClick={runTest}
          disabled={test.busy || !s.connected}
          className="min-h-10 rounded-xl bg-teal px-4 font-bold text-white disabled:opacity-50 sm:self-start"
        >
          {test.busy ? 'جار التجربة…' : 'جرّب الربط'}
        </button>
        {test.text && <p className={test.ok ? 'font-semibold text-ok' : 'font-semibold text-bad'}>{test.text}</p>}
      </div>

      {rekey && (
        <Sheet title="تغيير مفتاح GamesDrop" onClose={() => setRekey(false)}>
          <ConnectCard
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

export function Fact({ k, v, warn = false }: { k: string; v: string; warn?: boolean }) {
  return (
    <div className="min-w-0 rounded-xl bg-ink-400/5 p-3">
      <dt className="text-[11px] text-muted">{k}</dt>
      <dd className={`mt-0.5 font-extrabold ${warn ? 'text-warn' : ''}`} dir="ltr" style={{ textAlign: 'right' }}>
        {v}
      </dd>
    </div>
  );
}

// ─── Reloadly (شحن رصيد الهاتف) ───

export function ReloadlyConnect({ onDone, reconnect = false, sandboxNow = false }: { onDone: (s: SupplierStatus) => void; reconnect?: boolean; sandboxNow?: boolean }) {
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [sandbox, setSandbox] = useState(sandboxNow);
  const [limit, setLimit] = useState('20');
  const [alert, setAlert] = useState('10');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ready = clientId.trim().length >= 8 && secret.trim().length >= 8;

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const s = await suppliers.connect({
        code: 'reloadly',
        apiKey: clientId.trim(),
        apiSecret: secret.trim(),
        sandbox,
        ...(!reconnect && limit.trim() && { dailyLimit: Number(limit) }),
        ...(!reconnect && alert.trim() && { lowBalanceAlert: Number(alert) }),
      });
      setClientId('');
      setSecret('');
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
        <h2 className="text-lg font-extrabold">{reconnect ? 'تغيير مفاتيح Reloadly' : 'ربط حساب Reloadly (شحن رصيد الهاتف)'}</h2>
        <p className="mt-1 text-sm text-muted">انسخهما من لوحة Reloadly: Developers ← API Settings، ولا ترسلهما في أي محادثة.</p>
        <p className="mt-1 text-sm text-muted">يُحفظان مشفّرين ولا يظهران مرة أخرى. الربط لا يشتري شيئًا.</p>
      </div>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        معرّف العميل (Client ID)
        <input type="password" autoComplete="off" dir="ltr" value={clientId} onChange={(e) => setClientId(e.target.value)} className={field} />
      </label>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        المفتاح السري (Client Secret)
        <input type="password" autoComplete="off" dir="ltr" value={secret} onChange={(e) => setSecret(e.target.value)} className={field} />
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
        <input type="checkbox" className="h-5 w-5" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} />
        وضع التجربة (Sandbox)
        <span className="text-xs font-normal text-muted">بمفاتيح التجربة: لا شحن حقيقي ولا مال حقيقي.</span>
      </label>
      {!reconnect && (
        <div className="grid gap-3 sm:grid-cols-2">
          <NumberField label="حد الصرف اليومي (بعملة حسابك عند Reloadly)" value={limit} onChange={setLimit} hint="بعده يتوقف الشراء التلقائي حتى الغد." />
          <NumberField label="نبّهني إذا قلّ الرصيد عن" value={alert} onChange={setAlert} hint="يصلك تنبيه في الجرس." />
        </div>
      )}
      {err && <Notice text={err} />}
      <button
        disabled={busy || !ready}
        onClick={save}
        className="min-h-11 rounded-xl bg-teal px-5 font-bold text-white transition hover:bg-teal-deep disabled:opacity-50 sm:self-start"
      >
        {busy ? 'جار الربط…' : 'ربط الحساب'}
      </button>
    </section>
  );
}

/** سبب عدم اتصال Reloadly بكلمات يتصرّف بها المالك (رمز المورّد بين قوسين). */
function reloadlyProblemText(p: SupplierStatus['problem'], sandbox: boolean): string {
  const code = p?.code ? ` (${p.code})` : '';
  switch (p?.reason) {
    case 'invalid_token':
      return `Reloadly رفض المعرّف أو المفتاح السري${code}. انسخهما من جديد من Developers ← API Settings ثم «تغيير المفاتيح».${sandbox ? ' تأكد أنهما مفاتيح التجربة (Test) ما دام وضع التجربة مفعّلًا.' : ' تأكد أنهما مفاتيح الحساب الحقيقي (Live) لا مفاتيح التجربة.'}`;
    case 'forbidden':
      return `Reloadly رفض طلب خادم المتجر${code}. قد يكون حسابك لم يُفعَّل بعد؛ راجع حالة التحقق من حسابك عندهم.`;
    case 'timeout':
      return 'Reloadly لم يرد في الوقت المحدد. أعد المحاولة بعد دقائق.';
    case 'unreachable':
      return 'خادم المتجر لم يستطع الوصول إلى Reloadly. أعد المحاولة بعد دقائق، وإن تكرر فأخبر من يدير المتجر تقنيًا.';
    case 'supplier_error':
      return `Reloadly عنده عطل الآن${code}. أعد المحاولة لاحقًا.`;
    default:
      return `Reloadly لم يقبل المفاتيح أو لا يرد الآن${code}. تأكد منها ثم أعد الربط.`;
  }
}

export function ReloadlyStatus({ s, onChange }: { s: SupplierStatus; onChange: (s: SupplierStatus) => void }) {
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
          <h2 className="text-lg font-extrabold">Reloadly</h2>
          {s.connected ? <Chip label="متصل" cls="bg-ok/12 text-ok" /> : <Chip label="غير متصل" cls="bg-bad/10 text-bad" />}
          {s.sandbox && <Chip label="وضع التجربة" cls="bg-warn/12 text-warn" />}
          {!s.isActive && <Chip label="موقوف" cls="bg-ink-400/15 text-muted" />}
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={toggle} disabled={toggling} className="min-h-10 rounded-xl border border-line px-4 text-sm font-bold">
            {s.isActive ? 'إيقاف المورّد' : 'تشغيل المورّد'}
          </button>
          <button onClick={() => setRekey(true)} className="min-h-10 rounded-xl border border-line px-4 text-sm font-bold">
            تغيير المفاتيح
          </button>
        </div>
      </div>

      {!s.connected && <Notice text={reloadlyProblemText(s.problem, !!s.sandbox)} />}

      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Fact k="الرصيد" v={s.balance ? money(s.balance.balance, cur) : '—'} warn={!!low} />
        <Fact k="صُرف اليوم" v={money(s.spentToday, cur)} />
        <Fact k="حد الصرف اليومي" v={s.dailyLimit === null ? 'بلا حد' : money(s.dailyLimit, cur)} />
        <Fact k="منتجات مربوطة" v={String(s.linkedProducts)} />
      </dl>
      {low && <p className="rounded-lg bg-warn/10 px-3 py-2 text-sm font-semibold text-warn">الرصيد منخفض: اشحن حسابك عند Reloadly.</p>}
      {s.sandbox && (
        <p className="text-sm text-muted">وضع التجربة مفعّل: الرصيد تجريبي ولا يُشحن أي رقم حقيقي. ألغِه من «تغيير المفاتيح» بمفاتيح الحساب الحقيقي.</p>
      )}

      {rekey && (
        <Sheet title="تغيير مفاتيح Reloadly" onClose={() => setRekey(false)}>
          <ReloadlyConnect
            reconnect
            sandboxNow={!!s.sandbox}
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

// ─── links ───

/** نوع من كتالوج المورّد يُختار قبل البحث (Bulk Epin: شحن، بطاقات، مفاتيح). */
export type CatalogKind = { value: string; label: string };

export function LinksSection({ providerId, active, supplier = 'GamesDrop', kinds }: {
  providerId: string; active: boolean; supplier?: string; kinds?: CatalogKind[];
}) {
  const [links, setLinks] = useState<SupplierLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<SupplierLink | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLinks(await suppliers.links(providerId));
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [providerId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function setAuto(l: SupplierLink, enabled: boolean) {
    setBusyId(l.id);
    try {
      await suppliers.auto(l.id, enabled);
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusyId(null);
      setConfirm(null);
    }
  }

  async function unlink(l: SupplierLink) {
    setBusyId(l.id);
    try {
      await suppliers.unlink(l.id);
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-extrabold">المنتجات المربوطة</h2>
        <button
          onClick={() => setAdding(true)}
          className="min-h-11 w-full rounded-xl bg-teal px-5 text-sm font-bold text-white sm:w-auto"
        >
          + ربط منتج
        </button>
      </div>
      {error && <Notice text={error} />}
      {!links && !error && <Skeleton rows={2} />}
      {links && links.length === 0 && <Empty>لم تربط أي منتج بعد. اضغط «ربط منتج» وابحث عن العرض في كتالوج {supplier}.</Empty>}

      <ul className="flex flex-col gap-2">
        {links?.map((l) => (
          <li key={l.id} className="surface flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="font-bold">
                {l.productName}
                {l.priceLocked && <Chip label="سعر مجمّد" cls="ms-2 bg-teal/12 text-teal" />}
              </p>
              <p className="text-xs text-muted" dir="ltr" style={{ textAlign: 'right' }}>
                {l.productSku} ← {supplier} #{l.providerSku}
              </p>
              <p className="mt-1 text-sm">
                البيع {money(l.sellPrice, l.sellCurrency)} · التكلفة القصوى {money(l.providerCost, l.providerCurrency)}
                {l.margin !== null && (
                  <b className={l.margin > 0 ? ' text-ok' : ' text-bad'}> · الربح {money(l.margin, l.sellCurrency)}</b>
                )}
              </p>
              {l.margin !== null && l.margin <= 0 && <p className="text-xs font-semibold text-bad">سعر البيع لا يغطي التكلفة.</p>}
              {l.margin === null && <p className="text-xs text-muted">عملة البيع تختلف عن عملة المورّد: راجع الربح بنفسك.</p>}
              {l.capStop && (
                <p className="mt-1 rounded-lg bg-bad/10 px-2 py-1 text-xs font-semibold text-bad">
                  أوقفنا التسليم التلقائي: في الطلب {l.capStop.orderNumber ?? '—'} خصم المورّد{' '}
                  {l.capStop.unitPrice === null ? '—' : money(l.capStop.unitPrice, l.providerCurrency)} للقطعة والحد{' '}
                  {l.capStop.cap === null ? '—' : money(l.capStop.cap, l.providerCurrency)}.{l.capStop.hidProduct ? ' وأخفينا المنتج عن الزبائن.' : ''} راجع السعر ثم أعد التفعيل فيعود ظاهرًا.
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {l.autoDelivery ? <Chip label="تسليم تلقائي" cls="bg-ok/12 text-ok" /> : <Chip label="تسليم يدوي" cls="bg-ink-400/15 text-muted" />}
              <button
                disabled={busyId === l.id || (!l.autoDelivery && !active)}
                onClick={() => (l.autoDelivery ? setAuto(l, false) : setConfirm(l))}
                className="min-h-10 rounded-xl border border-line px-3 text-sm font-bold disabled:opacity-50"
              >
                {l.autoDelivery ? 'إيقاف التلقائي' : 'تفعيل التلقائي'}
              </button>
              <button
                disabled={busyId === l.id}
                onClick={() => unlink(l)}
                className="min-h-10 rounded-xl px-3 text-sm font-bold text-bad disabled:opacity-50"
              >
                إلغاء الربط
              </button>
            </div>
          </li>
        ))}
      </ul>

      {adding && (
        <LinkSheet
          providerId={providerId}
          supplier={supplier}
          kinds={kinds}
          onClose={() => setAdding(false)}
          onLinked={() => {
            setAdding(false);
            void load();
          }}
        />
      )}
      {confirm && (
        <ConfirmDialog
          title="تفعيل التسليم التلقائي؟"
          body={
            <>
              بعد تأكيد دفع الزبون سيشتري المتجر «{confirm.productName}» من {supplier} ويسلّمه تلقائيًا، بسعر لا يتجاوز{' '}
              {money(confirm.providerCost, confirm.providerCurrency)}. إذا ارتفع سعر المورّد أو بلغت حد الصرف اليومي يتحول الطلب
              إلى التسليم اليدوي.
            </>
          }
          confirmLabel="تفعيل"
          busy={busyId === confirm.id}
          onConfirm={() => setAuto(confirm, true)}
          onCancel={() => setConfirm(null)}
        />
      )}
    </section>
  );
}

function LinkSheet({ providerId, supplier, kinds, onClose, onLinked }: {
  providerId: string; supplier: string; kinds?: CatalogKind[]; onClose: () => void; onLinked: () => void;
}) {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState(kinds?.[0]?.value ?? '');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [offers, setOffers] = useState<CatalogOffer[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [offer, setOffer] = useState<CatalogOffer | null>(null);
  const [pq, setPq] = useState('');
  const [hits, setHits] = useState<ProductHit[]>([]);
  const [product, setProduct] = useState<ProductHit | null>(null);
  const [cost, setCost] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function search(nextPage = 1) {
    setSearching(true);
    setErr(null);
    try {
      const res = await suppliers.catalog(providerId, q, nextPage, kind || undefined);
      setOffers(res.offers);
      setPage(nextPage);
      setHasMore(res.hasMore === true);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setSearching(false);
    }
  }

  useEffect(() => {
    if (pq.trim().length < 2) return setHits([]);
    const t = setTimeout(() => {
      suppliers.products(pq).then((r) => setHits(r.data), () => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [pq]);

  async function save() {
    if (!offer || !product) return;
    setBusy(true);
    setErr(null);
    try {
      await suppliers.link(providerId, { productId: product.id, providerSku: offer.sku, providerCost: Number(cost) });
      onLinked();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      wide
      title={`ربط منتج بعرض من ${supplier}`}
      subtitle="الربط لا يشتري شيئًا. التسليم يبقى يدويًا حتى تفعّله."
      onClose={onClose}
      footer={
        <button
          disabled={!offer || !product || !(Number(cost) > 0) || busy}
          onClick={save}
          className="min-h-11 w-full rounded-xl bg-teal font-bold text-white disabled:opacity-50"
        >
          {busy ? 'جار الحفظ…' : 'حفظ الربط'}
        </button>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <p className="text-sm font-bold">1. ابحث عن العرض عند {supplier}</p>
          {kinds && kinds.length > 1 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="نوع المنتج عند المورّد">
              {kinds.map((k) => (
                <button
                  key={k.value}
                  onClick={() => {
                    setKind(k.value);
                    setOffers(null);
                  }}
                  aria-pressed={kind === k.value}
                  className={`min-h-10 rounded-xl border px-3 text-sm font-bold ${kind === k.value ? 'border-teal bg-teal/10 text-teal' : 'border-line'}`}
                >
                  {k.label}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && search(1)}
              placeholder="PUBG، Free Fire، Steam…"
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-line bg-transparent px-3"
            />
            <button onClick={() => search(1)} disabled={searching} className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white">
              {searching ? '…' : 'بحث'}
            </button>
          </div>
          {offers && offers.length === 0 && <Empty>لا نتائج.</Empty>}
          <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto">
            {offers?.map((o) => (
              <li key={o.sku}>
                <button
                  disabled={!!o.linkedProductId || !o.inStock || o.countryCompatibility === 'blocked'}
                  onClick={() => {
                    setOffer(o);
                    setCost(String(o.price));
                  }}
                  className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-start disabled:opacity-50 ${
                    offer?.sku === o.sku ? 'border-teal bg-teal/5' : 'border-line'
                  }`}
                >
                  <span className="min-w-0" dir="ltr">
                    <b>{o.productName}</b> · {o.offerName}
                  </span>
                  <span className="flex flex-wrap items-center gap-1 text-sm">
                    <b dir="ltr">{money(o.price, o.currency)}</b>
                    {o.needsPlayerId && <Chip label="شحن مباشر برقم اللاعب" cls="bg-teal/10 text-teal" />}
                    {o.needsServer && <Chip label="يحتاج الخادم" cls="bg-teal/10 text-teal" />}
                    {!!o.requiredFields?.length && (
                      <Chip label={`حقول المستلم: ${o.requiredFields.join('، ')}`} cls="bg-line/40" />
                    )}
                    {!o.inStock && <Chip label="نفد" cls="bg-bad/10 text-bad" />}
                    {o.countryCompatibility === 'blocked' && <Chip label="لا يعمل في بلدك" cls="bg-bad/10 text-bad" />}
                    {o.linkedProductId && <Chip label="مربوط" cls="bg-ink-400/15 text-muted" />}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {offers && (page > 1 || hasMore) && (
            <div className="flex items-center justify-between gap-2 text-sm">
              <button onClick={() => search(page - 1)} disabled={searching || page <= 1} className="min-h-10 rounded-xl border border-line px-3 font-bold disabled:opacity-50">
                السابق
              </button>
              <span className="text-muted">صفحة {page}</span>
              <button onClick={() => search(page + 1)} disabled={searching || !hasMore} className="min-h-10 rounded-xl border border-line px-3 font-bold disabled:opacity-50">
                التالي
              </button>
            </div>
          )}
        </div>

        {offer && (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-bold">2. اختر منتجك في المتجر</p>
            {product ? (
              <div className="flex items-center justify-between rounded-xl border border-teal p-3">
                <span>{product.nameAr}</span>
                <button onClick={() => setProduct(null)} className="text-sm font-bold text-teal">
                  تغيير
                </button>
              </div>
            ) : (
              <>
                <input
                  value={pq}
                  onChange={(e) => setPq(e.target.value)}
                  placeholder="اسم المنتج أو رمزه"
                  className="min-h-11 rounded-xl border border-line bg-transparent px-3"
                />
                <ul className="flex flex-col gap-1">
                  {hits.map((h) => (
                    <li key={h.id}>
                      <button onClick={() => setProduct(h)} className="w-full rounded-xl border border-line p-3 text-start">
                        {h.nameAr} <span className="text-xs text-muted" dir="ltr">{h.sku}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}

        {offer && product && (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-bold">3. أقصى سعر تقبل أن تدفعه للمورّد</p>
            <NumberField
              label={`بعملة ${supplier} (${offer.currency})`}
              value={cost}
              onChange={setCost}
              hint={`السعر الآن ${money(offer.price, offer.currency)}. إذا ارتفع فوق هذا الرقم لن يُشترى المنتج تلقائيًا.`}
            />
          </div>
        )}
        {err && <Notice text={err} />}
      </div>
    </Sheet>
  );
}
