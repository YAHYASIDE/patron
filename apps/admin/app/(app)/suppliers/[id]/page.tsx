'use client';

import { use, useState } from 'react';
import Link from 'next/link';
import Notice from '@/components/Notice';
import { useFetch } from '@/lib/hooks';
import { dateTime, num, statusChip } from '@/lib/format';
import { Chip, Empty, Skeleton } from '@/components/IntelBits';
import {
  areaName, money, SUPPLIER_ABOUT, type GamesDropCatalog, type ReloadlyCatalog, type StopFlag, type SupplierOverview, type SupplierStatus,
} from '@/lib/suppliers';
import {
  ActivateAvailable, CatalogImport, DraftImport, Fact, LinksSection, ReloadlyStatus, StatusCard,
} from '@/components/suppliers/SupplierTools';
import { BULKEPIN_KINDS, BulkEpinStatus } from '@/components/suppliers/BulkEpinTools';
import { FazerCardsStatus } from '@/components/suppliers/FazerCards';
import { MatchSuggestions } from '@/components/suppliers/MatchSuggestions';

type Tab = 'status' | 'catalog' | 'products' | 'orders';
const TABS: ReadonlyArray<[Tab, string]> = [
  ['status', 'الحالة والرصيد'],
  ['catalog', 'ما عنده (الكتالوج)'],
  ['products', 'ما نبيعه منه'],
  ['orders', 'الطلبات الأخيرة'],
];

/** لماذا توقف منتج، بكلمات المالك (علامات metadata التي تضعها مهام المورّد). */
const STOP_LABEL: Record<StopFlag, string> = {
  priceJumpStop: 'قفز سعر المورّد أكثر من 3 أضعاف، ينتظر مراجعتك',
  lockedStop: 'سعر بيعه مجمّد وبلغ سعر الشراء سعر البيع',
  airtimeGone: 'لم يعد عند المورّد',
  airtimeHeld: 'محجوب مؤقتًا (رصيد الدول)',
  keyPaused: 'غير متوفّر عند المورّد الآن، يعود وحده',
  autoFrozen: 'أخفته القاعدة القديمة، يعود في الفحص التالي',
  supplierGone: 'اختفى عند كل مورّديه، يعود وحده إن عاد',
};
const HELD_REASON: Record<string, string> = {
  no_provider: 'المورّد غير مربوط',
  unhealthy: 'المورّد لا يرد',
  low_balance: 'الرصيد منخفض',
  balance_unknown: 'الرصيد غير معروف',
  cost_above_balance: 'سعره أكبر من نصف الرصيد',
  pin_unverified: 'بطاقات PIN لم تُجرَّب بعد',
};
const CATEGORY_AR: Record<string, string> = { 'Top Up': 'شحن مباشر', 'Gift Cards': 'بطاقات وأكواد', other: 'أخرى' };
const NOT_SELLABLE_AR: Record<string, string> = {
  out_of_stock: 'غير متوفّر', country_blocked: 'لا يعمل في بلد الحساب', country_unknown: 'بلد غير معروف', currency: 'بعملة غير الدولار',
  needs_server: 'يحتاج خادم اللعبة', other: 'أسباب أخرى',
};

