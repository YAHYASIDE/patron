import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * دليل صور حقيقية فقط: صور الكتالوج العام للمورّد ثم أغلفة Steam من اسم/معرّف
 * متطابقين. البحث محلي، بلا نداء خارجي عند فتح المتجر وبلا أثر على قاعدة البيانات.
 * الدليل الثنائي مرتب حسب أول 12 بايت من SHA-256 للاسم المطبّع، ثم معرّف Steam.
 * الأسماء الملتبسة ذات أكثر من معرّف مستبعدة عند إعداد الدليل.
 */
const DIR = join(__dirname, 'art-data');
let steam: Buffer | undefined;
let supplier: Record<string, string> | undefined;
const normalize = (s: string) => s.replace(/[™®©]/g, '').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const RECORD_SIZE = 16;

export function steamAppId(title: string): number | null {
  const name = normalize(title);
  if (!name) return null;
  if (!steam) {
    try {
      const data = readFileSync(join(DIR, 'steam-index.bin'));
      steam = data.length % RECORD_SIZE === 0 ? data : Buffer.alloc(0);
    } catch {
      steam = Buffer.alloc(0);
    }
  }
  const hash = createHash('sha256').update(name).digest().subarray(0, 12);
  let lo = 0;
  let hi = steam.length / RECORD_SIZE - 1;
  while (lo <= hi) {
    const middle = Math.floor((lo + hi) / 2);
    const start = middle * RECORD_SIZE;
    const cmp = Buffer.compare(hash, steam.subarray(start, start + 12));
    if (cmp === 0) return steam.readUInt32BE(start + 12);
    if (cmp < 0) hi = middle - 1;
    else lo = middle + 1;
  }
  return null;
}

const objectOf = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {};
const stringOf = (v: unknown): string => typeof v === 'string' ? v.trim() : '';

/** لا تستبدل صورة أصلية أو ملف رفعه المالك. المسارات /art/ هي رسوم PATRON المحلية. */
export function isGeneratedArt(url: string | null | undefined): boolean {
  if (!url) return true;
  return /^(?:https:\/\/[^/]+)?\/art\/(?:brand\/)?[a-z0-9-]+\.svg(?:[?#].*)?$/i.test(url);
}

type ArtProduct = {
  imageUrl?: string | null;
  nameEn?: string | null;
  sku?: string;
  category?: { slug?: string | null } | null;
  game?: { nameEn?: string | null } | null;
  metadata?: unknown;
};

/** إزالة وصف المفتاح الذي يضيفه PATRON نفسه، لا حذف كلمات الإصدارات أو DLC. */
const gameTitle = (name: string) => name.replace(/\s+—\s+(?:Steam|Xbox|EA app|Ubisoft Connect) key$/i, '').trim();

/** لا تستخدم مطابقة جزئية أو عناوين بحث مبنية على بيانات الزائر. */
export function resolveCatalogArt(product: ArtProduct, category = product.category?.slug ?? ''): string | null {
  const current = product.imageUrl ?? null;
  if (!isGeneratedArt(current)) return current;
  const brand = objectOf(objectOf(product.metadata).cardBrand);
  const names = [...new Set([stringOf(brand.en), stringOf(product.game?.nameEn), stringOf(product.nameEn)].filter(Boolean))];
  if (!names.length) return current;
  const isKey = category === 'pc-keys' || /^KEY-(?:STEAM|XBOX|EA|UBI)-/.test(product.sku ?? '');
  const kind = isKey ? 'game' : /^(?:games|mobile-topup|intl-airtime|game-topup|social)$/.test(category) ? 'topup' : 'card';
  if (!supplier) {
    try {
      supplier = JSON.parse(readFileSync(join(DIR, 'supplier-index.json'), 'utf8')) as Record<string, string>;
    } catch {
      supplier = {};
    }
  }
  for (const name of names) {
    const key = kind + '|' + normalize(isKey ? gameTitle(name) : name);
    if (Object.prototype.hasOwnProperty.call(supplier, key)) return supplier[key];
  }
  if (isKey) {
    for (const name of names) {
      const id = steamAppId(gameTitle(name));
      if (id !== null) return 'https://cdn.akamai.steamstatic.com/steam/apps/' + id + '/header.jpg';
    }
  }
  return current;
}
