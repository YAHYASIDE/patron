import type { Brand } from './brands';
import type { Banner as BaseBanner, Product } from './types';

export type Banner = BaseBanner & { endsAt?: string | null; artwork?: string | null; kind?: 'offer' | 'new'; discount?: number };

// Use only public catalogue facts. One card per brand; no invented markdown prices or urgency.
export function fallbackBanners(brands: Brand[], now: number): Banner[] {
  const candidates = brands.map((brand) => {
    const products = brand.products.filter((p) => p.inStock === true && p.isActive !== false);
    const discount = (p: Product) => {
      const before = Number(p.listPrice);
      const after = Number(p.sellPrice);
      return before > after && after > 0
        ? Math.max(0, Math.floor(Math.min(p.discountPercent ?? 0, 100 * (before - after) / before) + 0.000001))
        : 0;
    };
    const added = (p: Product) => Date.parse((p as Product & { createdAt?: string }).createdAt ?? '') || 0;
    const offer = products.reduce<Product | null>((best, p) => discount(p) > (best ? discount(best) : 0) ? p : best, null);
    const fresh = products.reduce<Product | null>((best, p) => {
      const time = added(p);
      return time > 0 && time <= now && now - time < 14 * 86400000 && (!best || time > added(best)) ? p : best;
    }, null);
    const card = (p: Product, kind: 'offer' | 'new'): Banner => ({
      id: 'automatic-' + kind + '-' + brand.key,
      titleAr: p.nameAr || brand.title,
      titleEn: p.nameEn || brand.title,
      subtitleAr: null,
      imageUrl: null,
      artwork: p.imageUrl || brand.image,
      tone: kind === 'offer' ? 'rose' : 'teal',
      linkType: 'product',
      linkValue: p.sku,
      kind,
      discount: kind === 'offer' ? discount(p) : undefined,
    });
    return { brand: brand.key, offer: offer ? card(offer, 'offer') : null, fresh: fresh ? card(fresh, 'new') : null, date: fresh ? added(fresh) : 0 };
  });
  const offers = candidates.filter((c) => c.offer).sort((a, b) => (b.offer?.discount ?? 0) - (a.offer?.discount ?? 0)).slice(0, 2);
  const used = new Set(offers.map((c) => c.brand));
  const fresh = candidates.filter((c) => c.fresh && !used.has(c.brand)).sort((a, b) => b.date - a.date).slice(0, 4 - offers.length);
  return [...offers.map((c) => c.offer!), ...fresh.map((c) => c.fresh!)];
}

