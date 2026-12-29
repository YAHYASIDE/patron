/**
 * لوحة المورّدين ومقارنة الأسعار (طلب المالك، 18 ديسمبر 2026): «اعرض كل مورّد وحده وما عنده، وقارن
 * أسعار المورّدين». هنا الدوال الصافية فقط (بناء أجزاء SQL، تشكيل الإحصاءات، صفوف المقارنة، تقسيم
 * الصفحات)؛ القراءة من قاعدة البيانات في SupplierBoardService. كل شيء قراءة فقط.
 */
import { Prisma } from '@prisma/client';
import { CENSUS_KEY } from './catalog-census';
import { RELOADLY_CENSUS_KEY, type Pair } from './reloadly-census';
import { CLOSED_STAFF_DELIVERED_CODE } from './supplier-order';

export const BULK_SETTING_KEY = 'supplier.bulk_catalog';
export const AIRTIME_SETTING_KEY = 'supplier.intl_airtime';
export const IMPORT_SETTING_KEY = 'supplier.catalog_import';

/** تكلفة نداء شراء واحد كما يحسبها حد الصرف اليومي في ProviderEngine.spentToday (بعملة المورّد). */
export const CALL_COST_SQL = Prisma.sql`(
  COALESCE((c."responseBody"->>'unitPrice')::numeric, (c."requestBody"->>'maxUnitCost')::numeric, 0)
  * COALESCE((c."requestBody"->>'quantity')::numeric, 1))`;

/**
 * نداء شراء يُحسب صرفًا بشرط ProviderEngine.spentToday نفسه: ناجح ولم يُغلق بـ«غير موجود» أو بإغلاق الموظف
 * (التسليم اليدوي مع الإغلاق يُحسب، فقد يكون المورّد نفّذه). وإلا عرضت اللوحة صرفًا غير الذي يطبّقه الحد اليومي.
 */
export const SPENT_CALL_SQL = Prisma.sql`(c.success AND (c."errorCode" IS NULL OR c."errorCode" = ${CLOSED_STAFF_DELIVERED_CODE}))`;

// ─── أسباب توقف المنتج ───

/** علامات metadata التي توقف منتجًا بلا يد المالك، بترتيب الأهمية عند العرض. */
export const STOP_FLAGS = ['priceJumpStop', 'lockedStop', 'airtimeGone', 'airtimeHeld', 'keyPaused', 'autoFrozen', 'supplierGone'] as const;
export type StopFlag = (typeof STOP_FLAGS)[number];

/** سبب توقف منتج من علاماته، أو null إن لم توقفه علامة (أخفاه المالك بنفسه أو هو يعمل). */
export function stopReasonOf(metadata: unknown): { flag: StopFlag; reason: string | null } | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const m = metadata as Record<string, unknown>;
  for (const flag of STOP_FLAGS) {
    if (!(flag in m) || m[flag] === null || m[flag] === false) continue;
    const v = m[flag];
    const reason = v && typeof v === 'object' && typeof (v as { reason?: unknown }).reason === 'string' ? (v as { reason: string }).reason : null;
    return { flag, reason };
  }
  return null;
}

// ─── إحصاءات الكتالوج من الإعدادات المحفوظة ───

/** مفاتيح الإعدادات التي تحمل إحصاء كتالوج كل مورّد. */
export function catalogKeysFor(code: string): string[] {
  if (code === 'gamesdrop') return [CENSUS_KEY, BULK_SETTING_KEY, IMPORT_SETTING_KEY];
  if (code === 'reloadly') return [RELOADLY_CENSUS_KEY, AIRTIME_SETTING_KEY];
  return [];
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);
const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const s = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const pick = (o: Obj | null, keys: string[]): Obj | null => {
  if (!o) return null;
  const out: Obj = {};
  for (const k of keys) if (k in o) out[k] = o[k];
  return out;
};

/** أكبر N مدخلًا في خريطة أعداد. */
function topCounts(v: unknown, max: number): Record<string, number> {
  const o = obj(v);
  if (!o) return {};
  return Object.fromEntries(
    Object.entries(o).filter(([, x]) => typeof x === 'number').sort((a, b) => (b[1] as number) - (a[1] as number)).slice(0, max),
  ) as Record<string, number>;
}

