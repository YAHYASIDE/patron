import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../common/prisma/prisma.service';

/** صور موثّقة في logoUrls من Reloadly. لا طلب شبكة إضافي ولا بروتوكول/مضيف يختاره الزائر. */
export function reloadlyLogo(logos: unknown, kind: 'gift' | 'airtime'): string | null {
  if (!Array.isArray(logos)) return null;
  const valid = logos.filter((logo): logo is string => {
    if (typeof logo !== 'string' || logo.length > 500) return false;
    return kind === 'gift'
      ? /^https:\/\/cdn\.reloadly\.com\/giftcards\/[a-z0-9._-]+\.(?:png|jpe?g|webp)$/i.test(logo)
      : /^https:\/\/(?:s3\.amazonaws\.com\/rld-operator|rld-operator\.s3\.amazonaws\.com)\/[a-z0-9._-]+\.(?:png|jpe?g|webp)$/i.test(logo);
  });
  return valid.find((logo) => /-size-3\./i.test(logo)) ?? valid[0] ?? null;
}

/**
 * الصورة تربط بمعرّف المورد الحقيقي لا باسم متشابه. يحدّث عمود الصورة فقط ويترك
 * صور المالك/الصور الأصلية والأسعار والرصيد والأعلام والروابط دون أي تغيير.
 */
export async function applyReloadlyArt(prisma: PrismaService, providerId: string, entries: ReadonlyMap<number, string>, kind: 'gift' | 'airtime') {
  const safe = [...entries].filter(([id, url]) => Number.isSafeInteger(id) && id > 0 && reloadlyLogo([url], kind) === url);
  let changed = 0;
  for (let i = 0; i < safe.length; i += 200) {
    const values = Prisma.join(safe.slice(i, i + 200).map(([id, url]) => Prisma.sql`(${String(id)}::text, ${url}::text)`));
    const sku = kind === 'gift'
      ? Prisma.sql`pp."providerSku" LIKE 'gc:%' AND split_part(pp."providerSku", ':', 2) = art.id`
      : Prisma.sql`pp."providerSku" NOT LIKE 'gc:%' AND split_part(pp."providerSku", ':', 1) = art.id AND p.sku LIKE 'AIR-%'`;
    // تستند الكتابة إلى الربط المفعّل وقت التحديث، لا إلى لقطة سابقة أو مطابقة علامة عامة.
    changed += await prisma.$executeRaw`
      UPDATE products p SET "imageUrl" = art.url
      FROM product_providers pp, (VALUES ${values}) AS art(id, url)
      WHERE p.id = pp."productId" AND pp."providerId" = ${providerId}::uuid
        AND pp."isActive" = true AND p."deletedAt" IS NULL AND ${sku}
        AND (p."imageUrl" IS NULL OR p."imageUrl" = '' OR p."imageUrl" ~* '^(https://[^/]+)?/art/(brand/)?[a-z0-9-]+[.]svg$')`;
  }
  return changed;
}
