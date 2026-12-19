/**
 * «كل منتجات الشحن من المورّدين» (طلب المالك، 19 ديسمبر 2026: «أضف كل ما يملكه المورّدون، ومن يشتري تختار
 * له الأرخص بينهم»). المرحلة الأولى: عروض الشحن المباشر عند Bulk Epin وFazerCards. الكتالوج نفسه عند الاثنين
 * بالمعرّفات نفسها: Bulk Epin `topups:<الفئة>:<العرض>` ⇔ FazerCards `tu:<الفئة>:<العرض>`، فيُجمعان في
 * مجموعة واحدة `bf:tu:<الفئة>:<العرض>`، ويصبح كل منها منتجًا واحدًا مربوطًا بالمورّدين معًا (المحرّك يشتري من
 * الأرخص بسعر حي وينتقل إلى الآخر عند الرفض)، بسعر = أرخص تكلفة + 10%.
 *
 * دوال صافية فقط (الاستثناءات، الحقول، الأسماء، التجميع، الدمج، الاختفاء)؛ القراءة والكتابة في
 * SupplierTopupsService.
 */
import { createHash } from 'crypto';

import { ceilTo, floorPrice, maxCost } from '../../bootstrap/supplier-pack';
import { regionAr, supplierBrand, supplierNames, type SupplierBrand } from '../../bootstrap/supplier-names';
import { EXCLUDED } from './catalog-import';
import { bulkEpinFieldsCovered, SERVER_KEYS, USER_ID_KEYS } from './adapters/bulkepin.adapter';
import type { TopupField } from './adapters/topup-fields';
import { columnRegions, nameTokens, tokensMatch, type NameTokens } from './supplier-match';

/** ملخص آخر تشغيل (system_settings). */
export const TOPUPS_KEY = 'supplier.topups_import';
/** قفل التشغيل (صف في system_settings، لا يدخل النسخة الاحتياطية). */
export const TOPUPS_LOCK_KEY = 'supplier.topups_import.lock';
/** بادئة رموز المنتجات التي يُنشئها الاستيراد: BF-TU-<بصمة الفئة:العرض>. */
export const TOPUP_SKU_PREFIX = 'BF-TU-';
/** علامة المنتج المُنشأ هنا في metadata. */
export const TOPUP_META = 'supplierTopup';
/** المنتج أُخفي لأن كل روابطه اختفت عند المورّدين. */
export const GONE_FLAG = 'supplierGone';
/** روابط أوقفناها لأن عرضها اختفى: metadata.supplierLinkGone[<providerId>] = { at, sku }. لا يُعاد غيرها. */
export const LINK_GONE_KEY = 'supplierLinkGone';
/** أقل وأعلى تكلفة تُستورد (بالدولار). */
export const MIN_COST = 0.1;
export const MAX_COST = 200;
/** قراءة كاملة يُعتمد عليها في «اختفى»: عدد عروضها ≥ 80% من آخر قراءة كاملة للمورّد نفسه. */
export const COMPLETE_SHARE = 0.8;

export type TopupSupplier = 'bulkepin' | 'fazercards';
export const TOPUP_SUPPLIERS: readonly TopupSupplier[] = ['bulkepin', 'fazercards'];

/** أسباب عدم الإضافة (عددها يظهر للمالك في البطاقة). */
export const EXCLUDE_REASONS = {
  mauritania: 'رصيد أو مشغّل موريتاني (لا يُلمس)',
  excluded_word: 'كلمة مستبعدة (بالغين، دفع، عملات رقمية)',
  manual: 'تسليم يدوي عند المورّد',
  free_range: 'مبلغ حر يختاره المشتري',
  credentials: 'يطلب بريدًا أو كلمة سر',
  unsupported_field: 'يطلب حقلًا لا نملؤه',
  server_no_options: 'يطلب الخادم بلا قائمة خيارات',
  out_of_stock: 'غير متوفر',
  too_cheap: 'سعره 0.10$ أو أقل',
  too_dear: 'سعره فوق 200$',
} as const;
export type ExcludeReason = keyof typeof EXCLUDE_REASONS;