/**
 * ملخص صغير لما عند المورّد، من الإحصاءات التي حفظتها مهام الإحصاء (لا نداء للمورّد هنا). القوائم
 * الكبيرة (أفضل 300 علامة، بطاقات Visa…) تُقصّ حتى لا تثقل الصفحة.
 */
export function catalogStats(code: string, settings: Record<string, unknown>) {
  if (code === 'gamesdrop') {
    const census = obj(settings[CENSUS_KEY]);
    const bulk = obj(settings[BULK_SETTING_KEY]);
    const imp = obj(settings[IMPORT_SETTING_KEY]);
    return {
      kind: 'gamesdrop' as const,
      census: census && {
        at: s(census.at), total: n(census.total), canSell: n(census.canSell), alreadyLinked: n(census.alreadyLinked),
        notLinked: n(census.notLinked), byCategory: topCounts(census.byCategory, 20), newByCategory: topCounts(census.newByCategory, 20),
        notSellable: topCounts(census.notSellable, 10), newTopProducts: topCounts(census.newTopProducts, 15),
      },
      bulk: bulk && {
        at: s(bulk.at), keys: pick(obj(bulk.keys), ['created', 'total', 'remaining']), intl: pick(obj(bulk.intl), ['created', 'total', 'remaining']),
        paused: n(bulk.paused), resumed: n(bulk.resumed), raised: n(bulk.raised), stopped: n(bulk.stopped), jumped: n(bulk.jumped),
      },
      lastImport: pick(imp, ['at', 'created', 'remaining', 'groups']),
    };
  }
  if (code === 'reloadly') {
    const c = obj(settings[RELOADLY_CENSUS_KEY]);
    const air = obj(settings[AIRTIME_SETTING_KEY]);
    const gift = obj(c?.giftcards);
    const ops = obj(c?.operatorsByCountry);
    const cmp = obj(c?.compare);
    const airtime = obj(c?.airtime);
    return {
      kind: 'reloadly' as const,
      census: c && {
        at: s(c.at), sandbox: c.sandbox === true, note: s(c.note),
        operators: ops && { total: n(ops.total), countries: n(ops.countries), byCountry: topCounts(ops.byCountry, 15) },
        airtimeCountries: airtime ? Object.fromEntries(Object.entries(airtime).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])) : {},
        mauritania: obj(c.mauritania),
        giftcards: gift && {
          total: n(gift.total), brands: n(gift.brands), byCountry: topCounts(gift.byCountry, 15), byCategory: topCounts(gift.byCategory, 15),
        },
        visa: Array.isArray(c.visa) ? c.visa.length : 0,
        compare: pick(cmp, ['matched', 'matchedBrands', 'cheaperAtReloadly', 'cheaperAtGamesDrop', 'equal', 'savingPct']),
        missingBrands: Array.isArray(cmp?.missingBrands) ? (cmp.missingBrands as unknown[]).slice(0, 15) : [],
        errors: Array.isArray(c.errors) ? c.errors.length : 0,
      },
      airtime: pick(air, ['at', 'operators', 'countries', 'created', 'existing', 'gone', 'back', 'gate', 'complete']),
    };
  }
  return { kind: 'other' as const };
}

// ─── المقارنة ───

export type CompareCheaper = 'reloadly' | 'gamesdrop';

export interface CompareFilters {
  search?: string;
  brand?: string;
  country?: string;
  cheaper?: CompareCheaper;
}

export const COMPARE_PAGE_SIZE = 30;

const likeOf = (text: string) => `%${text.replace(/[\\%_]/g, (ch) => '\\' + ch)}%`;

/**
 * شروط صفوف المقارنة الحية (WHERE على products pr). البحث في الاسمين والرمز، العلامة في
 * metadata.cardBrand.key أو الاسم الإنجليزي، الدولة في metadata.area.code أو مقطع الرمز (GC-APPLE-US-25).
 */
