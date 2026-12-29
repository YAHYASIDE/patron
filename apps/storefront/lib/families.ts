import type { Brand } from './brands';

/**
 * نسخ اللعبة الواحدة (المنطقة أو الإصدار: «PUBG Mobile (Auto)»، «(Reserve)»، «(Indonesia)») عائلة واحدة:
 * تُعرض بطاقة واحدة، وتُختار النسخة بعد فتحها.
 */
export const VARIANT_SUFFIX = /\s*\((?:[A-Z]{2}|MY\/SG|TW\/HK\/MO|Americas|Asia|Auto|Brazil|CIS|China|Europe|Exclusive|Global|Indonesia|LATAM|Malaysia|MENA|NAEU|Philippines|Reserve|SEA|Singapore|Special|Thailand|Turkey|United States|international)\)\s*$/i;

export function familyName(value: string) {
  return value.trim().replace(VARIANT_SUFFIX, '').trim() || value;
}

export function familyId(b: Brand) {
  const name = b.products[0]?.game?.nameEn;
  return b.categorySlug === 'games' && name
    ? 'game:' + familyName(name).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')
    : 'brand:' + b.key;
}

export function families(list: Brand[]) {
  const map = new Map<string, Brand[]>();
  for (const b of list) {
    const id = familyId(b);
    const group = map.get(id);
    if (group) group.push(b);
    else map.set(id, [b]);
  }
  return map;
}

/**
 * بطاقة واحدة لكل عائلة في نتائج البحث: العلامة الأساسية (بلا لاحقة) كما هي، بسعرها ورابطها، فيطابق سعر
 * البطاقة صفحتها. النسخ الأخرى تظهر أول «منتجات مشابهة» في صفحتها.
 */
export function collapseFamilies(list: Brand[]): Brand[] {
  return [...families(list).values()].map(
    (group) => group.find((b) => !VARIANT_SUFFIX.test(b.products[0]?.game?.nameEn ?? b.title)) ?? group[0],
  );
}