/** صفحة مورّد واحد: كل شيء عنه في أربعة أقسام. */
export default function SupplierPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, loading, reload } = useFetch<SupplierOverview>(`/admin/providers/${id}/overview`, { live: false });
  const [tab, setTab] = useState<Tab>('status');
  const [status, setStatus] = useState<SupplierStatus | null>(null);

  if (error) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink />
        <Notice text={error} />
      </div>
    );
  }
  if (loading && !data) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink />
        <Skeleton rows={3} h="h-28" />
      </div>
    );
  }
  if (!data) return null;

  const p = data.provider;
  const s = status ?? data.status;
  return (
    <div className="flex flex-col gap-5">
      <BackLink />
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-extrabold">{p.name}</h1>
          {s?.connected ? <Chip label="متصل" cls="bg-ok/12 text-ok" /> : <Chip label="غير متصل" cls="bg-bad/10 text-bad" />}
          {!p.isActive && <Chip label="موقوف" cls="bg-ink-400/15 text-muted" />}
          {s?.sandbox && <Chip label="وضع التجربة" cls="bg-warn/12 text-warn" />}
          {p.legacy && <Chip label="قديم غير مُختبر" cls="bg-ink-400/15 text-muted" />}
        </div>
        <p className="mt-1 text-sm text-muted">{SUPPLIER_ABOUT[p.code] ?? 'مورّد قديم: لم يُختبر ربطه، ولا يُربط من اللوحة.'}</p>
      </div>

      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Fact k="الرصيد" v={s?.balance ? money(s.balance.balance, s.balance.currency) : '—'} />
        <Fact k="منتجات مربوطة" v={num(data.products.total)} />
        <Fact k="تُباع تلقائيًا الآن" v={num(data.products.selling)} />
        <Fact k="صُرف آخر 30 يومًا" v={money(data.stats.days30.spend, s?.balance?.currency)} />
      </dl>

      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0" role="tablist" aria-label="أقسام المورّد">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={
              'min-h-10 whitespace-nowrap rounded-xl px-4 text-sm font-bold ' +
              (tab === k ? 'bg-teal text-white' : 'border border-[rgb(var(--line))] text-muted')
            }
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'status' && <StatusTab data={data} status={s} onStatus={setStatus} onRetry={reload} />}
      {tab === 'catalog' && <CatalogTab data={data} active={s?.isActive ?? p.isActive} />}
      {tab === 'products' && <ProductsTab data={data} active={s?.isActive ?? p.isActive} dailyLimit={s?.dailyLimit ?? null} />}
      {tab === 'orders' && <OrdersTab data={data} currency={s?.balance?.currency ?? null} />}
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/suppliers" className="text-sm font-semibold text-teal">
      › كل المورّدين
    </Link>
  );
}

// ─── الحالة والرصيد ───

function StatusTab({ data, status, onStatus, onRetry }: {
  data: SupplierOverview; status: SupplierStatus | null; onStatus: (s: SupplierStatus) => void; onRetry: () => void;
}) {
  const code = data.provider.code;
  const cur = status?.balance?.currency;
  return (
    <div className="flex flex-col gap-4">
      {!status && (
        <section className="surface flex flex-col gap-3 p-5">
          <Notice text="تعذّر فحص الاتصال بالمورّد الآن (لا مفاتيح صالحة أو لا يرد)." />
          <button onClick={onRetry} className="min-h-11 rounded-xl border border-line px-4 font-bold sm:self-start">أعد الفحص</button>
        </section>
      )}
      {status && code === 'gamesdrop' && <StatusCard s={status} onChange={onStatus} />}
      {status && code === 'reloadly' && <ReloadlyStatus s={status} onChange={onStatus} />}
      {status && code === 'bulkepin' && <BulkEpinStatus s={status} onChange={onStatus} />}
      {status && code === 'fazercards' && <FazerCardsStatus s={status} onChange={onStatus} />}
      {status && code !== 'gamesdrop' && code !== 'reloadly' && code !== 'bulkepin' && code !== 'fazercards' && (
        <section className="surface flex flex-col gap-3 p-5">
          <p className="text-sm text-muted">مورّد قديم: لا يُربط ولا يُعدَّل من اللوحة. هذه حالته كما يراها الخادم.</p>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <Fact k="الرصيد" v={status.balance ? money(status.balance.balance, cur) : '—'} />
            <Fact k="صُرف اليوم" v={money(status.spentToday, cur)} />
            <Fact k="حد الصرف اليومي" v={status.dailyLimit === null ? 'بلا حد' : money(status.dailyLimit, cur)} />
            <Fact k="منتجات مربوطة" v={num(status.linkedProducts)} />
          </dl>
        </section>
      )}
      <section className="surface flex flex-col gap-3 p-5">
        <h2 className="text-lg font-extrabold">الشراء التلقائي من هذا المورّد</h2>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <Fact k="نجح (7 أيام)" v={num(data.stats.days7.ok)} />
          <Fact k="فشل (7 أيام)" v={num(data.stats.days7.failed)} warn={data.stats.days7.failed > 0} />
          <Fact k="صُرف (7 أيام)" v={money(data.stats.days7.spend, cur)} />
          <Fact k="نجح (30 يومًا)" v={num(data.stats.days30.ok)} />
          <Fact k="فشل (30 يومًا)" v={num(data.stats.days30.failed)} warn={data.stats.days30.failed > 0} />
          <Fact k="صُرف (30 يومًا)" v={money(data.stats.days30.spend, cur)} />
        </dl>
        <p className="text-xs text-muted">
          {data.stats.lastOkAt ? `آخر شراء ناجح: ${dateTime(data.stats.lastOkAt)}` : 'لا شراء ناجح في آخر 30 يومًا.'}
        </p>
      </section>
    </div>
  );
}