export function compareWhereSql(f: CompareFilters): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`pr."deletedAt" IS NULL`];
  const search = f.search?.trim();
  if (search) {
    const w = likeOf(search);
    parts.push(Prisma.sql`(pr."nameAr" ILIKE ${w} OR pr."nameEn" ILIKE ${w} OR pr.sku ILIKE ${w})`);
  }
  const brand = f.brand?.trim().toLowerCase();
  if (brand) parts.push(Prisma.sql`(pr.metadata->'cardBrand'->>'key' = ${brand} OR pr."nameEn" ILIKE ${likeOf(brand.replace(/-/g, ' '))})`);
  const country = f.country?.trim().toUpperCase();
  if (country) parts.push(Prisma.sql`(pr.metadata->'area'->>'code' = ${country} OR upper(pr.sku) LIKE ${`%-${country}-%`})`);
  return Prisma.join(parts, ' AND ');
}

/** شرط «أيهما أرخص» بعد التجميع (HAVING): المورّد صاحب أقل تكلفة، والتعادل لا يُحسب لأحد. */
export function compareHavingSql(f: CompareFilters): Prisma.Sql {
  const base = Prisma.sql`count(*) >= 2`;
  if (!f.cheaper) return base;
  return Prisma.sql`${base} AND max(pp."providerCost") - min(pp."providerCost") >= 0.005
    AND (array_agg(v.code ORDER BY pp."providerCost" ASC, v.code ASC))[1] = ${f.cheaper}`;
}

/**
 * صفحة واحدة من قائمتين متتاليتين: الصفوف الحية أولًا ثم صفوف آخر إحصاء. تعيد من أين يُقرأ من كل
 * قائمة وكم صفًا.
 */
export function pageWindow(page: number, size: number, liveTotal: number) {
  const p = Math.max(1, Math.floor(page) || 1);
  const offset = (p - 1) * size;
  const liveOffset = Math.min(offset, liveTotal);
  const liveLimit = Math.max(0, Math.min(size, liveTotal - offset));
  const scanOffset = Math.max(0, offset - liveTotal);
  const scanLimit = size - liveLimit;
  return { page: p, liveOffset, liveLimit, scanOffset, scanLimit };
}

export interface CompareSupplierCost {
  code: string;
  name: string;
  cost: number;
  currency: string | null;
}

