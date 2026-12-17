/* eslint-disable no-console */
/**
 * تعريب منتجات المورّد المضافة وإعطاؤها صورًا (طلب المالك، 17 ديسمبر 2026). مرة واحدة
 * (العلامة SUPPLIER_POLISH_KEY)، ولا يمس إلا ما أضافه الاستيراد (metadata.gamesdropImport):
 * - الاسم العربي والإنجليزي بنمط المتجر («رصيد ستيم بعملات دولية 100 درهم إماراتي»)؛
 * - كل علامة لعبة واحدة sup-<slug> بدل ألعاب متفرقة (ستيم بكل عملة، فيفا رايفلز بكل حزمة…)،
 *   والألعاب التي فرغت تُخفى (لا تُحذف)؛
 * - صورة العلامة (apps/storefront/public/art/sup-<slug>.svg) لما ليست له صورة؛
 * - بطاقات علامة نبيعها من قبل بلا لعبة (روبلوكس) تنضم إلى صفحتها: رمزها يصبح
 *   GC-ROBLOX-GD<رقم العرض> لأن المتجر يجمع هذه بالرمز.
 * لا يغيّر سعرًا ولا ظهورًا ولا ربطًا بالمورّد.
 */
import { Prisma, PrismaClient } from '@prisma/client';

import { artUrl } from './catalog-pack';
import { supplierBrand, supplierNames } from './supplier-names';

export const SUPPLIER_POLISH_KEY = 'supplier.catalog_import.polish.v1';

const imported = (m: Prisma.JsonValue) => !!m && typeof m === 'object' && !Array.isArray(m) && 'gamesdropImport' in m;

/** «…/art/gc-roblox-10.svg» ← «GC-ROBLOX». */
export function skuPrefixFromArt(imageUrl: string | null): string | null {
  const m = imageUrl ? /\/art\/([a-z0-9]+(?:-[a-z0-9]+)*)-[a-z0-9]+\.svg$/.exec(imageUrl) : null;
  return m && !m[1].startsWith('sup') ? m[1].toUpperCase() : null;
}

export async function polishSupplierProducts(client?: PrismaClient): Promise<Record<string, number> | null> {
  const root = client ?? new PrismaClient();
  try {
    if (await root.systemSetting.findUnique({ where: { key: SUPPLIER_POLISH_KEY } })) {
      console.log(`supplier polish: ${SUPPLIER_POLISH_KEY} already applied, skipping`);
      return null;
    }
    return await root.$transaction((tx) => polish(tx), { maxWait: 10_000, timeout: 180_000 });
  } finally {
    if (!client) await root.$disconnect();
  }
}

async function polish(prisma: Prisma.TransactionClient) {
  const rows = (await prisma.product.findMany({
    where: { sku: { startsWith: 'GD-' }, deletedAt: null },
    select: {
      id: true, sku: true, nameEn: true, imageUrl: true, metadata: true, gameId: true, categoryId: true,
      game: { select: { id: true, slug: true, nameEn: true, categoryId: true, inputSchema: true } },
    },
    orderBy: { sku: 'asc' },
  })).filter((p) => imported(p.metadata));
  const ids = new Set(rows.map((r) => r.id));
  const taken = new Set((await prisma.product.findMany({ where: { deletedAt: null }, select: { id: true, nameAr: true } }))
    .filter((p) => !ids.has(p.id)).map((p) => p.nameAr));

  const done = { renamed: 0, regrouped: 0, images: 0, skus: 0, gamesHidden: 0, unknownBrand: 0 };
  const supGames = new Map<string, string>();
  const oldGames = new Set<string>();

  for (const p of rows) {
    const parts = p.nameEn.split(' — ');
    const offer = parts[parts.length - 1];
    const label = p.game?.nameEn ?? parts[0];
    const brand = supplierBrand(label) ?? supplierBrand(parts[0]);
    if (!brand) done.unknownBrand++;
    const names = supplierNames(brand, label, offer);
    let nameAr = names.nameAr;
    let nameEn = names.nameEn;
    if (taken.has(nameAr)) {
      nameAr = `${nameAr} (بديل)`;
      nameEn = `${nameEn} (alt)`;
    }
    taken.add(nameAr);
    const data: Prisma.ProductUncheckedUpdateInput = { nameAr, nameEn };

    // علامة كانت لها لعبة gd-…: تنتقل إلى لعبة العلامة الواحدة sup-<slug>
    if (brand && p.game?.slug.startsWith('gd-')) {
      let gameId = supGames.get(brand.slug);
      if (!gameId) {
        const slug = `sup-${brand.slug}`;
        const game = await prisma.game.upsert({
          where: { slug },
          create: {
            slug, nameAr: brand.ar, nameEn: brand.en, categoryId: p.game.categoryId, isActive: true, sortOrder: 500,
            inputSchema: p.game.inputSchema ?? [],
          },
          update: { nameAr: brand.ar, nameEn: brand.en, isActive: true },
          select: { id: true },
        });
        gameId = game.id;
        supGames.set(brand.slug, gameId);
      }
      if (gameId !== p.gameId) {
        oldGames.add(p.game.id);
        data.gameId = gameId;
        done.regrouped++;
      }
      if (!p.imageUrl) {
        data.imageUrl = artUrl(`sup-${brand.slug}`);
        done.images++;
      }
    }

    // بلا لعبة: يأخذ رمز علامة المنتج الذي نُسخ منه (صورته) لينضم إلى صفحتها في المتجر
    if (!p.gameId) {
      const prefix = skuPrefixFromArt(p.imageUrl);
      if (prefix) {
        data.sku = `${prefix}-GD${p.sku.slice(3)}`;
        done.skus++;
      }
    }
    await prisma.product.update({ where: { id: p.id }, data });
    done.renamed++;
  }

  for (const id of oldGames) {
    if ([...supGames.values()].includes(id)) continue;
    const left = await prisma.product.count({ where: { gameId: id, deletedAt: null } });
    if (left === 0) {
      await prisma.game.update({ where: { id }, data: { isActive: false } });
      done.gamesHidden++;
    }
  }

  await prisma.systemSetting.create({
    data: { key: SUPPLIER_POLISH_KEY, group: 'catalog', value: { appliedAt: new Date().toISOString(), ...done } as Prisma.InputJsonValue },
  });
  console.log(`supplier polish: ${JSON.stringify(done)}`);
  return done;
}
