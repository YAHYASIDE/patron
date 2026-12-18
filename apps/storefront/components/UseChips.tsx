'use client';

import Link from 'next/link';
import { useEffect, useRef, type CSSProperties } from 'react';
import { cardsHref, type CardUse, type CardUseId } from '@/lib/card-uses';
import { useT } from '@/lib/i18n';
import CardUsesButton from './CardUsesDrawer';

/**
 * رقاقات أقسام بطاقات الدول الأخرى (طلب المالك: «ملونة لون 3D وقياسهم واحد كلهم»): لكل قسم لونه
 * بتدرّج وحافة بارزة تنخفض عند الضغط، ومقاس واحد للجميع، والمختارة تلمع (components/discovery.css).
 */

/** ألوان كل قسم: بداية التدرّج ونهايته، ثم الحافة السفلية البارزة. */
const TONES: Record<CardUseId | 'all', [string, string, string]> = {
  all: ['#16a394', '#0d6d64', '#074a44'],
  games: ['#8b5cf6', '#6d28d9', '#4c1d95'],
  subscriptions: ['#3b82f6', '#1d4ed8', '#1e3a8a'],
  social: ['#ec4899', '#be185d', '#831843'],
  entertainment: ['#ef4444', '#b91c1c', '#7f1d1d'],
  shopping: ['#fb923c', '#ea580c', '#9a3412'],
  work: ['#0ea5e9', '#0369a1', '#0c4a6e'],
  travel: ['#22c55e', '#15803d', '#14532d'],
  wallets: ['#d4a017', '#a16207', '#713f12'],
  other: ['#64748b', '#334155', '#1e293b'],
};

const toneOf = (id: CardUseId | 'all') => {
  const [a, b, c] = TONES[id];
  return { '--c1': a, '--c2': b, '--c3': c } as CSSProperties;
};

/** زر «الأقسام» بالشكل البارز نفسه؛ يوضع أعلى القسم في جهة البداية (اليمين في العربية). */
export function UsesButton({ current, q, className = '' }: { current?: CardUseId | null; q?: string; className?: string }) {
  return <CardUsesButton current={current} q={q} className={`use-btn ${className}`} />;
}

/**
 * صف الرقاقات: «الكل» ثم الأقسام. على الهاتف يُمرَّر أفقيًا؛ wrap: يلتفّ على الشاشات المتوسطة فأعرض.
 * onPage: في صفحة البطاقات نفسها (يستبدل العنوان بلا تمرير، ويُبقي البحث).
 */
export default function UseChips({
  uses,
  current,
  q,
  onPage = false,
  className = '',
}: {
  uses: CardUse[];
  current?: CardUseId | null;
  q?: string;
  onPage?: boolean;
  className?: string;
}) {
  const t = useT();
  const nav = useRef<HTMLElement>(null);
  // الرقاقة المختارة تظهر في الصف حتى لو كانت بعيدة (قسم في آخر الصف على الهاتف)
  useEffect(() => {
    // تمرير أفقي للصف وحده (لا تتحرك الصفحة عموديًا)، يعمل في الاتجاهين
    const box = nav.current;
    const here = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !here) return;
    const a = here.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    box.scrollBy({ left: a.left + a.width / 2 - (b.left + b.width / 2) });
  }, [current]);
  const items: Array<{ id: CardUseId | null; label: string; full: string; emoji: string }> = [
    { id: null, label: t('الكل'), full: t('كل البطاقات'), emoji: '🌍' },
    ...uses.map((u) => ({ id: u.id, label: t(u.short ?? u.label), full: t(u.label), emoji: u.emoji })),
  ];
  return (
    <nav ref={nav} aria-label={t('الأقسام')} className={`no-scrollbar -mx-4 overflow-x-auto px-4 ${className}`}>
      {/* مسافة تحت الصف: الحافة البارزة والظل لا يُقصّان */}
      <ul className="flex w-max snap-x gap-2.5 pb-2.5 pt-1 md:w-auto md:flex-wrap">
        {items.map((x) => {
          const here = current !== undefined && current === x.id;
          return (
            <li key={x.id ?? 'all'} className="snap-start">
              <Link
                href={cardsHref(x.id, onPage ? q : undefined)}
                replace={onPage}
                scroll={!onPage}
                aria-current={here ? 'page' : undefined}
                title={x.full}
                style={toneOf(x.id ?? 'all')}
                className="use-chip"
              >
                <span aria-hidden className="use-chip-icon">
                  {x.emoji}
                </span>
                <span className="line-clamp-2">{x.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
