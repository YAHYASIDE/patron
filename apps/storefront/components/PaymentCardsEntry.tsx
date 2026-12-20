'use client';

import Link from 'next/link';
import { useT } from '@/lib/i18n';

export const PAYMENT_NETWORKS = ['Visa', 'Mastercard', 'American Express'] as const;

export function PaymentNetworkCard({ network, value }: { network: typeof PAYMENT_NETWORKS[number]; value?: string }) {
  const variant = network === 'Visa' ? 'visa' : network === 'Mastercard' ? 'master' : 'amex';
  return (
    <span dir="ltr" className={'patron-credit patron-credit-' + variant}>
      <span className="patron-credit-chip" aria-hidden />
      {value && <span className="patron-credit-value">{value}</span>}
      <b>{network}</b>
      {variant === 'master' && <span className="patron-credit-mark" aria-hidden />}
    </span>
  );
}

export default function PaymentCardsEntry() {
  const t = useT();
  return (
    <section className="mx-auto max-w-page px-4 pt-6">
      <Link href="/payment-cards" className="surface patron-credit-entry block rounded-2xl p-4 shadow-card transition hover:shadow-float sm:p-5">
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