// ─── ما عنده ───

function CatalogTab({ data, active }: { data: SupplierOverview; active: boolean }) {
  const c = data.catalog;
  if (c.kind === 'gamesdrop') {
    return (
      <div className="flex flex-col gap-4">
        <GamesDropCatalogCard c={c} />
        <CatalogImport active={active} />
        <DraftImport providerId={data.provider.id} />
      </div>
    );
  }
  if (c.kind === 'reloadly') return <ReloadlyCatalogCard c={c} />;
  if (data.provider.code === 'bulkepin') {
    return (
      <Empty>
        لا إحصاء محفوظ لكتالوج Bulk Epin. تصفّحه من «ما نبيعه منه» ← «ربط منتج» (شحن، بطاقات، مفاتيح)، أو صدّر كل أسعاره من صفحة المورّدين
        («تصدير أسعار الشراء»).
      </Empty>
    );
  }
  if (data.provider.code === 'fazercards') {
    return (
      <Empty>
        كتالوج FazerCards لا يُحفظ هنا، بل يُقرأ منهم مباشرة عند الطلب. لرؤية منتجاته وأسعاره: «ما نبيعه منه» ← «ربط منتج» ثم اكتب اسم
        اللعبة أو البطاقة (مثلًا PUBG) واختر النوع، أو صدّر كل أسعاره من صفحة المورّدين («تصدير أسعار الشراء» ← «ابدأ التصدير»).
      </Empty>
    );
  }
  return <Empty>لا يوجد إحصاء لكتالوج هذا المورّد.</Empty>;
}

function Counts({ title, counts, label }: { title: string; counts: Record<string, number>; label?: (k: string) => string }) {
  const entries = Object.entries(counts);
  if (!entries.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-sm font-bold">{title}</h3>
      <div className="flex flex-wrap gap-1.5">
        {entries.map(([k, n]) => <Chip key={k} label={`${label ? label(k) : k}: ${num(n)}`} cls="bg-line/40" />)}
      </div>
    </div>
  );
}

const when = (at: string | null | undefined) => (at ? dateTime(at) : '—');

