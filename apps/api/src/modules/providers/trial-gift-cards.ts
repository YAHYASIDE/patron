/**
 * بطاقات Reloadly في وضع التجربة (طلب المالك، 18 ديسمبر 2026: «كل منتجات الموردين ظاهرة… بدون استثناء»).
 * لم تكن تُستورد أبدًا: محوّل Reloadly يشتري رصيد الهاتف فقط ولا يعرف شراء البطاقات. فتُضاف للعرض بتسليم
 * يدوي (المالك يشتريها بيده من Reloadly بعد الدفع)، مخفية بعلامة trialOnly لا يُظهرها إلا وضع التجربة،
 * فإطفاؤه يخفيها كلها. لا شراء آلي ولا مال يتحرك تلقائيًا. دالة صافية؛ القراءة والكتابة في TrialCatalogService.
 */
import { areaOf, brandOf, supplierNames } from '../../bootstrap/supplier-names';
import { floorPrice, maxCost } from '../../bootstrap/supplier-pack';
import { EXCLUDED } from './catalog-import';
import { cardBrand } from './intl-cards';
import { rangeLadder } from './intl-airtime';
import { fixedPairs, isPrepaidCard, unitCost, type RlGiftProduct } from './reloadly-census';

export const GIFT_SKU_PREFIX = 'RLG-';
/** أغلى بطاقة تُعرض (كما في بطاقات الدول الأخرى من GamesDrop). */
const MAX_CARD_USD = 1000;
const ADULT = /\b(hentai|nsfw|porn\S*|sex\S*|erotic\S*|xxx|dating|adult)\b/i;

/** أسباب عدم العرض، تُعدّ وتُذكر للمالك. */
export type GiftSkip = 'excluded' | 'currency' | 'no_amounts' | 'no_cost' | 'too_expensive' | 'taken' | 'bad_row';

export type GiftOffer = {
  sku: string;
  providerSku: string;
  nameAr: string;
  nameEn: string;
  description: string;
  cost: number;
  sell: number;
  maxCost: number;
  brandSlug: string | null;
  metadata: Record<string, unknown>;
};

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const faceText = (n: number) => String(Number(n.toFixed(2)));

/** رمز المنتج: RLG-<رقم المنتج عند Reloadly>-<القيمة> (النقطة العشرية شرطة سفلية). */
export const giftSku = (productId: number, face: number) => `${GIFT_SKU_PREFIX}${productId}-${faceText(face).replace('.', '_')}`;

/**
 * فئات بطاقة واحدة: الثابتة كما هي، وذات المدى بقيم مستديرة تعادل 1–50 دولارًا تقريبًا (كرصيد الدول).
 * sender = المبلغ بعملة حسابنا (الدولار) قبل الخصم والرسوم.
 */
export function giftAmounts(p: RlGiftProduct): Array<{ face: number; sender: number }> {
  const fixed = fixedPairs(p);
  if (fixed.length) return fixed;
  const fx = num(p.recipientCurrencyToSenderCurrencyExchangeRate);
  if (!fx || fx <= 0) return [];
  return rangeLadder(num(p.minRecipientDenomination), num(p.maxRecipientDenomination), 1 / fx)
    .map((face) => ({ face, sender: Math.round(face * fx * 10_000) / 10_000 }));
}

/**
 * من صفحة منتجات Reloadly: ما يُضاف (غير موجود من قبل، ولو حُذف) وما لا يُضاف مع سببه.
 * المستبعد هو نفسه المستبعد من GamesDrop: قسائم الدفع وتحويل المال والعملات الرقمية والبالغين،
 * وبطاقات Visa وMastercard المسبقة الدفع (أدوات دفع، لا منتجات).
 */
export function giftPlan(rows: RlGiftProduct[], taken: ReadonlySet<string>, at: string) {
  const offers: GiftOffer[] = [];
  const skipped: Record<GiftSkip, number> = { excluded: 0, currency: 0, no_amounts: 0, no_cost: 0, too_expensive: 0, taken: 0, bad_row: 0 };
  for (const p of rows) {
    const id = num(p.productId);
    const label = (p.brand?.brandName ?? p.productName ?? '').trim();
    if (!id || !label) {
      skipped.bad_row++;
      continue;
    }
    const text = `${label} ${p.productName ?? ''}`;
    if (isPrepaidCard(p) || EXCLUDED.test(text) || ADULT.test(text)) {
      skipped.excluded++;
      continue;
    }
    // تكلفتنا بعملة الحساب: لا مقارنة موثوقة إن لم تكن الدولار
    if ((p.senderCurrencyCode ?? '').toUpperCase() !== 'USD') {
      skipped.currency++;
      continue;
    }
    const amounts = giftAmounts(p);
    if (!amounts.length) {
      skipped.no_amounts++;
      continue;
    }
    const iso = (p.country?.isoName ?? '').trim().toUpperCase();
    const area = areaOf(p.global ? 'global' : iso);
    const brand = cardBrand({ productName: label, offerName: p.productName ?? label });
    const { brand: known } = brandOf(label);
    const currency = (p.recipientCurrencyCode ?? '').toUpperCase();
    for (const a of amounts) {
      const sku = giftSku(id, a.face);
      if (taken.has(sku)) {
        skipped.taken++;
        continue;
      }
      const cost = unitCost(a.sender, p);
      if (!(cost > 0)) {
        skipped.no_cost++;
        continue;
      }
      if (cost > MAX_CARD_USD) {
        skipped.too_expensive++;
        continue;
      }
      const sell = floorPrice(cost);
      const names = supplierNames(known, label, `${label} ${faceText(a.face)} ${currency}`.trim());
      const where = area.rank === 0 ? '' : ` (${area.ar})`;
      const whereEn = area.rank === 0 ? '' : ` (${area.en})`;
      offers.push({
        sku,
        providerSku: `gift:${id}:${faceText(a.face)}`,
        nameAr: `${names.nameAr}${where}`.slice(0, 200),
        nameEn: `${names.nameEn}${whereEn}`.slice(0, 200),
        description:
          (area.rank === 0 ? '' : `بطاقة من ${area.ar}: تعمل بحساب من هذه الدولة. `) +
          `يجهّزها فريقنا بعد تأكيد الدفع ويصلك الرمز في صفحة الطلب. الاسم عند المورّد: ${(p.productName ?? label).slice(0, 150)}`,
        cost,
        sell,
        maxCost: maxCost(cost, sell),
        brandSlug: known?.slug ?? null,
        metadata: {
          trialOnly: { at, source: 'reloadly-giftcards' },
          reloadlyGift: { productId: id, face: a.face, currency, country: iso || null },
          cardBrand: brand,
          area,
        },
      });
    }
  }
  return { offers, skipped };
}
