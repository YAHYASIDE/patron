'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { BASE, catalog } from '@/lib/api';
import type { Brand } from '@/lib/brands';
import { useLang, useT } from '@/lib/i18n';
import { fallbackBanners, type Banner } from '@/lib/home-promos';
import CatalogArt from './CatalogArt';
import { catalogSource } from '@/lib/catalog-art';
import Countdown from './Countdown';

const TONE: Record<Banner['tone'], string> = {
  teal: 'bg-gradient-to-br from-[#093d49] via-[#0c6263] to-[#0d353d] text-white',
  gold: 'bg-gradient-to-br from-[#34280e] via-[#75501d] to-[#34280e] text-white',
  ink: 'bg-gradient-to-br from-ink-800 to-ink-950 text-white',
  rose: 'bg-gradient-to-br from-[#561c3d] via-[#9f315a] to-[#401d4c] text-white',
};


function href(b: Banner): string | null {
  if (b.linkType === 'offers') return '/products?offers=1';
  if (b.linkType === 'product' && b.linkValue) return '/products/' + encodeURIComponent(b.linkValue);
  if (b.linkType === 'url' && b.linkValue) return catalogSource(b.linkValue);
  return null;
}

const imageSrc = (url: string) => url.startsWith('/uploads/') ? BASE + url : url;

function Card({ b, onEnd }: { b: Banner; onEnd: (id: string) => void }) {
  const lang = useLang();
  const ended = useCallback(() => onEnd(b.id), [b.id, onEnd]);
  const localized = (ar: string, fr: string, en: string) => lang === 'ar' ? ar : lang === 'fr' ? fr : en;
  const to = href(b);
  const [badImage, setBadImage] = useState<string | null>(null);
  const cover = b.imageUrl && badImage !== b.imageUrl ? catalogSource(b.imageUrl) : null;
  const title = lang !== 'ar' && b.titleEn ? b.titleEn : b.titleAr;
  const body = (
    <div className={'group relative isolate flex h-[156px] flex-col justify-center overflow-hidden rounded-xl p-3.5 shadow-card sm:h-[196px] sm:p-5 ' + (cover ? 'bg-ink-900 text-white' : TONE[b.tone] ?? TONE.teal)}>
      {cover ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- owner-supplied image */}
          <img src={imageSrc(cover)} onError={() => setBadImage(cover)} referrerPolicy="no-referrer" alt="" className="absolute inset-0 -z-10 h-full w-full object-cover" />
          <span aria-hidden className="absolute inset-0 -z-10 bg-black/50" />
        </>
      ) : (
        <div aria-hidden className="pointer-events-none absolute inset-y-0 end-0 -z-10 flex w-[42%] items-center justify-center overflow-hidden [perspective:700px]">
          <div className="absolute h-[85%] w-[90%] rounded-full bg-white/15 blur-3xl" />
          <div className="absolute h-[60%] w-[62%] rounded-2xl border border-white/25 bg-white/10 shadow-2xl [transform:rotateX(16deg)_rotateY(-24deg)_rotateZ(14deg)_translate(12px,8px)]" />
          <div className="relative h-[64%] w-[66%] max-w-[240px] overflow-hidden rounded-2xl border border-white/40 bg-gradient-to-br from-white/30 to-white/5 shadow-2xl [transform:rotateX(9deg)_rotateY(-16deg)_rotateZ(-9deg)] motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:[transform:rotateX(0deg)_rotateY(0deg)_rotateZ(-3deg)_scale(1.04)]">
            <CatalogArt title={title} src={b.artwork} fit="contain" />
            <span className="absolute inset-x-3 top-3 h-px bg-white/60" />
          </div>
        </div>
      )}
      <div className={'relative min-w-0 ' + (cover ? 'max-w-[85%]' : 'w-[61%]')}>
        {b.endsAt && <Countdown endsAt={b.endsAt} onEnd={ended} className="mb-2" />}
        {b.kind && <div className="mb-2 text-sm font-bold text-white/90">{b.kind === 'offer' ? localized('خصم', 'Remise', 'Discount') + ' ' + b.discount + '%' : localized('وصل حديثًا', 'Nouveauté', 'New arrival')}</div>}
        <div className="line-clamp-3 break-words text-lg font-extrabold leading-tight sm:text-2xl">{title}</div>
        {b.subtitleAr && <div className="mt-1.5 line-clamp-2 text-sm leading-snug text-white/90">{b.subtitleAr}</div>}
        {to && <span className="mt-2 inline-flex rounded-lg bg-white px-3 py-2 text-xs font-bold text-ink-950 sm:text-sm">{localized('تسوّق الآن', 'Découvrir', 'Shop now')}</span>}
      </div>
    </div>
  );
  if (!to) return body;
  if (/^https?:\/\//.test(to)) return <a href={to} target="_blank" rel="noopener noreferrer">{body}</a>;
  return <Link href={to}>{body}</Link>;
}

