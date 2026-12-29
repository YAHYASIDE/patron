import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ProviderSetupService } from './provider-setup.service';
import { RELOADLY_CENSUS_KEY } from './reloadly-census';
import { CONNECTABLE as CONNECTABLE_CODES } from './dto/provider-setup.dto';
import {
  CALL_COST_SQL, SPENT_CALL_SQL, COMPARE_PAGE_SIZE, STOP_FLAGS, catalogKeysFor, catalogStats, compareHavingSql, compareWhereSql, filterPairs, liveRow,
  liveSummary, pageWindow, scanPairs, scanRow, stopReasonOf, type CompareFilters, type LiveRaw,
} from './supplier-board';

/** المورّدون الذين يُربطون ويُختبرون من اللوحة؛ غيرهم مورّدون قدامى غير مُختبرين. */
const CONNECTABLE: ReadonlySet<string> = new Set(CONNECTABLE_CODES);

type Num = number | bigint | Prisma.Decimal | null;
const toNum = (v: Num) => (v === null || v === undefined ? 0 : Number(v));

/**
 * «المورّدون»: بطاقة لكل مورّد، صفحة لكل مورّد (حالته، ما عنده، ما نبيعه منه، آخر طلباته)، ومقارنة
 * الأسعار بين المورّدين. قراءة فقط، باستعلامات تجميع (الخادم 512MB): لا تُحمَّل الروابط ولا الطلبات كلها.
 */
@Injectable()
export class SupplierBoardService {
  constructor(private prisma: PrismaService, private setup: ProviderSetupService) {}

  /** بطاقات المورّدين: من قاعدة البيانات فقط (آخر رصيد وحالة محفوظين)، بلا نداء للمورّد. */
  async board() {
    const rows = await this.prisma.$queryRaw<Array<{
      id: string; code: string; name: string; isActive: boolean; isHealthy: boolean; lastHealthCheckAt: Date | null;
      balance: Prisma.Decimal; currency: string | null; dailyLimit: Num; sandbox: boolean | null;
      links: Num; selling: Num; spentToday: Num; failedToday: Num;
    }>>`
      SELECT v.id, v.code, v.name, v."isActive", v."isHealthy", v."lastHealthCheckAt", v.balance,
        v."extraConfig"->>'currency' AS currency,
        CASE WHEN jsonb_typeof(v."extraConfig"->'dailyLimit') = 'number' THEN (v."extraConfig"->>'dailyLimit')::numeric END AS "dailyLimit",
        (v."extraConfig"->>'sandbox')::boolean AS sandbox,
        (SELECT count(*) FROM product_providers pp JOIN products pr ON pr.id = pp."productId" AND pr."deletedAt" IS NULL
          WHERE pp."providerId" = v.id) AS links,
        (SELECT count(*) FROM product_providers pp JOIN products pr ON pr.id = pp."productId" AND pr."deletedAt" IS NULL
          WHERE pp."providerId" = v.id AND pp."isActive" AND pr."isActive" AND pr.delivery = 'AUTO_PROVIDER') AS selling,
        (SELECT COALESCE(SUM(${CALL_COST_SQL}), 0) FROM provider_calls c
          WHERE c."providerId" = v.id AND c.endpoint = 'fulfil' AND ${SPENT_CALL_SQL}
            AND c."createdAt" >= date_trunc('day', now() AT TIME ZONE 'UTC')) AS "spentToday",
        (SELECT count(*) FROM provider_calls c
          WHERE c."providerId" = v.id AND c.endpoint = 'fulfil' AND NOT c.success
            AND c."createdAt" >= date_trunc('day', now() AT TIME ZONE 'UTC')) AS "failedToday"
      FROM providers v
      ORDER BY v.priority ASC, v.name ASC`;
    return rows.map((r) => ({
      id: r.id, code: r.code, name: r.name, isActive: r.isActive, isHealthy: r.isHealthy,
      lastHealthCheckAt: r.lastHealthCheckAt, balance: toNum(r.balance), currency: r.currency, dailyLimit: r.dailyLimit === null ? null : toNum(r.dailyLimit),
      sandbox: r.sandbox === true, legacy: !CONNECTABLE.has(r.code),
      linkedProducts: toNum(r.links), sellingProducts: toNum(r.selling), spentToday: toNum(r.spentToday), failedToday: toNum(r.failedToday),
    }));
  }

