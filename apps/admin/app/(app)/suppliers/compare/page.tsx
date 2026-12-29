'use client';

import { useState } from 'react';
import Link from 'next/link';
import Notice from '@/components/Notice';
import { useFetch } from '@/lib/hooks';
import { dateTime, num } from '@/lib/format';
import { Chip, Empty, Skeleton } from '@/components/IntelBits';
import { areaName, comparePath, money, type CompareQuery, type CompareResult, type CompareRow } from '@/lib/suppliers';

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${num(v, 2)}%`);
const field = 'min-h-11 rounded-xl border border-line bg-transparent px-3';

/**
 * «مقارنة الأسعار» (طلب المالك، 18 ديسمبر 2026): تكلفة كل منتج عند كل مورّد، والأرخص مظلّل.
 * أولًا المنتجات المربوطة الآن بمورّدين أو أكثر (أقصى تكلفة شراء لكل رابط)، ثم ما وجده آخر إحصاء
 * لكتالوج Reloadly ولم يُربط بالاثنين بعد، مع تاريخ ذلك الإحصاء.
 */
export default function ComparePage() {
  const [q, setQ] = useState<CompareQuery>({ page: 1 });
  const [text, setText] = useState('');
  const { data, error, loading } = useFetch<CompareResult>(comparePath(q), { live: false });
  const set = (patch: Partial<CompareQuery>) => setQ((old) => ({ ...old, ...patch, page: patch.page ?? 1 }));

  return (
    <div className="flex flex-col gap-5">
      <Link href="/suppliers" className="text-sm font-semibold text-teal">› كل المورّدين</Link>
      <div>
        <h1 className="text-2xl font-extrabold">مقارنة أسعار المورّدين</h1>
        <p className="mt-1 text-sm text-muted">
          تكلفة المنتج نفسه عند كل مورّد، والأرخص مظلّل بالأخضر. «التوفير» هو ما تربحه إن اشتريت من الأرخص بدل الأغلى.
        </p>
      </div>

      {error && <Notice text={error} />}
      {!data && loading && <Skeleton rows={2} h="h-24" />}
      {data && <Summary s={data.summary} />}

      <form
        className="surface grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5"
        onSubmit={(e) => {
          e.preventDefault();
          set({ search: text });
        }}
      >
        <label className="flex flex-col gap-1 text-sm font-semibold lg:col-span-2">
          بحث
          <div className="flex gap-2">
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="اسم المنتج أو رمزه" className={`${field} min-w-0 flex-1`} />
            <button className="min-h-11 rounded-xl bg-teal px-4 font-bold text-white">ابحث</button>
          </div>
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold">
          العلامة
          <select value={q.brand ?? ''} onChange={(e) => set({ brand: e.target.value || undefined })} className={field}>
            <option value="">كل العلامات</option>
            {data?.filters.brands.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold">
          الدولة
          <select value={q.country ?? ''} onChange={(e) => set({ country: e.target.value || undefined })} className={field}>
            <option value="">كل الدول</option>
            {data?.filters.countries.map((c) => <option key={c} value={c}>{areaName(c)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold">
          الأرخص عند
          <select value={q.cheaper ?? ''} onChange={(e) => set({ cheaper: e.target.value as CompareQuery['cheaper'] })} className={field}>
            <option value="">أي مورّد</option>
            <option value="reloadly">Reloadly</option>
            <option value="gamesdrop">GamesDrop</option>
          </select>
        </label>
      </form>

      {data && (
        <>
          <p className="text-sm text-muted">
            {`${num(data.total)} صفًا: ${num(data.liveTotal)} مربوطة الآن بأكثر من مورّد، و${num(data.scanTotal)} من آخر إحصاء للكتالوج.`}
          </p>
          {data.rows.length === 0 ? (
            <Empty>لا مقارنة تطابق ما اخترت.</Empty>
          ) : (
            <Rows rows={data.rows} scanAt={data.summary.scan?.at ?? null} />
          )}
          {data.pages > 1 && (
            <div className="flex items-center justify-center gap-3">
              <button disabled={data.page <= 1} onClick={() => set({ page: data.page - 1 })} className="min-h-11 rounded-xl border border-line px-4 font-bold disabled:opacity-40">
                السابق
              </button>
              <span className="text-sm">{`${num(data.page)} / ${num(data.pages)}`}</span>
              <button disabled={data.page >= data.pages} onClick={() => set({ page: data.page + 1 })} className="min-h-11 rounded-xl border border-line px-4 font-bold disabled:opacity-40">
                التالي
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Tile({ k, v, tone }: { k: string; v: string; tone?: 'ok' | 'warn' }) {
  return (
    <div className="min-w-0 rounded-xl bg-ink-400/5 p-3">
      <div className="text-[11px] text-muted">{k}</div>
      <div className={`mt-0.5 text-lg font-extrabold ${tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : ''}`}>{v}</div>
    </div>
  );
}

function Summary({ s }: { s: CompareResult['summary'] }) {
  const live = s.live;
  const scan = s.scan;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="surface flex flex-col gap-3 p-4">
        <h2 className="font-extrabold">منتجات مربوطة الآن بأكثر من مورّد</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Tile k="منتجات" v={num(live.matched)} />
          <Tile k="أرخص عند Reloadly" v={num(live.cheaperAt.reloadly ?? 0)} tone="ok" />
          <Tile k="أرخص عند GamesDrop" v={num(live.cheaperAt.gamesdrop ?? 0)} tone="ok" />
          <Tile k="متساوية" v={num(live.equal)} />
        </div>
        <p className="text-sm text-muted">{`متوسط التوفير ${pct(live.savingPct.avg)} · الوسيط ${pct(live.savingPct.median)}`}</p>
        {live.matched === 0 && (
          <p className="text-xs text-muted">لا منتج مربوط بمورّدين اثنين بالشراء التلقائي بعد؛ المقارنة أدناه من إحصاء الكتالوج.</p>
        )}
      </section>
      <section className="surface flex flex-col gap-3 p-4">
        <h2 className="font-extrabold">من آخر إحصاء لكتالوج Reloadly</h2>
        {scan ? (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Tile k="متطابقة" v={num(scan.matched)} />
              <Tile k="أرخص عند Reloadly" v={num(scan.cheaperAtReloadly)} tone="ok" />
              <Tile k="أرخص عند GamesDrop" v={num(scan.cheaperAtGamesDrop)} tone="ok" />
              <Tile k="متساوية" v={num(scan.equal)} />
            </div>
            <p className="text-sm text-muted">
              {`توفير Reloadly مقابل GamesDrop: المتوسط ${pct(scan.savingPct?.all?.avg)} · الوسيط ${pct(scan.savingPct?.all?.median)}`}
              {scan.savingPct?.exactCountry ? ` (نفس الدولة: ${pct(scan.savingPct.exactCountry.avg)})` : ''}
            </p>
            <p className="text-xs text-muted">{`تاريخ الإحصاء: ${scan.at ? dateTime(scan.at) : '—'}. يُعرض في الجدول أكبر الفروق فقط (حتى 30 لكل جهة).`}</p>
            {scan.sandbox && <Notice text="هذا الإحصاء من وضع التجربة عند Reloadly: أسعاره قد لا تطابق الحساب الحقيقي." />}
          </>
        ) : (
          <p className="text-sm text-muted">لم يُحصَ كتالوج Reloadly بعد؛ يُحصى بعد ربط الحساب بدقائق.</p>
        )}
      </section>
    </div>
  );
}

function Costs({ r }: { r: CompareRow }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {r.costs.map((c) => {
        const best = r.cheapest === c.code;
        return (
          <span
            key={c.code}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold ${best ? 'bg-ok/15 text-ok ring-1 ring-ok/40' : 'bg-line/40'}`}
          >
            {c.name}
            <bdi dir="ltr">{money(c.cost, c.currency ?? 'USD')}</bdi>
            {best && <span aria-label="الأرخص">✓</span>}
          </span>
        );
      })}
    </div>
  );
}

