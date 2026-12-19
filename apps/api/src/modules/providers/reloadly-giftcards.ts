/**
 * ربط Reloadly كمورّد ثانٍ لبطاقات الهدايا (طلب المالك، 18 ديسمبر 2026: «عند كل طلب يُشترى من الأرخص»).
 * دوال صافية بلا قاعدة بيانات ولا شبكة: فهرس منتجات المتجر المربوطة بـ GamesDrop، ومطابقة عروض Reloadly
 * عليها بالدولة نفسها تمامًا، واختيار أرخص عرض لكل منتج. القراءة والكتابة في ReloadlyGiftcardsService.
 */
import { maxCost } from '../../bootstrap/supplier-pack';
import { brandKey, fixedPairs, giftCostFor, shopRow, type RlGiftProduct, type ShopProductInput } from './reloadly-census';
import { giftSku } from './adapters/reloadly.adapter';

/** ملخص آخر ربط في system_settings. */
export const RELOADLY_GIFTCARDS_KEY = 'supplier.reloadly_giftcards.v1';
/** منتجات فكّ المالك ربطها بـ Reloadly: لا تُربط ثانية أبدًا. */
export const RELOADLY_UNLINKED_KEY = 'supplier.reloadly_giftcards.unlinked';

/** منتج من المتجر يصلح للربط: مربوط بـ GamesDrop ومفعّل التسليم الآلي، بالدولار، ودولته معروفة. */
export interface LinkTarget {
  productId: string;
  sku: string;
  brand: string;
  face: number;
  currency: string;
  country: string;
  /** أولوية ربط GamesDrop: ربط Reloadly يأخذها نفسها فيحسم السعر الحي. */
  priority: number;
  /** أقل سعر بيع بالدولار بعد الخصم (حدّ أعلى لتكلفة الشراء). */
  sellUsd: number;
}

export interface TargetInput extends ShopProductInput {
  id: string;
  sellPrice: unknown;
  discountPercent: number | null;
  gdPriority: number;
}

const faceKey = (n: number) => n.toFixed(2);
const keyOf = (brand: string, currency: string, face: number, country: string) => `${brand}|${currency}|${faceKey(face)}|${country}`;

/** صف المتجر للربط، أو null إن لم تُعرف علامته أو قيمته أو دولته (منطقة واسعة لا تُطابق هنا). */
export function linkTarget(p: TargetInput): LinkTarget | null {
  const row = shopRow(p);
  if (!row || !row.area || !/^[A-Z]{2}$/.test(row.area)) return null;
  const sell = Number(p.sellPrice);
  const d = p.discountPercent && p.discountPercent > 0 ? p.discountPercent : 0;
  const sellUsd = Math.round(sell * (1 - d / 100) * 100) / 100;
  if (!(sellUsd > 0)) return null;
  return {
    productId: p.id, sku: p.sku, brand: row.brand, face: row.face, currency: row.currency, country: row.area,
    priority: p.gdPriority, sellUsd,
  };
}

/** أفضل عرض Reloadly لمنتج: أرخصه الآن. */
export interface BestOffer {
  target: LinkTarget;
  rlProductId: number;
  face: number;
  cost: number;
}

/**
 * يجمع عروض Reloadly واحدًا واحدًا على فهرس منتجات المتجر: المطابقة بالعلامة والعملة والقيمة والدولة
 * نفسها تمامًا (بطاقة أمريكية لا تُربط ببطاقة تركية، ولا منطقة واسعة). حساب Reloadly بغير الدولار لا يُطابق
 * (أسعارنا وتكاليفنا بالدولار). يحفظ أرخص عرض لكل منتج، وتكلفة الآن لكل رمز `gc:` مربوط من قبل.
 */
export class GiftLinker {
  private readonly targets = new Map<string, LinkTarget[]>();
  private readonly faces = new Map<string, Set<number>>();
  readonly best = new Map<string, BestOffer>();
  /** تكلفة الآن لكل «productId:قيمة» عند Reloadly، للروابط الموجودة فقط. */
  readonly linkedCosts = new Map<string, number>();
  offers = 0;
  nonUsd = 0;

  constructor(private readonly linked: ReadonlySet<string> = new Set()) {}

  addTarget(t: LinkTarget) {
    const k = keyOf(t.brand, t.currency, t.face, t.country);
    const list = this.targets.get(k) ?? [];
    list.push(t);
    this.targets.set(k, list);
    const fk = `${t.brand}|${t.currency}`;
    const set = this.faces.get(fk) ?? new Set<number>();
    set.add(t.face);
    this.faces.set(fk, set);
  }

  get size() {
    let n = 0;
    for (const l of this.targets.values()) n += l.length;
    return n;
  }