  /** كل شيء عن مورّد واحد. الحالة من status() (تسأل المورّد عن الرصيد الآن)، والباقي تجميعات. */
  async overview(providerId: string) {
    const provider = await this.prisma.provider.findUnique({
      where: { id: providerId },
      select: { id: true, code: true, name: true, baseUrl: true, isActive: true, priority: true, createdAt: true },
    });
    if (!provider) throw new NotFoundException({ error: 'PROVIDER_NOT_FOUND', message: 'Unknown provider' });

    const keys = catalogKeysFor(provider.code);
    const [status, settings, products, attempts, stats] = await Promise.all([
      this.setup.status(provider.id).catch(() => null),
      keys.length ? this.prisma.systemSetting.findMany({ where: { key: { in: keys } }, select: { key: true, value: true } }) : Promise.resolve([]),
      this.products(provider.id),
      this.recentAttempts(provider.id),
      this.callStats(provider.id),
    ]);
    const byKey = Object.fromEntries(settings.map((s) => [s.key, s.value]));
    return {
      provider: { ...provider, legacy: !CONNECTABLE.has(provider.code) },
      status,
      catalog: catalogStats(provider.code, byKey),
      products,
      attempts,
      stats,
    };
  }

  /** ما نبيعه من المورّد: الأعداد حسب القسم، والمتوقف وأسبابه، وأمثلة على المتوقف. */
  private async products(providerId: string) {
    const flagCounts = Prisma.join(
      STOP_FLAGS.map((f) => Prisma.sql`count(*) FILTER (WHERE pr.metadata ? ${f})`),
      ', ',
    );
    const [byCategory, [totals], held, stopped] = await Promise.all([
      this.prisma.$queryRaw<Array<{ slug: string; nameAr: string; total: Num; selling: Num; hidden: Num }>>`
        SELECT c.slug, c."nameAr", count(*) AS total,
          count(*) FILTER (WHERE pr."isActive" AND pp."isActive" AND pr.delivery = 'AUTO_PROVIDER') AS selling,
          count(*) FILTER (WHERE NOT pr."isActive") AS hidden
        FROM product_providers pp
        JOIN products pr ON pr.id = pp."productId" AND pr."deletedAt" IS NULL
        JOIN categories c ON c.id = pr."categoryId"
        WHERE pp."providerId" = ${providerId}::uuid
        GROUP BY c.slug, c."nameAr"
        ORDER BY count(*) DESC
        LIMIT 50`,
      this.prisma.$queryRaw<Array<{ total: Num; selling: Num; hidden: Num; linkOff: Num; locked: Num; flags: Num[] }>>`
        SELECT count(*) AS total,
          count(*) FILTER (WHERE pr."isActive" AND pp."isActive" AND pr.delivery = 'AUTO_PROVIDER') AS selling,
          count(*) FILTER (WHERE NOT pr."isActive") AS hidden,
          count(*) FILTER (WHERE pr."isActive" AND NOT (pp."isActive" AND pr.delivery = 'AUTO_PROVIDER')) AS "linkOff",
          count(*) FILTER (WHERE pr.metadata ? 'priceLocked') AS locked,
          ARRAY[${flagCounts}] AS flags
        FROM product_providers pp
        JOIN products pr ON pr.id = pp."productId" AND pr."deletedAt" IS NULL
        WHERE pp."providerId" = ${providerId}::uuid`,
      this.prisma.$queryRaw<Array<{ reason: string | null; n: Num }>>`
        SELECT pr.metadata->'airtimeHeld'->>'reason' AS reason, count(*) AS n
        FROM product_providers pp
        JOIN products pr ON pr.id = pp."productId" AND pr."deletedAt" IS NULL
        WHERE pp."providerId" = ${providerId}::uuid AND pr.metadata ? 'airtimeHeld'
        GROUP BY 1 ORDER BY 2 DESC LIMIT 20`,
      this.prisma.$queryRaw<Array<{ id: string; sku: string; nameAr: string; metadata: unknown; updatedAt: Date }>>`
        SELECT pr.id, pr.sku, pr."nameAr", pr.metadata, pr."updatedAt"
        FROM product_providers pp
        JOIN products pr ON pr.id = pp."productId" AND pr."deletedAt" IS NULL
        WHERE pp."providerId" = ${providerId}::uuid AND NOT pr."isActive"
        ORDER BY pr."updatedAt" DESC
        LIMIT 20`,
    ]);
    const flags = Object.fromEntries(STOP_FLAGS.map((f, i) => [f, toNum(totals?.flags?.[i] ?? 0)]));
    return {
      total: toNum(totals?.total ?? 0),
      selling: toNum(totals?.selling ?? 0),
      hidden: toNum(totals?.hidden ?? 0),
      linkOff: toNum(totals?.linkOff ?? 0),
      priceLocked: toNum(totals?.locked ?? 0),
      stopFlags: flags,
      airtimeHeldReasons: held.map((h) => ({ reason: h.reason ?? '—', count: toNum(h.n) })),
      byCategory: byCategory.map((c) => ({ slug: c.slug, name: c.nameAr, total: toNum(c.total), selling: toNum(c.selling), hidden: toNum(c.hidden) })),
      // بلا metadata الكاملة: السبب فقط
      stoppedSample: stopped.map((p) => ({ id: p.id, sku: p.sku, name: p.nameAr, at: p.updatedAt, stop: stopReasonOf(p.metadata) })),
    };
  }

