'use client';

import { useState } from 'react';
import { BASE } from '@/lib/api';
import { cardArtwork, gameArtwork } from '@/lib/brand-artwork';
import { catalogSource, coverFor, localArtwork, type ArtItem } from '@/lib/catalog-art';

type Props = ArtItem & {
  src?: string | null;
  className?: string;
  fit?: 'cover' | 'contain';
  alt?: string;
};

const hues = ['#244277', '#145a64', '#64488a', '#91493d', '#255879', '#264830', '#973e70', '#4e497e'];

/** يظهر الغلاف المحلي أيضًا عند فشل التحميل، ولا تتكرر طلبات الصور التالفة. */
export default function CatalogArt({ title, subtitle, kind, brandKey, src, className = '', fit = 'cover', alt = '' }: Props) {
  const { art, logo } = coverFor({ title, subtitle, kind, brandKey });
  const [failed, setFailed] = useState<string[]>([]);
  const primary = catalogSource(src);
  const { image, badge } = localArtwork({ title, subtitle, kind, brandKey });
  const sources = [primary, logo, image, cardArtwork(brandKey ?? ''), gameArtwork(subtitle || title)];
  const source = sources.find((url): url is string => !!url && !failed.includes(url));
  const operator = art === 1 && source === logo;
  const localBrand = source?.startsWith('/art/brand/');
  const contain = operator || source?.includes('steamstatic.com/steam/apps/') || (fit === 'contain' && !localBrand);
  const color = hues[Array.from(brandKey || title).reduce((n, c) => (n * 31 + c.charCodeAt(0)) & 255, 0) % hues.length];
  return (
    <span
      className={`patron-art relative block h-full w-full overflow-hidden ${className}`}
      aria-hidden={alt ? undefined : true}
      role={alt ? 'img' : undefined}
      aria-label={alt || undefined}
      style={{ containerType: 'inline-size', backgroundColor: operator ? '#fff' : source ? 'rgb(var(--surface-2))' : color }}
    >
      {source ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={source}
          src={source.startsWith('/uploads/') ? BASE + source : source}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed((previous) => previous.includes(source) ? previous : [...previous.slice(-4), source])}
          className={`h-full w-full ${contain ? 'object-contain' : 'object-cover'}`}
          style={{ padding: contain ? '5%' : 0 }}
        />
      ) : badge ? (
        <span
          className="absolute inset-0 flex items-center justify-center overflow-hidden"
          style={{ backgroundColor: badge.tint, backgroundImage: 'linear-gradient(155deg, #ffffff20, transparent 42%, #0000001f)' }}
        >
          <span
            className="aspect-square h-full shrink-0"
            style={{
              backgroundImage: 'url("/images/patron-logos.webp")',
              backgroundSize: '1200% 1200%',
              backgroundPosition: `${(badge.index % 12) * 100 / 11}% ${Math.floor(badge.index / 12) * 100 / 11}%`,
              backgroundRepeat: 'no-repeat',
            }}
          />
        </span>
      ) : (
        <>
          <span
            className="absolute inset-0 scale-[1.035]"
            style={{
              backgroundImage: 'url("/images/patron-covers.webp")',
              backgroundSize: '400% 200%',
              backgroundPosition: `${(art % 4) * 100 / 3}% ${art >= 4 ? 100 : 0}%`,
              backgroundRepeat: 'no-repeat',
            }}
          />
          <span className="absolute inset-0" style={{ background: `linear-gradient(160deg, ${color}55, transparent 45%, #04081928 58%, #040819d9)` }} />
          <bdi
            className="absolute inset-x-[5%] bottom-[7%] block truncate text-center font-extrabold leading-tight text-white"
            style={{ fontSize: 'clamp(0px, 8cqw, 20px)', textShadow: '0 1px 4px rgba(0,0,0,0.55)' }}
          >{title}</bdi>
        </>
      )}
    </span>
  );
}