  add(p: RlGiftProduct) {
    this.offers++;
    const id = typeof p?.productId === 'number' ? p.productId : null;
    if (!id) return;
    if ((p.senderCurrencyCode ?? 'USD').toUpperCase() !== 'USD') {
      this.nonUsd++;
      return;
    }
    if (p.status && p.status.toUpperCase() !== 'ACTIVE') return;
    const faces = this.facesOf(p);
    // تكلفة الروابط الموجودة (ولو لم يعد العرض يطابق منتجًا جديدًا)
    for (const face of faces) {
      const tag = `${id}:${faceKey(face)}`;
      if (this.linked.has(tag)) {
        const c = giftCostFor(p, face);
        if (c !== null) this.linkedCosts.set(tag, c);
      }
    }
    const country = p.country?.isoName && /^[A-Z]{2}$/i.test(p.country.isoName) ? p.country.isoName.toUpperCase() : null;
    const cur = (p.recipientCurrencyCode ?? '').toUpperCase();
    const brand = brandKey(p.brand?.brandName ?? p.productName) ?? brandKey(p.productName);
    if (!country || !cur || !brand) return;
    for (const face of faces) {
      const list = this.targets.get(keyOf(brand, cur, face, country));
      if (!list) continue;
      const cost = giftCostFor(p, face);
      if (cost === null || !(cost > 0)) continue;
      for (const t of list) {
        const prev = this.best.get(t.productId);
        if (!prev || cost < prev.cost - 1e-9 || (Math.abs(cost - prev.cost) <= 1e-9 && id < prev.rlProductId)) {
          this.best.set(t.productId, { target: t, rlProductId: id, face, cost });
        }
      }
    }
  }

  /** القيم التي يعرضها المنتج: الثابتة، أو قيم منتجاتنا داخل المدى الحر. */
  private facesOf(p: RlGiftProduct): number[] {
    const pairs = fixedPairs(p);
    if (pairs.length) return pairs.map((x) => x.face);
    const cur = (p.recipientCurrencyCode ?? '').toUpperCase();
    const brand = brandKey(p.brand?.brandName ?? p.productName) ?? brandKey(p.productName);
    const out = new Set<number>(brand ? (this.faces.get(`${brand}|${cur}`) ?? []) : []);
    // قيم الروابط الموجودة لهذا المنتج (قد لا تكون في الفهرس إن تغيّر المنتج عندنا)
    for (const tag of this.linked) {
      const [pid, face] = tag.split(':');
      if (Number(pid) === p.productId) out.add(Number(face));
    }
    return [...out].filter((f) => giftCostFor(p, f) !== null);
  }
}

/** الربط الجديد لمنتج: الرمز (بوسم حين يكون الرمز نفسه مأخوذًا لمنتج آخر) والحد الأعلى للشراء. */
export interface NewLink {
  productId: string;
  providerSku: string;
  providerCost: number;
  priority: number;
  cost: number;
}

/**
 * يحوّل أفضل العروض إلى روابط جديدة: لا ربح (التكلفة ≥ سعر البيع) لا ربط؛ الحد الأعلى = maxCost (تكلفة +3%،
 * وأقل من سعر البيع بسنت). رمز العرض فريد لكل مورّد، فمنتجان مكرران لعرض واحد يأخذ ثانيهما وسمًا من معرّفه.
 */
export function planNewLinks(best: Iterable<BestOffer>, takenSkus: Set<string>): { links: NewLink[]; noMargin: number } {
  const links: NewLink[] = [];
  let noMargin = 0;
  const sorted = [...best].sort((a, b) => a.target.sku.localeCompare(b.target.sku));
  for (const b of sorted) {
    if (b.cost >= b.target.sellUsd) {
      noMargin++;
      continue;
    }
    const limit = maxCost(b.cost, b.target.sellUsd);
    if (!(limit > 0)) {
      noMargin++;
      continue;
    }
    let sku = giftSku(b.rlProductId, b.face);
    if (takenSkus.has(sku)) sku = giftSku(b.rlProductId, b.face, b.target.productId.replace(/-/g, '').slice(0, 12));
    if (takenSkus.has(sku)) continue;
    takenSkus.add(sku);
    links.push({ productId: b.target.productId, providerSku: sku, providerCost: limit, priority: b.target.priority, cost: b.cost });
  }
  return { links, noMargin };
}

/** مفتاح «productId:قيمة» لرمز `gc:` (بلا الوسم)، أو null. */
export function linkedTag(providerSku: string): string | null {
  const m = /^gc:(\d+):(\d+(?:\.\d+)?)(?:~[A-Za-z0-9-]{1,40})?$/.exec(providerSku.trim());
  return m ? `${Number(m[1])}:${faceKey(Number(m[2]))}` : null;
}