  /** آخر 20 محاولة شراء عند المورّد، مع البند والطلب. لا تُعاد أجسام الطلبات (قد تحمل بيانات الزبون). */
  private async recentAttempts(providerId: string) {
    const rows = await this.prisma.$queryRaw<Array<{
      id: string; createdAt: Date; success: boolean; errorCode: string | null; httpStatus: number | null; durationMs: number | null;
      attemptNo: number; cost: Num; itemId: string | null; productName: string | null; productId: string | null; itemStatus: string | null;
      orderId: string | null; orderNumber: string | null;
    }>>`
      SELECT c.id, c."createdAt", c.success, c."errorCode", c."httpStatus", c."durationMs", c."attemptNo",
        ${CALL_COST_SQL} AS cost,
        oi.id AS "itemId", oi."productNameAr" AS "productName", oi."productId", oi.status::text AS "itemStatus",
        o.id AS "orderId", o."orderNumber"
      FROM provider_calls c
      LEFT JOIN order_items oi ON oi.id = c."orderItemId"
      LEFT JOIN orders o ON o.id = oi."orderId"
      WHERE c."providerId" = ${providerId}::uuid AND c.endpoint = 'fulfil'
      ORDER BY c."createdAt" DESC
      LIMIT 20`;
    return rows.map((r) => ({ ...r, cost: toNum(r.cost) }));
  }

