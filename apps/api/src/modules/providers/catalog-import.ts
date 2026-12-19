/**
 * «أضف كل ما يبيعه المورّد» (طلب المالك، 17 ديسمبر 2026): من كتالوج GamesDrop كاملًا، كل عرض
 * قابل للبيع عندنا وليس مربوطًا بعد يصبح منتجًا. العروض تتجمّع تحت «منتج» GamesDrop (لعبة أو
 * بطاقة)؛ إن كان عندنا منتج مربوط من المجموعة نفسها تأخذ الإضافات لعبته وتصنيفه وصورته (فتحمل
 * خانة «معرّف اللاعب» نفسها)، وإلا تُنشأ لها لعبة جديدة باسمها عند المورّد.
 * دالة صافية؛ القراءة والكتابة في CatalogImportService.
 */
import { floorPrice, maxCost } from '../../bootstrap/supplier-pack';
import { sellable, type CensusOffer } from './catalog-census';

export const IMPORT_KEY = 'supplier.catalog_import';
/** أقصى عروض تُضاف من «منتج» واحد للمورّد في دفعة، حتى تتوزع الدفعة على علامات كثيرة. */
export const PER_GROUP = 30;

/**
 * لا تُضاف (قرار 17 ديسمبر 2026 بعد إحصاء الكتالوج): بطاقات مواقع البالغين، وقسائم الدفع وتحويل
 * المال (أدوات دفع لا منتجات)، وقسائم العملات الرقمية (قسم «العملات الرقمية» مخفي حتى يقرّر المالك).
 * قسائم Rewarble لخدمة (Spotify، ChatGPT، Discord…) تُضاف؛ ما كان منها لتحويل المال يُستبعد باسمه.
 */
export const EXCLUDED = new RegExp(
  '\\b(' + [
    'onlyfans', 'fansly', 'chaturbate', 'stripchat', 'camsoda', 'myfreecams', 'nutaku', 'frekkem\\S*', 'dating', 'adult', 'xxx', 'porn\\S*', 'escort',
    'binance', 'crypto', 'bitcoin', 'btc', 'eth', 'usdt', 'sol', 'doge', 'coinbase', 'kraken', 'bybit', 'okx', 'kucoin',
    'paypal', 'skrill', 'neteller', 'payeer', 'advcash', 'perfect money', 'volet', 'payz', 'paysafe\\S*', 'fasapay', 'epay',
    'luxon', 'capitalist', 'bank transfer', 'sepa', 'wise', 'revolut', 'venmo', 'cash app', 'mastercard', 'visa', 'voltpay', 'paysera',
    'safetypay', 'papara', 'dana', 'gopay', 'linkaja', 'ovo', 'shopeepay', 'webmoney', 'western union', 'gift me crypto', 'digizani',
  ].join('|') + ')\\b',
  'i',
);

export type ImportOffer = {
  offerId: string;
  title: string;
  cost: number;
  sell: number;
  maxCost: number;
  region: string | null;
  platform: string | null;
};

export type ImportGroup = {
  key: string;
  productId: string | null;
  productName: string;
  category: string;
  needsPlayerId: boolean;
  /** منتج عندنا من المجموعة نفسها تُنسخ منه اللعبة والتصنيف والصورة، أو null لمجموعة جديدة. */
  modelProductId: string | null;
  offers: ImportOffer[];
};

export const groupKey = (o: Pick<CensusOffer, 'productId' | 'productName'>) =>
  o.productId ? `id:${o.productId}` : `name:${o.productName.normalize('NFKC').trim().toLowerCase()}`;

/** اسم «منتج» المورّد دون لاحقة المنطقة العامة («Steam Wallet GLB» ← «Steam Wallet»). */
export const cleanName = (name: string) => name.trim().replace(/\s+(GLB|ROW|Global)$/i, '').slice(0, 100);

/** المنطقة في الاسم، إلا «عالمي» فلا داعي لذكره. */
export function offerTitle(o: Pick<CensusOffer, 'offerName' | 'region'>) {
  const name = o.offerName.trim();
  const region = (o.region ?? '').trim();
  if (!region || /^(global|glb|worldwide|ww)$/i.test(region) || name.toLowerCase().includes(region.toLowerCase())) return name.slice(0, 120);
  return `${name} (${region})`.slice(0, 120);
}

/**
 * @param linked عروضنا المربوطة: رقم العرض → منتجنا الذي يبيعه.
 * @param taken عروض لا تُضاف مرة ثانية (مربوطة أو أُنشئت لها مسودة سابقًا، ولو حُذفت).
 * @param max أقصى عدد عروض تُضاف في دفعة؛ الباقي في الدفعة التالية.
 */
export function importPlan(rows: CensusOffer[], linked: ReadonlyMap<string, string>, taken: ReadonlySet<string>, max: number) {
  // المجموعات التي عندنا منها منتج: تُنسخ منه الإعدادات، بشرط أن تطلب خانة اللاعب نفسها
  const models = new Map<string, { productId: string; needsPlayerId: boolean }>();
  for (const r of rows) {
    const mine = linked.get(r.sku);
    if (mine && !models.has(groupKey(r))) models.set(groupKey(r), { productId: mine, needsPlayerId: r.needsPlayerId });
  }
  const groups = new Map<string, ImportGroup>();
  const seen = new Set<string>();
  let skipped = 0;
  let excluded = 0;
  let total = 0;
  for (const r of rows) {
    if (seen.has(r.sku) || linked.has(r.sku) || taken.has(r.sku)) continue;
    seen.add(r.sku);
    if (!sellable(r)) continue;
    if (EXCLUDED.test(`${r.productName} ${r.offerName}`)) {
      excluded++;
      continue;
    }
    const key = groupKey(r);
    const model = models.get(key);
    if (model && model.needsPlayerId !== r.needsPlayerId) {
      skipped++;
      continue;
    }
    const g = groups.get(key) ?? {
      key,
      productId: r.productId ?? null,
      productName: cleanName(r.productName) || r.offerName.trim().slice(0, 100),
      category: r.category,
      needsPlayerId: r.needsPlayerId,
      modelProductId: model?.productId ?? null,
      offers: [],
    };
    // مجموعة جديدة تحتاج خانة لاعب واحدة لكل عروضها
    if (!model && g.offers.length && g.needsPlayerId !== r.needsPlayerId) {
      skipped++;
      continue;
    }
    const sell = floorPrice(r.price);
    g.offers.push({
      offerId: r.sku, title: offerTitle(r), cost: r.price, sell, maxCost: maxCost(r.price, sell),
      region: r.region ?? null, platform: r.platform ?? null,
    });
    groups.set(key, g);
    total++;
  }
  // المجموعات التي عندنا أولًا، ثم الأكبر؛ وداخل كل مجموعة من الأرخص
  const ordered = [...groups.values()].sort((a, b) =>
    Number(!!b.modelProductId) - Number(!!a.modelProductId) || b.offers.length - a.offers.length || a.productName.localeCompare(b.productName));
  const picked: ImportGroup[] = [];
  let count = 0;
  for (const g of ordered) {
    if (count >= max) break;
    g.offers.sort((a, b) => a.cost - b.cost);
    const offers = g.offers.slice(0, Math.min(PER_GROUP, max - count));
    picked.push({ ...g, offers });
    count += offers.length;
  }
  return { groups: picked, count, total, remaining: total - count, skipped, excluded };
}