function GamesDropCatalogCard({ c }: { c: GamesDropCatalog }) {
  return (
    <section className="surface flex flex-col gap-4 p-5">
      <div>
        <h2 className="text-lg font-extrabold">كتالوج GamesDrop</h2>
        <p className="text-sm text-muted">من آخر إحصاء للكتالوج ({when(c.census?.at)})، دون نداء للمورّد الآن.</p>
      </div>
      {c.census ? (
        <>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <Fact k="كل العروض" v={num(c.census.total)} />
            <Fact k="قابلة للبيع في بلدك" v={num(c.census.canSell)} />
            <Fact k="عندك منها" v={num(c.census.alreadyLinked)} />
            <Fact k="ليست عندك" v={num(c.census.notLinked)} />
          </dl>
          <Counts title="العروض حسب النوع" counts={c.census.byCategory} label={(k) => CATEGORY_AR[k] ?? k} />
          <Counts title="ما لا يُباع ولماذا" counts={c.census.notSellable} label={(k) => NOT_SELLABLE_AR[k] ?? k} />
          <Counts title="أكثر ما ليس عندك" counts={c.census.newTopProducts} />
        </>
      ) : (
        <p className="text-sm text-muted">لم يُحصَ الكتالوج بعد؛ يُحصى تلقائيًا بعد دقائق من تشغيل الخادم.</p>
      )}
      {c.bulk && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-bold">{`الأقسام الكبيرة (آخر تحديث ${when(c.bulk.at)})`}</h3>
          <div className="flex flex-wrap gap-1.5">
            <Chip label={`مفاتيح الألعاب: ${num(c.bulk.keys?.total ?? 0)} (أُضيف ${num(c.bulk.keys?.created ?? 0)}، بقي ${num(c.bulk.keys?.remaining ?? 0)})`} cls="bg-line/40" />
            <Chip label={`بطاقات الدول الأخرى: ${num(c.bulk.intl?.total ?? 0)} (أُضيف ${num(c.bulk.intl?.created ?? 0)}، بقي ${num(c.bulk.intl?.remaining ?? 0)})`} cls="bg-line/40" />
            {(c.bulk.paused ?? 0) > 0 && <Chip label={`أوقف لعدم التوفّر: ${num(c.bulk.paused)}`} cls="bg-warn/12 text-warn" />}
            {(c.bulk.raised ?? 0) > 0 && <Chip label={`رُفع سعره: ${num(c.bulk.raised)}`} cls="bg-warn/12 text-warn" />}
          </div>
        </div>
      )}
    </section>
  );
}

function ReloadlyCatalogCard({ c }: { c: ReloadlyCatalog }) {
  const k = c.census;
  return (
    <div className="flex flex-col gap-4">
      <section className="surface flex flex-col gap-4 p-5">
        <div>
          <h2 className="text-lg font-extrabold">كتالوج Reloadly</h2>
          <p className="text-sm text-muted">من آخر إحصاء للكتالوج ({when(k?.at)})، دون نداء للمورّد الآن.</p>
        </div>
        {!k && <p className="text-sm text-muted">لم يُحصَ الكتالوج بعد؛ يُحصى تلقائيًا بعد ربط الحساب بدقائق.</p>}
        {k?.sandbox && <Notice text="الإحصاء من وضع التجربة: الأسعار والكتالوج قد لا تطابق الحساب الحقيقي." />}
        {k && (
          <>
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <Fact k="شركات اتصال" v={num(k.operators?.total ?? 0)} />
              <Fact k="دولها" v={num(k.operators?.countries ?? 0)} />
              <Fact k="بطاقات هدايا" v={num(k.giftcards?.total ?? 0)} />
              <Fact k="علامات البطاقات" v={num(k.giftcards?.brands ?? 0)} />
            </dl>
            {k.mauritania && (
              <div className="flex flex-col gap-1.5">
                <h3 className="text-sm font-bold">شركات موريتانيا عنده</h3>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(k.mauritania).map(([name, v]) => (
                    <Chip key={name} label={`${name}: ${v ? 'موجودة' : 'غير موجودة'}`} cls={v ? 'bg-ok/12 text-ok' : 'bg-line/40'} />
                  ))}
                </div>
              </div>
            )}
            <Counts title="شركات الاتصال في دولنا المختارة" counts={k.airtimeCountries} label={areaName} />
            <Counts title="أكثر الدول شركات اتصال" counts={k.operators?.byCountry ?? {}} label={areaName} />
            <Counts title="البطاقات حسب الدولة" counts={k.giftcards?.byCountry ?? {}} label={areaName} />
            <Counts title="البطاقات حسب النوع" counts={k.giftcards?.byCategory ?? {}} />
            {k.visa > 0 && <p className="text-sm">{`بطاقات Visa/Mastercard مسبقة الدفع: ${num(k.visa)}`}</p>}
            {k.missingBrands.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <h3 className="text-sm font-bold">علامات عنده ليست في متجرك</h3>
                <div className="flex flex-wrap gap-1.5">
                  {k.missingBrands.map((b) => <Chip key={b.key} label={`${b.name} (${num(b.products)})`} cls="bg-warn/12 text-warn" />)}
                </div>
              </div>
            )}
            {k.compare && (
              <p className="text-sm">
                {`مقارنة بـ GamesDrop: ${num(k.compare.matched ?? 0)} منتجًا متطابقًا، أرخص عند Reloadly ${num(k.compare.cheaperAtReloadly ?? 0)}، وعند GamesDrop ${num(k.compare.cheaperAtGamesDrop ?? 0)}. `}
                <Link href="/suppliers/compare" className="font-bold text-teal underline">كل المقارنات</Link>
              </p>
            )}
          </>
        )}
      </section>
      {c.airtime && (
        <section className="surface flex flex-col gap-3 p-5">
          <h2 className="text-lg font-extrabold">قسم «رصيد الهاتف للدول»</h2>
          <p className="text-sm text-muted">{`آخر مزامنة: ${when(c.airtime.at)}${c.airtime.complete === false ? ' (لم تكتمل)' : ''}`}</p>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <Fact k="شركات" v={num(c.airtime.operators ?? 0)} />
            <Fact k="دول" v={num(c.airtime.countries ?? 0)} />
            <Fact k="منتجات القسم" v={num(c.airtime.existing ?? 0)} />
            <Fact k="أُضيف في آخر مزامنة" v={num(c.airtime.created ?? 0)} />
          </dl>
        </section>
      )}
    </div>
  );
}

