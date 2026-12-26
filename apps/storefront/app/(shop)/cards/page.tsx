'use client';

import BulkSectionPage from '@/components/BulkSection';
import PaymentCardsEntry from '@/components/PaymentCardsEntry';

/** بطاقات الدول الأخرى (قسم intl-cards): بحث في الخادم، ثلاثون في كل صفحة. */
export default function CardsPage() {
  return <><PaymentCardsEntry /><BulkSectionPage id="cards" /></>;
}