// ─── المعرّفات ───

/** مفتاح المجموعة: الفئة والعرض مرمّزان (لا نقطتان داخل جزء). */
export const groupKeyOf = (category: string, offer: string) => `bf:tu:${encodeURIComponent(category)}:${encodeURIComponent(offer)}`;

/** رمز منتج المجموعة: ثابت لكل (فئة، عرض)، فلا يُنشأ المنتج مرتين ولو حُذف. */
export function topupSku(category: string, offer: string): string {
  return TOPUP_SKU_PREFIX + createHash('sha1').update(`${category}:${offer}`).digest('hex').slice(0, 10).toUpperCase();
}

// ─── الحقول ───

/** الحقول التي يملؤها زبوننا (طلب المالك) مع أسمائها البديلة عند Bulk Epin (USER_ID_KEYS، SERVER_KEYS). */
export const ALLOWED_FIELDS: ReadonlySet<string> = new Set([
  'player_id', 'user_id', 'uid', 'server', 'server_id', 'zone_id', 'role_id', 'character_id', 'riot_id',
  ...USER_ID_KEYS, ...SERVER_KEYS,
]);
/** بيانات دخول الحساب: لا تُطلب من الزبون أبدًا. */
const CREDENTIALS = /e-?mail|pass(word|wd)?\b|password|login|otp|\bpin\b/i;
const isServerKey = (k: string) => /server|zone/i.test(k);
const SELECT_TYPES = /select|dropdown|list|choice|radio|enum/i;

/** دور الحقل في توقيع اللعبة: معرّفات الحساب واحدة، والخادم واحد (المحوّلان يملآن أحدهما بالآخر). */
function roleOf(key: string): string {
  if ((SERVER_KEYS as readonly string[]).includes(key) || key === 'server_id') return 'server';
  if (['role_id', 'character_id', 'riot_id'].includes(key)) return key;
  return 'account';
}

export const requiredFields = (fields: TopupField[]) => fields.filter((f) => f.required);

/** أدوار الحقول الإلزامية بلا خيارات (للمقارنة بين المورّدين ومع حقول منتج موجود). */
const rolesOf = (keys: string[]) => new Set(keys.map(roleOf));
const sameRoles = (a: string[], b: string[]) => {
  const x = rolesOf(a);
  const y = rolesOf(b);
  return x.size === y.size && [...x].every((r) => y.has(r));
};

/** سبب استبعاد الحقول، أو null إن كان زبوننا يملؤها كلها. */
export function fieldsProblem(fields: TopupField[]): ExcludeReason | null {
  // البريد وكلمة السر مرفوضان ولو كانا اختياريين
  if (fields.some((f) => CREDENTIALS.test(f.key) || CREDENTIALS.test(f.label ?? ''))) return 'credentials';
  for (const f of requiredFields(fields)) {
    if (!ALLOWED_FIELDS.has(f.key)) return 'unsupported_field';
    const select = SELECT_TYPES.test(f.type ?? '');
    // خادم يُختار من قائمة لا نعرفها: الزبون لا يعرف ما يكتب، والمورّد يرفض غير قيمها
    if (!f.options?.length && (select || f.key === 'server' || f.key === 'zone')) return 'server_no_options';
    if (select && !f.options?.length) return 'server_no_options';
  }
  return null;
}

/** ما نعرفه عن عرض مقروء قبل التجميع. */
export interface CrawledTopup {
  categoryName: string;
  name: string;
  region?: string | null;
  /** null = لا سعر صالح. */
  price: number | null;
  inStock: boolean;
  manual: boolean;
  freeRange: boolean;
  fields: TopupField[];
}

const MAURITANIA = /\b(mauritan\w*|mattel|mauritel|chinguitel|moov mauritel)\b|موريتان/i;