// ─── ما نبيعه منه ───

function ProductsTab({ data, active, dailyLimit }: { data: SupplierOverview; active: boolean; dailyLimit: number | null }) {
  const p = data.products;
  const flags = (Object.entries(p.stopFlags) as Array<[StopFlag, number]>).filter(([, n]) => n > 0);
  return (
    <div className="flex flex-col gap-4">
      <section className="surface flex flex-col gap-4 p-5">
        <h2 className="text-lg font-extrabold">منتجاتك من هذا المورّد</h2>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
          <Fact k="مربوطة" v={num(p.total)} />
          <Fact k="تُباع تلقائيًا" v={num(p.selling)} />
          <Fact k="مخفية / متوقفة" v={num(p.hidden)} warn={p.hidden > 0} />
          <Fact k="ظاهرة بلا شراء تلقائي" v={num(p.linkOff)} />
          <Fact k="سعرها مجمّد" v={num(p.priceLocked)} />
        </dl>
        {flags.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <h3 className="text-sm font-bold">لماذا توقفت (تلقائيًا)</h3>
            <ul className="flex flex-col gap-1 text-sm">
              {flags.map(([f, n]) => (
                <li key={f} className="flex justify-between gap-3 rounded-lg bg-ink-400/5 px-3 py-2">
                  <span>{STOP_LABEL[f]}</span>
                  <b>{num(n)}</b>
                </li>
              ))}
            </ul>
            {p.airtimeHeldReasons.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {p.airtimeHeldReasons.map((r) => (
                  <Chip key={r.reason} label={`محجوب: ${HELD_REASON[r.reason] ?? r.reason} (${num(r.count)})`} cls="bg-warn/12 text-warn" />
                ))}
              </div>
            )}
            <p className="text-xs text-muted">المخفي بيدك لا يظهر هنا سببًا؛ يبقى كما تركته.</p>
          </div>
        )}
        {p.byCategory.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <h3 className="text-sm font-bold">حسب القسم</h3>
            <ul className="flex flex-col gap-1 text-sm">
              {p.byCategory.map((c) => (
                <li key={c.slug} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-ink-400/5 px-3 py-2">
                  <span className="font-semibold">{c.name}</span>
                  <span className="text-muted">{`${num(c.total)} مربوط · ${num(c.selling)} يُباع · ${num(c.hidden)} مخفي`}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {p.stoppedSample.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <h3 className="text-sm font-bold">آخر المنتجات المتوقفة</h3>
            <ul className="flex flex-col gap-1 text-sm">
              {p.stoppedSample.map((x) => (
                <li key={x.id} className="flex flex-col gap-0.5 rounded-lg bg-ink-400/5 px-3 py-2">
                  <Link href={`/products/${x.id}`} className="font-semibold underline"><bdi>{x.name}</bdi></Link>
                  <span className="text-xs text-muted">
                    {x.stop ? `${STOP_LABEL[x.stop.flag]}${x.stop.reason ? ` (${HELD_REASON[x.stop.reason] ?? x.stop.reason})` : ''}` : 'أخفيته بنفسك'}
                    {` · ${dateTime(x.at)}`}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {p.total === 0 && <Empty>لا منتج مربوط بهذا المورّد بعد.</Empty>}
      </section>
      {data.provider.code === 'fazercards' && (
        <>
          <MatchSuggestions providerId={data.provider.id} supplier="FazerCards" active={active} />
          <LinksSection providerId={data.provider.id} active={active} supplier="FazerCards" kinds={BULKEPIN_KINDS} />
        </>
      )}
      {data.provider.code === 'gamesdrop' && (
        <>
          <ActivateAvailable providerId={data.provider.id} active={active} dailyLimit={dailyLimit} />
          <LinksSection providerId={data.provider.id} active={active} />
        </>
      )}
      {data.provider.code === 'bulkepin' && (
        <>
          <MatchSuggestions providerId={data.provider.id} supplier="Bulk Epin" active={active} />
          <LinksSection providerId={data.provider.id} active={active} supplier="Bulk Epin" kinds={BULKEPIN_KINDS} />
        </>
      )}
    </div>
  );
}

// ─── الطلبات الأخيرة ───

function OrdersTab({ data, currency }: { data: SupplierOverview; currency: string | null }) {
  if (!data.attempts.length) return <Empty>لم يُشترَ شيء من هذا المورّد بعد.</Empty>;
  return (
    <section className="surface flex flex-col gap-3 p-5">
      <div>
        <h2 className="text-lg font-extrabold">آخر 20 محاولة شراء</h2>
        <p className="text-sm text-muted">كل محاولة شراء تلقائي لبند طلب، ناجحة أو فاشلة، بتكلفتها عند المورّد.</p>
      </div>
      <ul className="flex flex-col gap-2">
        {data.attempts.map((a) => {
          const item = a.itemStatus ? statusChip(a.itemStatus) : null;
          return (
            <li key={a.id} className="flex flex-col gap-1 rounded-xl border border-line p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold"><bdi>{a.productName ?? 'طلب تجريبي'}</bdi></span>
                {a.success ? <Chip label="نجح" cls="bg-ok/12 text-ok" /> : <Chip label="فشل" cls="bg-bad/10 text-bad" />}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                {a.orderId && a.orderNumber && (
                  <Link href={`/orders/${a.orderId}`} className="font-semibold text-teal underline" dir="ltr">{a.orderNumber}</Link>
                )}
                <span dir="ltr">{money(a.cost, currency)}</span>
                <span>{dateTime(a.createdAt)}</span>
                {a.attemptNo > 1 && <span>{`المحاولة ${num(a.attemptNo)}`}</span>}
                {item && <Chip label={`البند: ${item.label}`} cls={item.cls} />}
              </div>
              {/* «سلّم يدويًا وأغلق» شراء ناجح أغلقه الموظف، فلا يُعرض كخطأ */}
              {a.errorCode === 'closed_staff_delivered' ? (
                <p className="text-xs text-muted">سلّمه الموظف يدويًا وأغلق طلب المورّد</p>
              ) : (
                a.errorCode && <p className="text-xs text-bad" dir="ltr" style={{ textAlign: 'right' }}>{a.errorCode}</p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