function Source({ r, scanAt }: { r: CompareRow; scanAt: string | null }) {
  if (r.source === 'live') return <Chip label="مربوط الآن" cls="bg-teal/12 text-teal" />;
  return (
    <Chip
      label={`من آخر إحصاء${scanAt ? ` (${dateTime(scanAt)})` : ''}${r.exact === false ? ' · منطقة واسعة' : ''}`}
      cls="bg-warn/12 text-warn"
    />
  );
}

function Face({ r }: { r: CompareRow }) {
  if (r.face === null) return <span className="text-muted">—</span>;
  return <bdi dir="ltr">{`${num(r.face, r.face % 1 ? 2 : 0)} ${r.faceCurrency ?? ''}`}</bdi>;
}

function Name({ r }: { r: CompareRow }) {
  return r.productId ? (
    <Link href={`/products/${r.productId}`} className="font-semibold underline"><bdi>{r.name}</bdi></Link>
  ) : (
    <bdi className="font-semibold">{r.name}</bdi>
  );
}

function Rows({ rows, scanAt }: { rows: CompareRow[]; scanAt: string | null }) {
  return (
    <>
      {/* الهاتف: بطاقات */}
      <ul className="flex flex-col gap-2 md:hidden">
        {rows.map((r, i) => (
          <li key={`${r.source}-${r.sku}-${i}`} className="surface flex flex-col gap-2 p-3 text-sm">
            <div className="flex items-start justify-between gap-2">
              <Name r={r} />
              {r.savingPct !== null && <b className="whitespace-nowrap text-ok">{pct(r.savingPct)}</b>}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
              {r.brand && <span dir="ltr">{r.brand}</span>}
              <Face r={r} />
              <span>{areaName(r.country)}</span>
            </div>
            <Costs r={r} />
            <div><Source r={r} scanAt={scanAt} /></div>
          </li>
        ))}
      </ul>
      {/* الشاشة الواسعة: جدول */}
      <div className="surface hidden overflow-x-auto md:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted">
              {['المنتج', 'العلامة', 'القيمة', 'الدولة', 'التكلفة عند كل مورّد', 'التوفير', 'المصدر'].map((h) => (
                <th key={h} className="p-3 text-start font-semibold">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.source}-${r.sku}-${i}`} className="border-t border-line align-top">
                <td className="p-3"><Name r={r} /></td>
                <td className="p-3" dir="ltr" style={{ textAlign: 'right' }}>{r.brand ?? '—'}</td>
                <td className="p-3"><Face r={r} /></td>
                <td className="p-3">{areaName(r.country)}</td>
                <td className="p-3"><Costs r={r} /></td>
                <td className="p-3 font-bold text-ok">{pct(r.savingPct)}</td>
                <td className="p-3"><Source r={r} scanAt={scanAt} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
