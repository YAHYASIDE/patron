'use client';

import Link from 'next/link';
import { useT } from '@/lib/i18n';

export const PAYMENT_NETWORKS = ['Visa', 'Mastercard', 'American Express'] as const;

const colors = {
  Visa: 'bg-[#152958] text-white',
  Mastercard: 'bg-[#302128] text-white',
  'American Express': 'bg-[#146184] text-white',
};

export function PaymentNetworkCard({ network }: { network: typeof PAYMENT_NETWORKS[number] }) {
  return (
    <div className={`relative flex aspect-[1.65] min-w-0 flex-col justify-between overflow-hidden rounded-xl p-3 shadow-card ${colors[network]}`}>
      <span aria-hidden className="absolute -end-8 -top-12 h-32 w-32 rounded-full border-[18px] border-white/10" />
      <span aria-hidden className="h-4 w-6 rounded border border-white/30 bg-gradient-to-br from-amber-100 to-amber-500" />
      <b dir="ltr" className="relative break-words text-xs font-extrabold sm:text-base">{network}</b>
    </div>
  );
}

export default function PaymentCardsEntry() {
  const t = useT();
  return (
    <section className="mx-auto max-w-page px-4 pt-6">
      <Link href="/payment-cards" className="surface block rounded-2xl p-4 shadow-card transition hover:shadow-float sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-extrabold">{t('بطاقات الدفع')}</h2>
          <span className="text-sm font-bold text-teal">{t('عرض البطاقات')} ↗</span>
        </div>
        <p className="mt-1 text-sm text-muted">{t('قسائم بطاقات الدفع قيد التجهيز')}</p>
        <div className="mt-3 grid grid-cols-3 gap-2 sm:max-w-lg sm:gap-3">
          {PAYMENT_NETWORKS.map((network) => <PaymentNetworkCard key={network} network={network} />)}
        </div>
      </Link>
    </section>
  );
}