  /** نجاح وفشل وصرف آخر 7 و30 يومًا (فهرس providerId, createdAt). */
  private async callStats(providerId: string) {
    const [r] = await this.prisma.$queryRaw<Array<{ ok7: Num; failed7: Num; spend7: Num; ok30: Num; failed30: Num; spend30: Num; lastOkAt: Date | null }>>`
      SELECT
        count(*) FILTER (WHERE c.success AND c."createdAt" >= now() - interval '7 days') AS ok7,
        count(*) FILTER (WHERE NOT c.success AND c."createdAt" >= now() - interval '7 days') AS failed7,
        COALESCE(SUM(${CALL_COST_SQL}) FILTER (WHERE ${SPENT_CALL_SQL} AND c."createdAt" >= now() - interval '7 days'), 0) AS spend7,
        count(*) FILTER (WHERE c.success) AS ok30,
        count(*) FILTER (WHERE NOT c.success) AS failed30,
        COALESCE(SUM(${CALL_COST_SQL}) FILTER (WHERE ${SPENT_CALL_SQL}), 0) AS spend30,
        max(c."createdAt") FILTER (WHERE c.success) AS "lastOkAt"
      FROM provider_calls c
      WHERE c."providerId" = ${providerId}::uuid AND c.endpoint = 'fulfil' AND c."createdAt" >= now() - interval '30 days'`;
    return {
      days7: { ok: toNum(r?.ok7 ?? 0), failed: toNum(r?.failed7 ?? 0), spend: toNum(r?.spend7 ?? 0) },
      days30: { ok: toNum(r?.ok30 ?? 0), failed: toNum(r?.failed30 ?? 0), spend: toNum(r?.spend30 ?? 0) },
      lastOkAt: r?.lastOkAt ?? null,
    };
  }

