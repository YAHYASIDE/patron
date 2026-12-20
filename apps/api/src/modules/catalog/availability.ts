import { DeliveryMode } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { isVoucherSku } from '../providers/prepaid-voucher-policy';
import { purchaseFunded, type BalanceSnapshot } from '../providers/supplier-balance';
import { deferredGate } from './deferred';

/**
 * Whether a customer can order a product — the one rule the catalogue (list
 * and detail), the "back in stock" alerts, the admin list and checkout share,
 * so the store never shows as orderable what checkout refuses.
 *
 * - CODE_POOL: an unused code exists.
 * - AUTO_PROVIDER: an active route to an active, healthy provider exists, at a supplier whose known balance
 *   covers that route's cost (owner's rule, 19 Dec 2026: providers/supplier-balance.ts; read from the balance
 *   snapshot the health check writes, never a live call per page view).
 *   التسليم المؤجَّل (قرار المالك، 19 ديسمبر 2026، catalog/deferred.ts): رابط مفعّل بلا مورّد مموّل يبقى قابلًا
 *   للطلب «يُسلَّم خلال ساعة» ما دامت بوابة التأجيل العامة مفتوحة (الإعداد مفعّل والحدود لم تُبلغ)؛ وحده سبب الرصيد
 *   يتحوّل إلى تأجيل، وكل سبب آخر (لا رابط، مورّد موقوف أو متعثّر، منتج مخفي) يبقى «غير متوفر».
 * - MANUAL (owner's decision, 15 Nov 2026): the owner can actually deliver it —
 *   live code stock (what deliverFromStock hands out), or a link to an active
 *   supplier (even with automatic delivery off: the owner buys there by hand),
 *   or «أسلّمه بنفسي» (`selfDelivery`) — and `stockQty` is null or above 0.
 *
 * Anything else stays visible in the store, greyed out, and cannot be ordered.
 */
export interface AvailabilityProduct {
  id: string;
  delivery: DeliveryMode;
  stockQty: number | null;
  selfDelivery?: boolean;
  isActive?: boolean;
  deletedAt?: Date | null;
}

/** Where a product's delivery can come from, as counts. */
export interface DeliverySources {
  /** unused codes (CODE_POOL), or unused and unexpired codes (MANUAL code stock) */
  codes: number;
  /** active links to an active, healthy provider whose balance covers the link's cost: automatic delivery */
  routes: number;
  /** active links to an active, healthy provider whatever its balance (التسليم المؤجَّل); 0 when not loaded */
  linkedRoutes?: number;
  /** links of any state to an active supplier */
  suppliers: number;
}

export const NO_SOURCES: DeliverySources = { codes: 0, routes: 0, linkedRoutes: 0, suppliers: 0 };

/** طريقة التسليم كما يراها الزبون: فوري، أو مؤجَّل (لا مورّد رصيده يكفي الآن)، أو غير متوفر. */
export type Availability = { available: boolean; deferred: boolean; deferredMinutes?: number };

/** The delivery half of the rule, without the `stockQty` cap. */
export function hasDeliverySource(product: AvailabilityProduct, sources: DeliverySources): boolean {
  if (product.delivery === DeliveryMode.CODE_POOL) return sources.codes > 0;
  if (product.delivery === DeliveryMode.AUTO_PROVIDER) return sources.routes > 0;
  return !!product.selfDelivery || sources.codes > 0 || sources.suppliers > 0;
}

/** The whole rule for one product, given its sources. */
export function isAvailable(product: AvailabilityProduct, sources: DeliverySources): boolean {
  if (product.isActive === false || product.deletedAt) return false;
  if (!hasDeliverySource(product, sources)) return false;
  // CODE_POOL and AUTO_PROVIDER count their own stock; stockQty caps MANUAL only
  if (product.delivery !== DeliveryMode.MANUAL) return true;
  return product.stockQty === null || product.stockQty > 0;
}

/**
 * القاعدة كاملة مع التسليم المؤجَّل: منتج آلي ليس له طريق مموّل، لكن له رابط مفعّل عند مورّد نشط سليم، يُطلب
 * مؤجَّلًا إن كانت البوابة العامة مفتوحة. كل ما عداه كما في isAvailable.
 */
export function availabilityOf(product: AvailabilityProduct, sources: DeliverySources, deferredOpen: boolean): Availability {
  if (isAvailable(product, sources)) return { available: true, deferred: false };
  const deferrable = product.delivery === DeliveryMode.AUTO_PROVIDER && product.isActive !== false && !product.deletedAt
    && sources.routes === 0 && (sources.linkedRoutes ?? 0) > 0;
  return deferrable && deferredOpen ? { available: true, deferred: true } : { available: false, deferred: false };
}

const byProduct = (rows: Array<{ productId: string; _count: { _all: number } }>) =>
  new Map(rows.map((r) => [r.productId, r._count._all]));

