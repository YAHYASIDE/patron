'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { catalog, type PrepaidPreviewCard } from '@/lib/api';
import { foldText } from '@/lib/discovery';
import { useT } from '@/lib/i18n';
import { PAYMENT_NETWORKS, PaymentNetworkCard } from '@/components/PaymentCardsEntry';

const PER_PAGE = 24;

export default function PaymentCardsPage() {
  return <Suspense fallback={null}><PaymentCardsInner /></Suspense>;
}

function PaymentCardsInner() {
  const t = useT();
  const [cards, setCards] = useState<PrepaidPreviewCard[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [network, setNetwork] = useState<typeof PAYMENT_NETWORKS[number] | 'all'>('all');
  const params = useSearchParams();
  const query = (params.get('q') ?? '').slice(0, 100);
  const [search, setSearch] = useState(query);
  const [market, setMarket] = useState<'GLOBAL' | 'MR'>('GLOBAL');
  useEffect(() => { setSearch(query); setPage(0); }, [query]);
  const [page, setPage] = useState(0);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    catalog.prepaidCards('GLOBAL').then((data) => {
      if (alive) setCards(data.cards);
    }).catch(() => {
      if (alive) setFailed(true);
    });
    return () => { alive = false; };
  }, [attempt]);

  const filtered = useMemo(() => (cards ?? []).filter((card) =>
    (network === 'all' || card.network === network) &&
    (market === 'GLOBAL' || card.mauritania === 'allowed') &&
    foldText([card.name, card.network, card.face, card.currency, card.country, card.region].join(' ')).includes(foldText(search).replace(/ماستر\s*كارد/g, 'mastercard').replace(/فيزا/g, 'visa').replace(/امريكان اكسبريس/g, 'american express'))),
    [cards, network, search, market]);
  const lastPage = Math.max(0, Math.ceil(filtered.length / PER_PAGE) - 1);
  const activePage = Math.min(page, lastPage);

  return (
    <div className="mx-auto max-w-page px-4 pb-12 pt-6 sm:pt-10">
      <div className="surface rounded-2xl p-4 shadow-card sm:p-6">
        <h1 className="text-2xl font-extrabold sm:text-3xl">{t('بطاقات الدفع')}</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{t('قسائم بطاقات الدفع')}</p>
        <div className="mt-5 grid grid-cols-3 gap-2 sm:max-w-2xl sm:gap-4">
          {PAYMENT_NETWORKS.map((n) => (
            <button type="button" key={n} aria-pressed={network === n} onClick={() => { setNetwork(n); setPage(0); }}
              className={`min-w-0 rounded-xl p-1 text-start transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal ${network === n ? 'ring-2 ring-teal' : ''}`}>
              <PaymentNetworkCard network={n} />
              {cards && <span className="mt-2 block text-xs font-bold text-muted">
                {cards.some((c) => c.network === n && c.productId) ? t('متاحة للشراء') : cards.some((c) => c.network === n) ? t('قيد التحقق') : t('لا عروض مؤهلة حاليًا')}
              </span>}
            </button>
          ))}
        </div>
        <p className="mt-5 rounded-xl border border-gold/30 bg-gold/10 p-3 text-sm leading-relaxed">
          {t('تُشترى القسائم المفعلة فقط؛ تستبدلها لدى المصدر وفق شروط البلد والرسوم والتحقق من الهوية.')}
          <span className="mt-1 block">{t('البلدان الأخرى معروضة للمعاينة، وليست مفعلة للبيع تلقائيًا.')}</span>
        </p>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button type="button" aria-pressed={network === 'all'} onClick={() => { setNetwork('all'); setPage(0); }}
          className={`surface min-h-11 rounded-xl px-4 text-sm font-bold ${network === 'all' ? '!text-teal ring-1 ring-teal' : ''}`}>{t('الكل')}</button>
        <select value={market} onChange={e => { setMarket(e.target.value === 'MR' ? 'MR' : 'GLOBAL'); setPage(0); }} aria-label={t('منطقة البطاقة')} className="surface min-h-11 rounded-xl px-3 text-sm">
          <option value="GLOBAL">{t('كل الدول')}</option>
          <option value="MR">{t('مرشحات موريتانيا')}</option>
        </select>
        <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }}
          aria-label={t('البحث في بطاقات الدفع')} placeholder={t('البحث في بطاقات الدفع')}
          className="surface min-h-11 min-w-[12rem] flex-1 rounded-xl border border-[rgb(var(--line))] px-4 text-sm" />
      </div>

      {failed ? (
        <div role="alert" className="surface mt-4 rounded-xl p-4 text-sm">
          {t('تعذّر تحميل بطاقات الدفع.')} <button type="button" className="font-bold text-teal underline" onClick={() => setAttempt((n) => n + 1)}>{t('إعادة المحاولة')}</button>
        </div>
      ) : cards === null ? (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3" aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => <div key={i} className="skel h-32 rounded-2xl" />)}
        </div>
      ) : filtered.length ? (
        <>
          <p className="mt-4 text-sm text-muted" aria-live="polite">{t('العروض: {n}', { n: filtered.length })}</p>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {filtered.slice(activePage * PER_PAGE, (activePage + 1) * PER_PAGE).map((card) => (
              <article key={JSON.stringify(card)} className="surface patron-offer flex min-w-0 flex-col rounded-2xl p-3 shadow-card sm:p-4">
                <PaymentNetworkCard network={card.network} value={card.face + (card.faceMax !== null ? '–' + card.faceMax : '') + ' ' + card.currency} />
                <p dir="auto" className="mt-3 break-words text-sm font-bold">{card.name.replace(/^Rewarble MasterCard GLB - Rewarble MasterCard .*? Gift Card - Other - Global$/i, 'Rewarble Mastercard')}</p>
                <p className="mt-1 text-xs text-muted" dir="auto">{card.country || card.region || t('المنطقة غير مؤكدة')}</p>
                <p className="mt-1 text-xs text-muted">{t(card.mauritania === 'allowed' ? 'مرشحة لموريتانيا' : card.mauritania === 'blocked' ? 'غير مؤهلة في موريتانيا' : 'الأهلية غير مؤكدة')}{card.available === false ? ' · ' + t('غير متوفّر') : ''}</p>
                <p dir="ltr" className="sr-only">{card.face}{card.faceMax !== null ? `–${card.faceMax}` : ''} {card.currency}</p>
                <p className="mt-auto pt-2 text-xs text-muted">{t('قيمة القسيمة — ليست سعر البيع')}</p>
                {card.productId && card.mauritania === 'allowed' && card.available !== false ? <Link href={`/products/${encodeURIComponent(card.productId)}`} className="mt-2 rounded-lg bg-teal px-2 py-3 text-center text-sm font-bold text-white">{t('شراء القسيمة')}</Link> : <span className="mt-2 rounded-lg bg-[rgb(var(--surface-2))] px-2 py-2 text-center text-xs font-bold text-muted">{t('غير متاحة للشراء بعد')}</span>}
              </article>
            ))}
          </div>
          {lastPage > 0 && <div className="mt-5 flex items-center justify-center gap-3">
            <button type="button" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}
              className="surface min-h-11 rounded-xl px-4 font-bold text-teal disabled:opacity-40">{t('السابق')}</button>
            <span dir="ltr" className="text-sm text-muted">{activePage + 1} / {lastPage + 1}</span>
            <button type="button" disabled={activePage === lastPage} onClick={() => setPage(activePage + 1)}
              className="surface min-h-11 rounded-xl px-4 font-bold text-teal disabled:opacity-40">{t('التالي')}</button>
          </div>}
        </>
      ) : (
        <div className="surface mt-4 rounded-2xl p-6 text-center text-sm text-muted">{t('لا توجد عروض مطابقة مؤهلة في الملف الحالي.')}</div>
      )}
      <Link href="/support" className="mt-6 inline-flex min-h-11 items-center font-bold text-teal hover:underline">{t('الدعم')}</Link>
    </div>
  );
}