  /**
   * مقارنة أسعار المورّدين: (أ) منتجات المتجر المربوطة بمورّدين اثنين أو أكثر (روابط نشطة، أقصى تكلفة
   * شراء لكل مورّد)، ثم (ب) أزواج آخر إحصاء لكتالوج Reloadly لمنتجات ليست مربوطة بالاثنين بعد.
   */
  async compare(f: CompareFilters & { page?: number }) {
    const where = compareWhereSql(f);
    const having = compareHavingSql(f);
    const grouped = Prisma.sql`
      FROM product_providers pp
      JOIN providers v ON v.id = pp."providerId"
      JOIN products pr ON pr.id = pp."productId"
      WHERE pp."isActive" AND ${where}
      GROUP BY pr.id
      HAVING ${having}`;

    const [[countRow], summaryRows, census] = await Promise.all([
      this.prisma.$queryRaw<Array<{ n: Num }>>`SELECT count(*) AS n FROM (SELECT pr.id ${grouped}) t`,
      this.prisma.$queryRaw<Array<{ k: string; n: Num; avg: unknown; med: unknown }>>`
        WITH r AS (
          SELECT min(pp."providerCost") AS mn, max(pp."providerCost") AS mx,
            (array_agg(v.code ORDER BY pp."providerCost" ASC, v.code ASC))[1] AS cheapest
          FROM product_providers pp
          JOIN providers v ON v.id = pp."providerId"
          JOIN products pr ON pr.id = pp."productId" AND pr."deletedAt" IS NULL
          WHERE pp."isActive"
          GROUP BY pr.id
          HAVING count(*) >= 2 AND count(DISTINCT COALESCE(v."extraConfig"->>'currency', 'USD')) = 1
        ), s AS (SELECT CASE WHEN mx - mn < 0.005 THEN 'equal' ELSE cheapest END AS k, (mx - mn) / NULLIF(mx, 0) * 100 AS pct FROM r)
        SELECT k, count(*) AS n, avg(pct) AS avg, percentile_cont(0.5) WITHIN GROUP (ORDER BY pct) AS med FROM s GROUP BY k
        UNION ALL
        SELECT 'all', count(*), avg(pct), percentile_cont(0.5) WITHIN GROUP (ORDER BY pct) FROM s`,
      this.prisma.$queryRaw<Array<{ at: string | null; sandbox: boolean | null; compare: unknown }>>`
        SELECT value->>'at' AS at, (value->>'sandbox')::boolean AS sandbox, value->'compare' AS compare
        FROM system_settings WHERE key = ${RELOADLY_CENSUS_KEY}`.then((r) => r[0] ?? null),
    ]);
    const liveTotal = toNum(countRow?.n ?? 0);

    // أزواج الإحصاء: ما صار مربوطًا بالمورّدين معًا يظهر في الحي فقط
    const allPairs = scanPairs(census?.compare, new Set());
    const skus = [...new Set(allPairs.map((p) => p.gdSku))];
    const products = skus.length
      ? await this.prisma.$queryRaw<Array<{ id: string; sku: string; nameAr: string; both: boolean }>>`
          SELECT pr.id, pr.sku, pr."nameAr",
            (SELECT count(DISTINCT v.code) FROM product_providers pp JOIN providers v ON v.id = pp."providerId"
              WHERE pp."productId" = pr.id AND pp."isActive" AND v.code IN ('gamesdrop', 'reloadly')) = 2 AS both
          FROM products pr WHERE pr.sku = ANY(${skus}) AND pr."deletedAt" IS NULL`
      : [];
    const bySku = new Map(products.map((p) => [p.sku, p]));
    const names = new Map(products.map((p) => [p.sku, p.nameAr]));
    const liveSkus = new Set(products.filter((p) => p.both).map((p) => p.sku));
    const pairs = filterPairs(scanPairs(census?.compare, liveSkus), f, names)
      .sort((a, b) => Math.abs(b.savingPct) - Math.abs(a.savingPct));

    const win = pageWindow(f.page ?? 1, COMPARE_PAGE_SIZE, liveTotal);
    const live = win.liveLimit
      ? await this.prisma.$queryRaw<LiveRaw[]>`
          SELECT pr.id, pr.sku, pr."nameAr",
            pr.metadata->'cardBrand'->>'key' AS brand, pr.metadata->'area'->>'code' AS area,
            json_agg(json_build_object('code', v.code, 'name', v.name, 'cost', pp."providerCost", 'currency', v."extraConfig"->>'currency')
              ORDER BY pp."providerCost" ASC) AS suppliers
          ${grouped}
          ORDER BY (max(pp."providerCost") - min(pp."providerCost")) / NULLIF(max(pp."providerCost"), 0) DESC NULLS LAST, pr.sku ASC
          LIMIT ${win.liveLimit} OFFSET ${win.liveOffset}`
      : [];
    const scanPage = pairs.slice(win.scanOffset, win.scanOffset + win.scanLimit);

    const compare = (census?.compare && typeof census.compare === 'object' ? census.compare : {}) as Record<string, unknown>;
    const total = liveTotal + pairs.length;
    return {
      page: win.page,
      pageSize: COMPARE_PAGE_SIZE,
      total,
      pages: Math.max(1, Math.ceil(total / COMPARE_PAGE_SIZE)),
      liveTotal,
      scanTotal: pairs.length,
      rows: [...live.map(liveRow), ...scanPage.map((p) => scanRow(p, bySku.get(p.gdSku)))],
      summary: {
        live: liveSummary(summaryRows.map((r) => ({ ...r, n: toNum(r.n) }))),
        scan: census
          ? {
              at: census.at,
              sandbox: census.sandbox === true,
              matched: compare.matched ?? 0,
              matchedExactCountry: compare.matchedExactCountry ?? 0,
              matchedBrands: compare.matchedBrands ?? 0,
              cheaperAtReloadly: compare.cheaperAtReloadly ?? 0,
              cheaperAtGamesDrop: compare.cheaperAtGamesDrop ?? 0,
              equal: compare.equal ?? 0,
              savingPct: compare.savingPct ?? null,
              missingBrands: Array.isArray(compare.missingBrands) ? compare.missingBrands.slice(0, 30) : [],
            }
          : null,
      },
      // خيارات المرشّحات من أزواج الإحصاء (القائمة الحية تُبحث بالنص)
      filters: {
        brands: [...new Set(allPairs.map((p) => p.brand))].sort(),
        countries: [...new Set(allPairs.map((p) => p.country).filter((c): c is string => !!c))].sort(),
      },
    };
  }
}