/** لماذا لا يُستورد هذا العرض؟ null = صالح. */
export function excludeReason(o: CrawledTopup): ExcludeReason | null {
  const text = `${o.categoryName} ${o.name}`;
  if (MAURITANIA.test(text) || /^(mr|mrt|mauritania)$/i.test((o.region ?? '').trim())) return 'mauritania';
  if (EXCLUDED.test(text)) return 'excluded_word';
  if (o.manual || /\bmanual\b|يدوي/i.test(text)) return 'manual';
  if (o.freeRange || /\b(custom|any|free|open)\s+amount\b/i.test(text)) return 'free_range';
  const fp = fieldsProblem(o.fields);
  if (fp) return fp;
  if (!o.inStock || o.price === null || !Number.isFinite(o.price) || o.price <= 0) return 'out_of_stock';
  if (o.price <= MIN_COST) return 'too_cheap';
  if (o.price > MAX_COST) return 'too_dear';
  return null;
}

// ─── حقول اللعبة ───

export interface GameInput {
  key: string;
  labelAr: string;
  labelEn: string;
  type: 'text' | 'select';
  required: true;
  sensitive: false;
  regex?: string;
  options?: Array<{ value: string; labelAr: string; labelEn: string }>;
}

const LABELS: Record<string, [string, string]> = {
  player_id: ['معرّف اللاعب (ID)', 'Player ID'],
  user_id: ['معرّف المستخدم (ID)', 'User ID'],
  uid: ['معرّف الحساب (UID)', 'UID'],
  account_id: ['معرّف الحساب', 'Account ID'],
  game_user_id: ['معرّف اللاعب (ID)', 'Player ID'],
  gameUserId: ['معرّف اللاعب (ID)', 'Player ID'],
  id: ['معرّف الحساب (ID)', 'ID'],
  bigo_id: ['معرّف بيغو (Bigo ID)', 'Bigo ID'],
  username: ['اسم المستخدم', 'Username'],
  server: ['الخادم', 'Server'],
  server_id: ['رقم الخادم (Server ID)', 'Server ID'],
  zone_id: ['رقم المنطقة (Zone ID)', 'Zone ID'],
  zone: ['المنطقة (Zone)', 'Zone'],
  gameServerId: ['رقم الخادم', 'Server ID'],
  role_id: ['معرّف الشخصية (Role ID)', 'Role ID'],
  character_id: ['معرّف الشخصية (Character ID)', 'Character ID'],
  riot_id: ['معرّف Riot (الاسم#الرمز)', 'Riot ID (name#tag)'],
};
const ID_REGEX = '^[A-Za-z0-9._@#:-]{2,64}$';
const SERVER_REGEX = '^[A-Za-z0-9 ._()-]{1,40}$';
const RIOT_REGEX = '^.{2,40}#[A-Za-z0-9]{2,8}$';

/** حقول لعبة المتجر من حقول المورّد الإلزامية (قائمة الخوادم ← اختيار). */
export function inputSchemaOf(fields: TopupField[]): GameInput[] {
  return requiredFields(fields).map((f) => {
    const [labelAr, labelEn] = LABELS[f.key] ?? [f.label ?? f.key, f.label ?? f.key];
    if (f.options?.length) {
      return {
        key: f.key, labelAr, labelEn, type: 'select', required: true, sensitive: false,
        options: f.options.map((o) => ({ value: o.value, labelAr: o.label ?? o.value, labelEn: o.label ?? o.value })),
      };
    }
    const regex = f.key === 'riot_id' ? RIOT_REGEX : isServerKey(f.key) ? SERVER_REGEX : f.key === 'username' ? '^@?[A-Za-z0-9._-]{2,40}$' : ID_REGEX;
    return { key: f.key, labelAr, labelEn, type: 'text', required: true, sensitive: false, regex };
  });
}