/** عدد الروابط الممولة لكل منتج، وعدد الروابط كلها (للتسليم المؤجَّل)، بصيغة groupBy نفسها. */
function routeCounts(links: Array<{ productId: string; providerSku?: string; providerCost: unknown; provider: BalanceSnapshot }>, half = false) {
  const fundedN = new Map<string, number>();
  const linked = new Map<string, number>();
  const now = Date.now();
  for (const l of links) {
    const strict = isVoucherSku(l.providerSku);
    if (!strict) linked.set(l.productId, (linked.get(l.productId) ?? 0) + 1);
    if (purchaseFunded(l.provider, Number(l.providerCost), now, half, strict)) fundedN.set(l.productId, (fundedN.get(l.productId) ?? 0) + 1);
  }
  return { funded: fundedN, linked };
}

/**
 * Sources for any number of products in at most four aggregate queries
 * (never one per product). A self-delivered MANUAL product needs none.
 */
export async function loadDeliverySources(prisma: PrismaService, products: AvailabilityProduct[], half = false) {
  const codePool = products.filter((p) => p.delivery === DeliveryMode.CODE_POOL).map((p) => p.id);
  const auto = products.filter((p) => p.delivery === DeliveryMode.AUTO_PROVIDER).map((p) => p.id);
  const manual = products.filter((p) => p.delivery === DeliveryMode.MANUAL && !p.selfDelivery).map((p) => p.id);
  const now = new Date();

  const [poolCodes, manualCodes, routes, suppliers] = await Promise.all([
    codePool.length
      ? prisma.productCode.groupBy({
          by: ['productId'],
          where: { productId: { in: codePool }, isUsed: false },
          _count: { _all: true },
        })
      : [],
    manual.length
      ? prisma.productCode.groupBy({
          by: ['productId'],
          where: { productId: { in: manual }, isUsed: false, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
          _count: { _all: true },
        })
      : [],
    auto.length
      ? prisma.productProvider
          .findMany({
            where: { productId: { in: auto }, isActive: true, provider: { isActive: true, isHealthy: true } },
            select: {
              productId: true, providerSku: true, providerCost: true,
              provider: { select: { code: true, balance: true, balanceCurrency: true, balanceAt: true } },
            },
          })
          // رابط عند مورّد لا يكفي رصيده لا يُعدّ طريق تسليم فوري (قطعة واحدة؛ الكمية يفحصها عرض السعر)، ويُعدّ
          // في linkedRoutes للتسليم المؤجَّل
          .then((links) => routeCounts(links, half))
      : { funded: new Map<string, number>(), linked: new Map<string, number>() },
    manual.length
      ? prisma.productProvider.groupBy({
          by: ['productId'],
          where: { productId: { in: manual }, provider: { isActive: true } },
          _count: { _all: true },
        })
      : [],
  ]);

  const codes = new Map([...byProduct(poolCodes), ...byProduct(manualCodes)]);
  const supplierCounts = byProduct(suppliers);
  return new Map<string, DeliverySources>(
    products.map((p) => [
      p.id,
      {
        codes: codes.get(p.id) ?? 0,
        routes: routes.funded.get(p.id) ?? 0,
        linkedRoutes: routes.linked.get(p.id) ?? 0,
        suppliers: supplierCounts.get(p.id) ?? 0,
      },
    ]),
  );
}

/**
 * product id → فوري/مؤجَّل/غير متوفر، لصفحة منتجات. البوابة العامة للتأجيل تُقرأ (من الذاكرة غالبًا) فقط إن وُجد
 * منتج آلي بلا مورّد مموّل وله رابط.
 */
export async function availabilityDetails(prisma: PrismaService, products: AvailabilityProduct[], half = false) {
  const sources = await loadDeliverySources(prisma, products, half);
  const needsGate = products.some((p) => {
    const s = sources.get(p.id) ?? NO_SOURCES;
    return p.delivery === DeliveryMode.AUTO_PROVIDER && s.routes === 0 && (s.linkedRoutes ?? 0) > 0;
  });
  const gate = needsGate ? await deferredGate(prisma) : { open: false, timeoutMinutes: 0 };
  return new Map(products.map((p) => {
    const a = availabilityOf(p, sources.get(p.id) ?? NO_SOURCES, gate.open);
    // المهلة المعلنة للزبون مع المؤجَّل وحده
    return [p.id, a.deferred ? { ...a, deferredMinutes: gate.timeoutMinutes } : a];
  }));
}

/** product id → orderable (فوريًا أو مؤجَّلًا), for a page of products. */
export async function availabilityMap(prisma: PrismaService, products: AvailabilityProduct[]) {
  const details = await availabilityDetails(prisma, products);
  return new Map(products.map((p) => [p.id, details.get(p.id)?.available === true]));
}
