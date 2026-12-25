'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useMe } from '@/lib/session';
import { useT } from '@/lib/i18n';
import { WhatsAppMark, supportNumber } from './WhatsAppHelp';

// The sign-in page has its own WhatsApp button; checkout keeps the customer on paying.
const HIDDEN = ['/login', '/register', '/checkout'];
// Pages with a buy bar pinned to the bottom on phones: sit above it.
const HAS_BUY_BAR = /^\/(brands|products)\/[^/]+/;

/**
 * A WhatsApp button on every page, so a customer with a question reaches the
 * owner in one tap. The message already says who they are and where they are.
 * Hidden when the owner has not set a number.
 */
export default function WhatsAppFab() {
  const t = useT();
  const pathname = usePathname();
  const { me } = useMe();
  const [number, setNumber] = useState<string | null>(null);
  // يختفي أثناء النزول في الصفحة (كان يغطي سعرًا أو زرًا تحته)، ويعود عند الصعود أو التوقف قرب الأعلى
  const [tucked, setTucked] = useState(false);
  useEffect(() => {
    supportNumber().then(setNumber);
  }, []);
  useEffect(() => {
    let last = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      if (Math.abs(y - last) < 8) return;
      setTucked(y > last && y > 120);
      last = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  if (!number || HIDDEN.includes(pathname)) return null;

  const order = pathname.match(/^\/orders\/([^/]+)/);
  // the owner reads Arabic: the message stays Arabic whatever the page's language
  const lines = [
    'مرحبًا،',
    me ? `أنا ${me.fullName}${me.phone ? ` (${me.phone})` : ''}` : null,
    order ? `عندي سؤال عن طلبي: ${window.location.origin}/orders/${order[1]}` : 'أحتاج مساعدة في متجر patron.',
  ].filter(Boolean);
  const href = `https://wa.me/${number.replace(/\D/g, '')}?text=${encodeURIComponent(lines.join('\n'))}`;

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t('راسلنا على واتساب')}
      className={`fixed end-3 z-40 grid h-12 w-12 place-items-center rounded-full bg-[#1FA855] text-white shadow-float transition duration-200 hover:scale-105 motion-reduce:transition-none lg:bottom-6 lg:h-14 lg:w-14 ${
        HAS_BUY_BAR.test(pathname) ? 'bottom-28' : 'bottom-4'
      } ${tucked ? 'pointer-events-none translate-y-24 opacity-0 lg:pointer-events-auto lg:translate-y-0 lg:opacity-100' : ''}`}
    >
      <WhatsAppMark size={26} />
    </a>
  );
}