type SchemaLike = Array<{ key?: unknown; required?: unknown; options?: unknown }>;

/**
 * توقيع حقول اللعبة: أدوار الحقول الإلزامية (معرّف الحساب، الخادم بخياراته، معرّف الشخصية…). لعبتان بالتوقيع
 * نفسه تقبلان العروض نفسها؛ عروض فئة واحدة بتوقيعين مختلفين تنقسم إلى لعبتين.
 */
export function schemaSignature(schema: unknown): string {
  if (!Array.isArray(schema)) return '';
  const parts = (schema as SchemaLike).flatMap((f) => {
    if (!f || typeof f.key !== 'string' || f.required === false) return [];
    const opts = Array.isArray(f.options)
      ? (f.options as Array<{ value?: unknown }>).map((o) => String(o?.value ?? '')).sort().join('|')
      : '';
    return [`${roleOf(f.key)}${opts ? `[${opts}]` : ''}`];
  });
  return parts.sort().join(',');
}

const shortHash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 6);

const slugify = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'x';

export interface GameSpec {
  /** اللعبة المفضّلة: sup-<علامة> للفئة الرئيسية لعلامة معروفة، وإلا bf-<الفئة>. */
  baseSlug: string;
  nameAr: string;
  nameEn: string;
  brand: SupplierBrand | null;
  /** صورة العلامة إن عُرفت (art/sup-<slug>.svg). */
  artSlug: string | null;
}