/** Owner campaigns first. When none are active, advertise factual catalogue offers/new arrivals. */
export default function Banners({ brands = [] }: { brands?: Brand[] }) {
  const t = useT();
  const lang = useLang();
  const [manual, setManual] = useState<Banner[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  const track = useRef<HTMLDivElement>(null);
  const touching = useRef(false);
  const automatic = useMemo(() => fallbackBanners(brands, Date.now()), [brands]);
  const list = manual.length ? manual : automatic;
  const drop = useCallback((id: string) => setManual((l) => l.filter((x) => x.id !== id)), []);

  useEffect(() => {
    let alive = true;
    catalog.banners().then((items) => {
      if (alive) setManual(items.filter((b: Banner) => !b.endsAt || Date.parse(b.endsAt) > Date.now()));
    }).catch(() => { if (alive) setManual([]); }).finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, []);

  const go = useCallback((i: number) => {
    const el = track.current;
    if (!el) return;
    const rtl = getComputedStyle(el).direction === 'rtl';
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ left: (rtl ? -1 : 1) * i * (el.clientWidth + 12), behavior: reduced ? 'auto' : 'smooth' });
    setAt(i);
  }, []);

  useEffect(() => {
    if (paused || !loaded || list.length < 2) return;
    const timer = setInterval(() => {
      const el = track.current;
      if (!el || touching.current || document.hidden || el.matches(':hover') || el.contains(document.activeElement) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const bounds = el.getBoundingClientRect();
      if (bounds.bottom < 0 || bounds.top > window.innerHeight) return;
      go((Math.min(at, list.length - 1) + 1) % list.length);
    }, 7000);
    return () => clearInterval(timer);
  }, [loaded, list.length, at, paused, go]);

  // يبقى الحجز حتى يُعرف ما سيُعرض (عروض المالك أو عروض الكتالوج بعد وصوله)، فلا تنزاح الصفحة مرتين
  if (!loaded || (!manual.length && !brands.length)) return <section className="mx-auto max-w-page px-3 pt-3" aria-hidden><div className="h-[156px] rounded-2xl bg-[rgb(var(--surface-2))] motion-safe:animate-pulse sm:h-[196px]" /><div className="h-10" /></section>;
  if (!list.length) return null;
  return (
    <section className="mx-auto max-w-page px-3 pt-3" aria-label={t('العروض')}>
      <div ref={track} onPointerDown={() => { touching.current = true; }} onPointerUp={() => { touching.current = false; }} onPointerCancel={() => { touching.current = false; }} onPointerLeave={() => { touching.current = false; }} onScroll={(e) => { const el = e.currentTarget; setAt(Math.min(list.length - 1, Math.round(Math.abs(el.scrollLeft) / (el.clientWidth + 12)))); }} className="flex snap-x snap-mandatory gap-3 overflow-x-auto rounded-2xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {list.map((b) => <div key={b.id} className="w-full flex-none snap-start"><Card b={b} onEnd={drop} /></div>)}
      </div>
      {/* صف النقاط يحجز مكانه حتى مع عرض واحد: ارتفاع ثابت للقسم */}
      {list.length <= 1 && <div aria-hidden className="h-10" />}
      {list.length > 1 && (
        <div className="flex min-h-10 flex-wrap items-center justify-center gap-1">
          {list.map((b, i) => <button key={b.id} type="button" onClick={() => go(i)} aria-label={(lang === 'ar' ? 'عرض ' : lang === 'fr' ? 'Diapositive ' : 'Slide ') + (i + 1)} aria-current={i === Math.min(at, list.length - 1) ? 'true' : undefined} className="grid h-10 min-w-10 place-items-center rounded-lg focus-visible:outline-teal"><span aria-hidden className={'h-1.5 rounded-full ' + (i === Math.min(at, list.length - 1) ? 'w-6 bg-teal' : 'w-2 bg-[rgb(var(--line))]')} /></button>)}
          <button type="button" onClick={() => setPaused((p) => !p)} aria-pressed={paused} className="min-h-10 rounded-lg px-3 text-xs font-bold text-muted focus-visible:outline-teal">{paused ? (lang === 'ar' ? 'تشغيل' : lang === 'fr' ? 'Reprendre' : 'Play') : (lang === 'ar' ? 'إيقاف' : lang === 'fr' ? 'Pause' : 'Pause')}</button>
        </div>
      )}
    </section>
  );
}