export interface CompareRow {
  source: 'live' | 'scan';
  productId: string | null;
  sku: string | null;
  name: string;
  brand: string | null;
  face: number | null;
  faceCurrency: string | null;
  country: string | null;
  costs: CompareSupplierCost[];
  /** رمز المورّد الأرخص، أو null عند التعادل أو اختلاف العملات. */
  cheapest: string | null;
  /** التوفير باختيار الأرخص بدل الأغلى، بالمئة من الأغلى. */
  savingPct: number | null;
  /** المقارنة نفسها البلد (صفوف الإحصاء فقط). */
  exact?: boolean;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/** الأرخص ونسبة التوفير من تكاليف المورّدين (يجب أن تكون بالعملة نفسها). */
export function cheapestOf(costs: CompareSupplierCost[]): { cheapest: string | null; savingPct: number | null } {
  const valid = costs.filter((c) => c.cost > 0);
  if (valid.length < 2) return { cheapest: null, savingPct: null };
  const currencies = new Set(valid.map((c) => c.currency ?? 'USD'));
  if (currencies.size > 1) return { cheapest: null, savingPct: null };
  const sorted = [...valid].sort((a, b) => a.cost - b.cost || a.code.localeCompare(b.code));
  const lo = sorted[0];
  const hi = sorted[sorted.length - 1];
  const savingPct = round2(((hi.cost - lo.cost) / hi.cost) * 100);
  return { cheapest: hi.cost - lo.cost < 0.005 ? null : lo.code, savingPct };
}

export interface LiveRaw {
  id: string;
  sku: string;
  nameAr: string;
  brand: string | null;
  area: string | null;
  suppliers: unknown;
}

/** صف مقارنة حي من صف SQL (suppliers = json_agg لروابط المنتج النشطة). */
export function liveRow(r: LiveRaw): CompareRow {
  const list = Array.isArray(r.suppliers) ? (r.suppliers as Obj[]) : [];
  const costs: CompareSupplierCost[] = list.map((x) => ({
    code: String(x.code ?? ''), name: String(x.name ?? x.code ?? ''), cost: Number(x.cost ?? 0), currency: s(x.currency),
  }));
  const area = r.area ?? (r.sku.toUpperCase().split('-').slice(1).find((p) => /^[A-Z]{2}$/.test(p)) ?? null);
  return {
    source: 'live', productId: r.id, sku: r.sku, name: r.nameAr, brand: r.brand, face: null, faceCurrency: null, country: area,
    costs, ...cheapestOf(costs),
  };
}

/** صف مقارنة من زوج محفوظ في إحصاء Reloadly. الاسم من منتجنا إن وُجد. */
export function scanRow(p: Pair, product: { id: string; nameAr: string } | undefined): CompareRow {
  const costs: CompareSupplierCost[] = [
    { code: 'gamesdrop', name: 'GamesDrop', cost: p.gd, currency: 'USD' },
    { code: 'reloadly', name: 'Reloadly', cost: p.rl, currency: 'USD' },
  ];
  return {
    source: 'scan', productId: product?.id ?? null, sku: p.gdSku, name: product?.nameAr ?? p.name, brand: p.brand,
    face: p.face, faceCurrency: p.cur, country: p.country, costs, ...cheapestOf(costs), exact: p.exact,
  };
}

/** الأزواج المحفوظة (أفضل القوائم من الطرفين)، كل زوج مرة واحدة، بلا ما صار له ربط حي بالمورّدين معًا. */
export function scanPairs(compare: unknown, liveSkus: ReadonlySet<string>): Pair[] {
  const c = obj(compare);
  if (!c) return [];
  const seen = new Set<string>();
  const out: Pair[] = [];
  for (const key of ['topCheaperAtReloadly', 'topCheaperAtGamesDrop']) {
    const list = Array.isArray(c[key]) ? (c[key] as Pair[]) : [];
    for (const p of list) {
      if (!p || typeof p.gdSku !== 'string' || typeof p.rl !== 'number' || typeof p.gd !== 'number') continue;
      const k = `${p.gdSku}|${p.rlId ?? ''}|${p.face}`;
      if (seen.has(k) || liveSkus.has(p.gdSku)) continue;
      seen.add(k);
      out.push(p);
    }
  }
  return out;
}

/** مرشّحات الصفحة على أزواج الإحصاء (في الذاكرة: هي 60 زوجًا على الأكثر). */
export function filterPairs(pairs: Pair[], f: CompareFilters, names: ReadonlyMap<string, string>): Pair[] {
  const search = f.search?.trim().toLowerCase();
  const brand = f.brand?.trim().toLowerCase();
  const country = f.country?.trim().toUpperCase();
  return pairs.filter((p) => {
    if (search) {
      const hay = `${p.name} ${p.gdSku} ${p.brand} ${names.get(p.gdSku) ?? ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    if (brand && p.brand !== brand) return false;
    if (country && p.country !== country) return false;
    if (f.cheaper === 'reloadly' && !(p.rl < p.gd - 0.005)) return false;
    if (f.cheaper === 'gamesdrop' && !(p.gd < p.rl - 0.005)) return false;
    return true;
  });
}

/** ملخص الصفوف الحية من صفوف SQL المجمّعة (key = رمز الأرخص أو equal، و all للمجموع). */
export function liveSummary(rows: Array<{ k: string; n: number | bigint; avg: unknown; med: unknown }>) {
  const by: Record<string, number> = {};
  let all: { avg: number | null; median: number | null } = { avg: null, median: null };
  let matched = 0;
  for (const r of rows) {
    const count = Number(r.n);
    if (r.k === 'all') {
      matched = count;
      all = { avg: r.avg === null ? null : round2(Number(r.avg)), median: r.med === null ? null : round2(Number(r.med)) };
    } else {
      by[r.k] = count;
    }
  }
  return { matched, cheaperAt: by, equal: by.equal ?? 0, savingPct: all };
}