/** «PUBG Mobile (Global)» ← العلامة؛ وما بقي من الاسم بعدها («(Indonesia)») يُذكر بعدها. */
export function gameSpec(categoryId: string, categoryName: string): GameSpec {
  const clean = categoryName.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const brand = supplierBrand(clean);
  if (!brand) {
    return { baseSlug: `bf-${slugify(categoryId)}`, nameAr: clean || categoryId, nameEn: clean || categoryId, brand: null, artSlug: null };
  }
  const rest = clean.slice(brand.match.length).replace(/^[\s:/—–-]+/, '')
    .replace(/[([]?\b(global|glb|worldwide|ww)\b[)\]]?/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!rest) return { baseSlug: `sup-${brand.slug}`, nameAr: brand.ar, nameEn: brand.en, brand, artSlug: `sup-${brand.slug}` };
  const inner = rest.replace(/^[([]\s*|\s*[)\]]$/g, '');
  const restAr = regionAr(inner) ?? inner;
  const wrapped = /^[([]/.test(rest) ? `(${restAr})` : restAr;
  return {
    baseSlug: `bf-${slugify(categoryId)}`, nameAr: `${brand.ar} ${wrapped}`.trim(), nameEn: `${brand.en} ${rest}`.trim(),
    brand, artSlug: `sup-${brand.slug}`,
  };
}

/**
 * لعبة المجموعة: اللعبة المفضّلة إن لم توجد بعد أو كانت حقولها بالتوقيع نفسه، وإلا لعبة أخرى بلاحقة التوقيع
 * (فئة واحدة بحقول مختلفة تنقسم). `existing`: توقيع حقول اللعبة الموجودة بهذا الاسم، أو null (حذفت = لا تصلح).
 */
export function gameSlugFor(spec: GameSpec, signature: string, existing: ReadonlyMap<string, string | null>): string {
  const base = existing.get(spec.baseSlug);
  if (base === undefined || base === signature) return spec.baseSlug;
  return `${spec.baseSlug}-${shortHash(signature)}`.slice(0, 60);
}

/** يحذف من اسم العرض اسم الفئة أو العلامة إن بدأ بهما، ويضمّ فواصل الآلاف (20 000 ← 20000). */
function offerPart(offerName: string, spec: GameSpec, categoryName: string): { ar: string; en: string } {
  let s = offerName.normalize('NFKC').replace(/\s+/g, ' ').trim();
  for (const prefix of [categoryName.trim(), spec.brand?.match ?? '']) {
    if (prefix && s.toLowerCase().startsWith(prefix.toLowerCase())) s = s.slice(prefix.length).replace(/^[\s:/—–-]+/, '');
  }
  for (let i = 0; i < 3; i++) s = s.replace(/(\d)[ ,\u00a0](\d{3})(?!\d)/g, '$1$2');
  const n = supplierNames(null, '', s || offerName);
  return { ar: n.nameAr || s, en: n.nameEn || s };
}

/** «شحن <اللعبة> – <القيمة>» و«<Game> top-up – <value>». */
export function topupNames(spec: GameSpec, categoryName: string, offerName: string) {
  const part = offerPart(offerName, spec, categoryName);
  return {
    nameAr: `شحن ${spec.nameAr} – ${part.ar}`.replace(/\s+/g, ' ').trim().slice(0, 200),
    nameEn: `${spec.nameEn} top-up – ${part.en}`.replace(/\s+/g, ' ').trim().slice(0, 200),
  };
}

// ─── السعر ───

/** سعر البيع بالدولار: أرخص تكلفة + 10% مقرّبًا لأعلى إلى السنت. */
export const topupSell = (cheapest: number) => floorPrice(cheapest);

/** سعر الأوقية كما يحسبه المتجر لعرض السعر (مقرّبًا لأعلى إلى خطوة العملة)، أو null بلا سعر صرف. */
export function mruPrice(sellUsd: number, rate: number | undefined, step: number): number | null {
  if (!rate || rate <= 0) return null;
  return ceilTo(Math.round(sellUsd * rate * 1e6) / 1e6, step);
}

/**
 * حدّ شراء رابط (providerCost): maxCost، دائمًا تحت سعر البيع. null إن كان سعر هذا المورّد يبلغ سعر البيع
 * (الشراء منه خسارة، فلا رابط).
 */
export function linkCap(cost: number, sellUsd: number): number | null {
  const cap = maxCost(cost, sellUsd);
  return cap >= cost ? cap : null;
}

// ─── التجميع والقرار ───

/** صف من اللقطة كما يقرؤه المخطِّط. */
export interface SnapshotOffer {
  providerId: string;
  supplier: TopupSupplier;
  providerSku: string;
  groupKey: string;
  category: string;
  offer: string;
  categoryName: string;
  name: string;
  region: string | null;
  price: number | null;
  inStock: boolean;
  fields: TopupField[];
  excludeReason: ExcludeReason | null;
}

/** منتج نبيعه اليوم عبر GamesDrop (شحن مباشر) قد يكون هو العرض نفسه. */
export interface MergeCandidate {
  id: string;
  tokens: NameTokens;
  /** مفاتيح حقول لعبته. */
  inputKeys: string[];
  /** المورّدون (id) المربوط بهم سلفًا. */
  providers: ReadonlySet<string>;
}

export interface PlanContext {
  /** `${providerId}|${providerSku}` ← المنتج المربوط به العرض (ولو كان محذوفًا). */
  linked: ReadonlyMap<string, string>;
  /** منتجات محذوفة: لا تُعاد ولا يُنشأ بديل لعرض مربوط بها. */
  deleted: ReadonlySet<string>;
  /** رموز BF-TU الموجودة (ولو محذوفة). */
  bfSkus: ReadonlyMap<string, { id: string; deleted: boolean }>;
  /** المنتج ← مورّدوه المربوطون (لكل منتج رابط واحد لكل مورّد). */
  productProviders: ReadonlyMap<string, ReadonlySet<string>>;
  /** مرشحو الدمج مفهرسون بأعدادهم (`numbers.join(' ')`). */
  candidates: ReadonlyMap<string, MergeCandidate[]>;
  /** منتجات أخذها دمج سابق في هذا التشغيل (لا يُدمج فيها عرضان). */
  claimed: Set<string>;
}

export interface NewLink {
  providerId: string;
  providerSku: string;
  cost: number;
}

export type GroupPlan =
  | { kind: 'excluded'; reasons: ExcludeReason[] }
  | { kind: 'deleted'; productId: string }
  | { kind: 'existing'; productId: string; addLinks: NewLink[] }
  | { kind: 'merge'; productId: string; addLinks: NewLink[] }
  | {
    kind: 'create'; sku: string; category: string; offer: string; categoryName: string; name: string; region: string | null;
    cost: number; sell: number; fields: TopupField[]; links: Array<NewLink & { providerCost: number; priority: number }>;
  };

const linkKey = (providerId: string, sku: string) => `${providerId}|${sku}`;

/** الصالح من عروض المجموعة، الأرخص أولًا (عند التساوي Bulk Epin أولًا: ترتيب ثابت). */
export function eligibleOffers(rows: SnapshotOffer[]): SnapshotOffer[] {
  return rows
    .filter((r) => r.excludeReason === null && r.price !== null)
    .sort((a, b) => a.price! - b.price! || a.supplier.localeCompare(b.supplier));
}

/** مفاتيح الحقول الإلزامية عند كل عروض المجموعة الصالحة. */
const requiredKeysOf = (rows: SnapshotOffer[]) => [...new Set(rows.flatMap((r) => requiredFields(r.fields).map((f) => f.key)))];

/** تقطيع العرض للمطابقة باسم منتجنا (tokensMatch من «منتجات أرخص عند هذا المورّد»). */
export const offerTokensOf = (r: Pick<SnapshotOffer, 'categoryName' | 'name' | 'region'>) =>
  nameTokens(`${r.categoryName} ${r.name}`, r.region ? columnRegions(r.region) : [], 'offer');

/**
 * منتج GamesDrop هو العرض نفسه بثقة عالية: تطابق الأسماء (tokensMatch) لمنتج واحد فقط، وحقول لعبته تغطي حقول
 * العرض، وليس مربوطًا سلفًا بأحد المورّدين الجديدين، ولم يأخذه عرض آخر في هذا التشغيل.
 */
export function mergeTarget(rows: SnapshotOffer[], ctx: PlanContext, supplierIds: ReadonlySet<string>): string | null {
  const t = offerTokensOf(rows[0]);
  if (!t.numbers.length) return null;
  const keys = requiredKeysOf(rows);
  const hits = (ctx.candidates.get(t.numbers.join(' ')) ?? []).filter((c) => tokensMatch(c.tokens, t));
  if (hits.length !== 1) return null;
  const c = hits[0];
  if (ctx.claimed.has(c.id) || [...c.providers].some((p) => supplierIds.has(p))) return null;
  // حقول لعبته تملأ حقول العرض بالأدوار نفسها (معرّف الشخصية ليس معرّف اللاعب، وإن قبله الاسم البديل)
  if (!c.inputKeys.length || !bulkEpinFieldsCovered(keys, c.inputKeys) || !sameRoles(keys, c.inputKeys)) return null;
  return c.id;
}

/** روابط تُضاف لمنتج موجود: العروض الصالحة لمورّد ليس للمنتج رابط عنده، وعرضها غير مربوط بمنتج آخر. */
function missingLinks(productId: string, eligible: SnapshotOffer[], ctx: PlanContext): NewLink[] {
  const has = ctx.productProviders.get(productId) ?? new Set<string>();
  return eligible
    .filter((r) => !has.has(r.providerId) && !ctx.linked.has(linkKey(r.providerId, r.providerSku)))
    .map((r) => ({ providerId: r.providerId, providerSku: r.providerSku, cost: r.price! }));
}

/**
 * قرار مجموعة واحدة (عروض العرض نفسه عند المورّدين):
 * 1. عرض منها مربوط بمنتج ← ذلك المنتج (تُضاف روابط المورّد الآخر إن نقصت)؛
 * 2. رمز BF-TU موجود ← منتجه (محذوف = لا يُعاد أبدًا)؛
 * 3. منتج GamesDrop مطابق بثقة عالية ← تُضاف إليه الروابط دون تغيير سعره؛
 * 4. وإلا منتج جديد واحد بسعر أرخص تكلفة + 10%.
 * المجموعة بلا عرض صالح لا يُضاف لها شيء (ولا يُخفى شيء هنا: الاختفاء بعد قراءة كاملة فقط).
 */
export function planGroup(rows: SnapshotOffer[], ctx: PlanContext, supplierIds: ReadonlySet<string>): GroupPlan {
  const eligible = eligibleOffers(rows);
  const { category, offer } = rows[0];
  const linkedTo = rows.map((r) => ctx.linked.get(linkKey(r.providerId, r.providerSku))).find((x): x is string => !!x);
  const bf = ctx.bfSkus.get(topupSku(category, offer));
  if (linkedTo && ctx.deleted.has(linkedTo)) return { kind: 'deleted', productId: linkedTo };
  if (linkedTo) return { kind: 'existing', productId: linkedTo, addLinks: missingLinks(linkedTo, eligible, ctx) };
  if (bf) return bf.deleted ? { kind: 'deleted', productId: bf.id } : { kind: 'existing', productId: bf.id, addLinks: missingLinks(bf.id, eligible, ctx) };
  if (!eligible.length) return { kind: 'excluded', reasons: [...new Set(rows.map((r) => r.excludeReason).filter((x): x is ExcludeReason => !!x))] };

  const target = mergeTarget(eligible, ctx, supplierIds);
  if (target) {
    ctx.claimed.add(target);
    return { kind: 'merge', productId: target, addLinks: missingLinks(target, eligible, ctx) };
  }

  // الحقول من عرض Bulk Epin (يذكر الإلزام) وإلا FazerCards؛ عرض المورّد الآخر يُربط فقط إن غطّتها
  const primary = eligible.find((r) => r.supplier === 'bulkepin') ?? eligible[0];
  const keys = requiredFields(primary.fields).map((f) => f.key);
  const usable = eligible.filter((r) => {
    if (r === primary) return true;
    const other = requiredFields(r.fields).map((f) => f.key);
    return sameRoles(other, keys) && bulkEpinFieldsCovered(other, keys);
  });
  const cost = usable[0].price!;
  const sell = topupSell(cost);
  const links: Array<NewLink & { providerCost: number; priority: number }> = [];
  for (const r of usable) {
    if (ctx.linked.has(linkKey(r.providerId, r.providerSku))) continue;
    const cap = linkCap(r.price!, sell);
    if (cap === null) continue;
    links.push({ providerId: r.providerId, providerSku: r.providerSku, cost: r.price!, providerCost: cap, priority: links.length });
  }
  return {
    kind: 'create', sku: topupSku(category, offer), category, offer, categoryName: primary.categoryName, name: primary.name,
    region: primary.region, cost, sell, fields: primary.fields, links,
  };
}

// ─── الاختفاء والعودة ───

/** يُعتمد على قراءة المورّد في «اختفى» فقط إن اكتملت وعدّها ≥ 80% من آخر قراءة كاملة. */
export function goneAllowed(complete: boolean, previous: number | null, now: number): boolean {
  if (!complete || now <= 0) return false;
  return previous === null || now >= previous * COMPLETE_SHARE;
}

/** حالة رابط في اللقطة بعد هذه القراءة. */
export type LinkSeen = 'seen' | 'gone' | 'unknown';

export interface GoneLink {
  id: string;
  providerId: string;
  providerSku: string;
  isActive: boolean;
  /** seen: قُرئ الآن؛ gone: اختفى بعد قراءة كاملة يُعتمد عليها؛ unknown: لا حكم (قراءة ناقصة أو ليس من اللقطة). */
  seen: LinkSeen;
}

export interface GoneProduct {
  id: string;
  isActive: boolean;
  metadata: unknown;
  links: GoneLink[];
}

/** علامات «أوقفه نظام» (غيرها = أخفاه المالك): منتج مخفي بلا أي منها لا يُعلَّم ولا يُظهر. */
export const SYSTEM_STOP_FLAGS = [
  GONE_FLAG, 'lockedStop', 'priceJumpStop', 'autoFrozen', 'keyPaused', 'keyPruned', 'airtimeHeld', 'airtimeStopped', 'airtimeGone',
  'giftGone', 'trialOnly', 'gamesdropDraft',
] as const;

const obj = (m: unknown): Record<string, unknown> => (m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : {});
const has = (m: Record<string, unknown>, k: string) => m[k] !== undefined && m[k] !== null;

export interface GoneDecisions {
  /** روابط تُوقف (اختفى عرضها) وتُعلَّم في metadata.supplierLinkGone. */
  disable: Array<{ linkId: string; productId: string; providerId: string; providerSku: string }>;
  /** روابط أوقفناها نحن وعاد عرضها: تُعاد. */
  enable: Array<{ linkId: string; productId: string; providerId: string }>;
  /** منتجات بلا رابط مفعّل بعدها: تُخفى بعلامة supplierGone. */
  hide: string[];
  /** منتجات عاد لها رابط: تُرفع العلامة وتظهر إن لم يبقَ عليها إيقاف آخر. */
  show: string[];
  /** عادت روابطها لكن سعرها مجمّد بيد المالك: تبقى مخفية بعلامة «عاد» حتى يقرّر. */
  backLocked: string[];
}

/**
 * قرارات الاختفاء والعودة لمنتجات لها روابط في اللقطة (صافية؛ الكتابة محروسة بالصف الحالي في الخدمة):
 * - رابط مفعّل اختفى عرضه (بعد قراءة كاملة يُعتمد عليها) يُوقف ويُعلَّم؛
 * - رابط موقوف عاد عرضه يُعاد فقط إن كنّا نحن من أوقفه (العلامة) — ما أوقفه المالك يبقى موقوفًا؛
 * - منتج لم يبقَ له رابط مفعّل يُخفى بعلامة supplierGone، إلا ما أخفاه المالك (مخفي بلا علامة نظام، أو ownerHidden)؛
 * - منتج عليه supplierGone وعاد له رابط: يظهر، إلا ما أخفاه المالك أو جمّد سعره (يبقى بعلامة «عاد» ينتظره) أو
 *   أوقفته قفزة السعر أو إيقاف آخر (يبقى مخفيًا بعلامته تلك).
 */
export function goneDecisions(products: GoneProduct[]): GoneDecisions {
  const out: GoneDecisions = { disable: [], enable: [], hide: [], show: [], backLocked: [] };
  for (const p of products) {
    const m = obj(p.metadata);
    const ourGone = obj(m[LINK_GONE_KEY]);
    let active = 0;
    for (const l of p.links) {
      if (l.isActive && l.seen === 'gone') {
        out.disable.push({ linkId: l.id, productId: p.id, providerId: l.providerId, providerSku: l.providerSku });
      } else if (!l.isActive && l.seen === 'seen' && has(ourGone, l.providerId)) {
        out.enable.push({ linkId: l.id, productId: p.id, providerId: l.providerId });
        active++;
      } else if (l.isActive) {
        active++;
      }
    }
    const ownerHidden = has(m, 'ownerHidden') || (!p.isActive && !SYSTEM_STOP_FLAGS.some((k) => has(m, k)));
    if (ownerHidden) continue;
    if (active === 0 && !has(m, GONE_FLAG)) out.hide.push(p.id);
    else if (active > 0 && has(m, GONE_FLAG)) {
      if (has(m, 'priceLocked')) {
        if (!has(obj(m[GONE_FLAG]), 'returnedAt')) out.backLocked.push(p.id);
      } else {
        out.show.push(p.id);
      }
    }
  }
  return out;
}
