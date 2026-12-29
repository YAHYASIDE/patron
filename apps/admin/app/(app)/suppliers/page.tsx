'use client';

import Link from 'next/link';
import Notice from '@/components/Notice';
import { useFetch } from '@/lib/hooks';
import { dateTime, num } from '@/lib/format';
import { Chip, Empty, Skeleton } from '@/components/IntelBits';
import { money, SUPPLIER_ABOUT, type SupplierCard } from '@/lib/suppliers';
import { ConnectCard, PriceWatch, ReloadlyConnect } from '@/components/suppliers/SupplierTools';
import { PriceExport } from '@/components/suppliers/PriceExport';
import { SupplierTopups } from '@/components/suppliers/SupplierTopups';
import { BulkEpinConnect } from '@/components/suppliers/BulkEpinTools';
import { FazerCardsConnect } from '@/components/suppliers/FazerCards';
import { AwaitingBalance, DeferredSettingsCard } from '@/components/suppliers/AwaitingBalance';

/**
 * «المورّدون» (طلب المالك، 18 ديسمبر 2026): بطاقة لكل مورّد تفتح صفحته الكاملة، ورابط لمقارنة الأسعار.
 * الفحص اليومي للأسعار يبقى هنا لأنه يخص كل المورّدين، وربط مورّد جديد يظهر هنا إن لم يُربط بعد.
 */
export default function SuppliersPage() {
  const { data, error, loading, reload } = useFetch<SupplierCard[]>('/admin/providers/board', { live: 60_000 });
  const rows = data ?? [];
  const has = (code: string) => rows.some((r) => r.code === code);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold">المورّدون</h1>
          <p className="mt-1 text-sm text-muted">
            كل مورّد وحده: رصيده، ما عنده، ما نبيعه منه، وطلباته الأخيرة. اضغط على المورّد لترى كل شيء عنه.
          </p>
        </div>
        <Link href="/suppliers/compare" className="flex min-h-11 items-center rounded-xl bg-teal px-4 font-bold text-white">
          مقارنة الأسعار
        </Link>
      </div>

      {error && <Notice text={error} />}
      {loading && !data && <Skeleton rows={2} h="h-40" />}
      {data && rows.length === 0 && <Empty>لا يوجد مورّد بعد. اربط حسابك عند GamesDrop أو Reloadly أو Bulk Epin من الأسفل.</Empty>}

      {rows.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((r) => <SupplierTile key={r.id} r={r} />)}
        </div>
      )}

      {/* التسليم المؤجَّل: ما دُفع وينتظر شحن رصيد مورّد، والمبلغ الذي يكفي */}
      <AwaitingBalance />

      {data && !has('gamesdrop') && <ConnectCard onDone={() => reload()} />}
      {data && !has('reloadly') && <ReloadlyConnect onDone={() => reload()} />}
      {data && !has('bulkepin') && <BulkEpinConnect onDone={() => reload()} />}
      {data && !has('fazercards') && <FazerCardsConnect onDone={() => reload()} />}

      <SupplierTopups />

      <DeferredSettingsCard />

      <PriceExport />

      <PriceWatch />
    </div>
  );
}

function SupplierTile({ r }: { r: SupplierCard }) {
  const cur = r.currency ?? '';
  const limitHit = r.dailyLimit !== null && r.dailyLimit > 0 && r.spentToday >= r.dailyLimit;
  return (
    <Link
      href={`/suppliers/${r.id}`}
      className="surface flex flex-col gap-3 p-4 transition hover:border-teal focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-extrabold">{r.name}</h2>
          <p className="text-xs text-muted">{SUPPLIER_ABOUT[r.code] ?? 'مورّد قديم غير مُختبر'}</p>
        </div>
        <span aria-hidden className="text-muted">‹</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {r.isHealthy ? <Chip label="متصل" cls="bg-ok/12 text-ok" /> : <Chip label="غير متصل" cls="bg-bad/10 text-bad" />}
        {!r.isActive && <Chip label="موقوف" cls="bg-ink-400/15 text-muted" />}
        {r.sandbox && <Chip label="وضع التجربة" cls="bg-warn/12 text-warn" />}
        {r.legacy && <Chip label="قديم" cls="bg-ink-400/15 text-muted" />}
        {r.failedToday > 0 && <Chip label={`فشل اليوم: ${num(r.failedToday)}`} cls="bg-bad/10 text-bad" />}
        {limitHit && <Chip label="بلغ حد اليوم" cls="bg-warn/12 text-warn" />}
      </div>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <Mini k="الرصيد" v={money(r.balance, cur)} />
        <Mini k="صُرف اليوم" v={r.dailyLimit === null ? money(r.spentToday, cur) : `${money(r.spentToday)} / ${money(r.dailyLimit, cur)}`} />
        <Mini k="منتجات مربوطة" v={num(r.linkedProducts)} />
        <Mini k="تُباع تلقائيًا الآن" v={num(r.sellingProducts)} />
      </dl>
      <p className="text-[11px] text-muted">
        {r.lastHealthCheckAt ? `آخر فحص للرصيد: ${dateTime(r.lastHealthCheckAt)}` : 'لم يُفحص الرصيد بعد: افتح المورّد لفحصه الآن.'}
      </p>
    </Link>
  );
}

function Mini({ k, v }: { k: string; v: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-ink-400/5 p-2.5">
      <dt className="text-[11px] text-muted">{k}</dt>
      <dd className="mt-0.5 truncate font-extrabold" dir="ltr" style={{ textAlign: 'right' }}>{v}</dd>
    </div>
  );
}
