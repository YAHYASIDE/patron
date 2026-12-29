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
import { followDecision, hasMetaKey, lowestSellUsd, marginOf, PRICE_EPS, priceLockOf, type FixedPrice, type FollowContext, type FollowDecision } from './price-follow';
import { regionAr, supplierBrand, supplierNames, type SupplierBrand } from '../../bootstrap/supplier-names';
import { EXCLUDED } from './catalog-import';
import { CONSENT_KEY, fieldsFit, synonymGroup, type SchemaField, type TopupField } from './adapters/topup-fields';
import { columnRegions, nameTokens, tokensMatch, type NameTokens } from './supplier-match';

/** ملخص آخر تشغيل (system_settings). */
export const TOPUPS_KEY = 'supplier.topups_import';
/** قفل التشغيل (صف في system_settings، لا يدخل النسخة الاحتياطية). */
export const TOPUPS_LOCK_KEY = 'supplier.topups_import.lock';
/**
 * علامة «تشغيل بدأ ولم ينتهِ»: تُكتب أول التشغيل وتُحذف آخره. إن بقيت (أُعيد تشغيل الخادم أثناء الاستيراد)
 * يستأنفه فحص كل 10 دقائق تلقائيًا. لا تدخل النسخة الاحتياطية.
 */
export const TOPUPS_PENDING_KEY = 'supplier.topups_import.pending';
/** بادئة رموز المنتجات التي يُنشئها الاستيراد: BF-TU-<بصمة الفئة:العرض>. */
export const TOPUP_SKU_PREFIX = 'BF-TU-';
/** علامة المنتج المُنشأ هنا في metadata. */
export const TOPUP_META = 'supplierTopup';
/** المنتج أُخفي لأن كل روابطه اختفت عند المورّدين. */
export const GONE_FLAG = 'supplierGone';
/** روابط أوقفناها لأن عرضها اختفى: metadata.supplierLinkGone[<providerId>] = { at, sku }. لا يُعاد غيرها. */
export const LINK_GONE_KEY = 'supplierLinkGone';
/**
 * أقل تكلفة تُستورد (بالدولار). لا سقف أعلى (قرار المالك، 19 ديسمبر 2026): حواجز الشراء تبقى كما هي
 * (purchaseCap، فحص المورّد قبل الدفع، ونصف الرصيد في وضع التجربة).
 */
export const MIN_COST = 0.1;
/** قراءة كاملة يُعتمد عليها في «اختفى»: عدد عروضها ≥ 80% من آخر قراءة كاملة للمورّد نفسه. */
export const COMPLETE_SHARE = 0.8;
/** نطاق فرق السعر بين المورّدين لعرض واحد: خارجه لا يُعدّان العرض نفسه وإن تطابق المعرّف. */
export const SAME_OFFER_PRICE_RATIO: readonly [number, number] = [0.8, 1.25];
/** روابط حذفها المالك بيده: metadata.supplierUnlinked[<providerId>] = { at, sku }. لا يعيدها الاستيراد. */
export const UNLINKED_KEY = 'supplierUnlinked';

export type TopupSupplier = 'bulkepin' | 'fazercards';
export const TOPUP_SUPPLIERS: readonly TopupSupplier[] = ['bulkepin', 'fazercards'];

/** أسباب عدم الإضافة (عددها يظهر للمالك في البطاقة). */
export const EXCLUDE_REASONS = {
  mauritania: 'رصيد أو مشغّل موريتاني (لا يُلمس)',
  excluded_word: 'كلمة مستبعدة (بالغين، دفع، عملات رقمية)',
  manual: 'تسليم يدوي عند المورّد',
  free_range: 'مبلغ حر يختاره المشتري',
  unrepresentable_field: 'حقل لا يمكن عرضه للزبون (قائمة اختيار بلا خيارات)',
  out_of_stock: 'غير متوفر',
  too_cheap: 'سعره 0.10$ أو أقل',
} as const;
export type ExcludeReason = keyof typeof EXCLUDE_REASONS;
/** أسباب تمنع البيع نهائيًا: رابط موجود بعرض صار كذلك يُوقف ولا يُعاد. */
export const BLOCKING_REASONS: ReadonlySet<ExcludeReason> = new Set(['mauritania', 'excluded_word', 'manual', 'free_range']);

// ─── المعرّفات ───

/** مفتاح المجموعة: الفئة والعرض مرمّزان (لا نقطتان داخل جزء). */
export const groupKeyOf = (category: string, offer: string) => `bf:tu:${encodeURIComponent(category)}:${encodeURIComponent(offer)}`;

/**
 * رمز منتج المجموعة: ثابت لكل (فئة، عرض)، فلا يُنشأ المنتج مرتين ولو حُذف. `variant`: عرض FazerCards الذي لا
 * يشبه نظيره عند Bulk Epin (اسم أو سعر مختلف) يُعامل مجموعة مستقلة.
 */
export function topupSku(category: string, offer: string, variant?: string): string {
  return TOPUP_SKU_PREFIX + createHash('sha1').update(`${category}:${offer}${variant ? `#${variant}` : ''}`).digest('hex').slice(0, 10).toUpperCase();
}

// ─── الحقول ───

/** بيانات دخول الحساب: تُقبل (قرار المالك) لكنها حساسة ومشفّرة وتحتاج موافقة الزبون. */
const PASSWORD = /pass|pwd|secret|security_?code|pin|2fa|two_?factor|otp|backup_?code|auth_?code|verification_?code|cvv|token/i;
const EMAIL = /e-?mail/i;
const LOGIN = /login|credential/i;
const SELECT_TYPES = /select|dropdown|list|choice|radio|enum/i;

export const requiredFields = (fields: TopupField[]) => fields.filter((f) => f.required);
const isPasswordField = (f: Pick<TopupField, 'key' | 'label' | 'type'>) => PASSWORD.test(f.key) || /password/i.test(f.type ?? '') || PASSWORD.test(f.label ?? '');
const isEmailField = (f: Pick<TopupField, 'key' | 'label' | 'type'>) => EMAIL.test(f.key) || /email/i.test(f.type ?? '');
/** العرض يطلب بيانات دخول الحساب (بريد أو كلمة سر). */
export const needsLogin = (fields: TopupField[]) => fields.some((f) => isPasswordField(f) || isEmailField(f) || LOGIN.test(f.key));

/** سبب استبعاد الحقول، أو null إن أمكن عرضها كلها للزبون (أي حقل يذكره المورّد يُقبل). */
export function fieldsProblem(fields: TopupField[]): ExcludeReason | null {
  const login = needsLogin(requiredFields(fields));
  for (const f of requiredFields(fields)) {
    // مع بيانات الدخول لا يُقبل إلا ما نعرفه: حقل حساس، أو معرّف (…_id)، أو مفتاح معروف؛ غيره قد يكون سرًا بلا اسم
    if (login && !isPasswordField(f) && !isEmailField(f) && !LOGIN.test(f.key) && !LABELS[f.key] && !/_id$/.test(f.key)) return 'unrepresentable_field';
    if (!/^[A-Za-z0-9_.-]{1,60}$/.test(f.key) || f.key === CONSENT_KEY) return 'unrepresentable_field';
    // قائمة اختيار بلا خيارات: لا نعرف ما يُقبل
    if (SELECT_TYPES.test(f.type ?? '') && !f.options?.length) return 'unrepresentable_field';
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
  return null;
}

// ─── حقول اللعبة ───

export interface GameInput {
  key: string;
  labelAr: string;
  labelEn: string;
  type: 'text' | 'select' | 'email' | 'password' | 'consent';
  required: true;
  sensitive: boolean;
  regex?: string;
  options?: Array<{ value: string; labelAr: string; labelEn: string }>;
  helpAr?: string;
  helpFr?: string;
  helpEn?: string;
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
  likee_id: ['معرّف لايكي (Likee ID)', 'Likee ID'],
  imo_id: ['معرّف إيمو (imo ID)', 'imo ID'],
  tiktok_user_id: ['معرّف تيك توك', 'TikTok user ID'],
  username: ['اسم المستخدم', 'Username'],
  nickname: ['الاسم داخل اللعبة', 'Nickname'],
  character_name: ['اسم الشخصية', 'Character name'],
  role_name: ['اسم الشخصية', 'Role name'],
  server: ['الخادم', 'Server'],
  server_id: ['رقم الخادم (Server ID)', 'Server ID'],
  server_region: ['منطقة الخادم', 'Server region'],
  region: ['المنطقة', 'Region'],
  platform: ['المنصة', 'Platform'],
  zone_id: ['رقم المنطقة (Zone ID)', 'Zone ID'],
  zone: ['المنطقة (Zone)', 'Zone'],
  gameServerId: ['رقم الخادم', 'Server ID'],
  role_id: ['معرّف الشخصية (Role ID)', 'Role ID'],
  character_id: ['معرّف الشخصية (Character ID)', 'Character ID'],
  riot_id: ['معرّف Riot (الاسم#الرمز)', 'Riot ID (name#tag)'],
  email: ['البريد الإلكتروني للحساب', 'Account email'],
  password: ['كلمة مرور الحساب', 'Account password'],
};
const ID_REGEX = '^[A-Za-z0-9._@#:-]{2,64}$';
const SERVER_REGEX = '^[A-Za-z0-9 ._()-]{1,40}$';
const RIOT_REGEX = '^.{2,40}#[A-Za-z0-9]{2,8}$';
/** حقل حر: أي نص معقول في سطر واحد. */
const FREE_REGEX = '^[^\\n\\r]{1,120}$';
const EMAIL_REGEX = '^[^\\s@]{1,64}@[^\\s@]{1,190}\\.[^\\s@]{2,24}$';

/** تحذير بيانات الدخول (طلب المالك): يظهر قبل الشراء مع خانة الموافقة. */
export const LOGIN_WARNING = {
  ar: 'هذا الشحن يتطلب بيانات دخول حسابك. ننصح بتغيير كلمة المرور بعد استلام الشحن.',
  fr: 'Cette recharge nécessite les identifiants de votre compte. Nous vous conseillons de changer votre mot de passe après réception.',
  en: 'This top-up needs your account login details. We advise changing your password after you receive it.',
};

/** حقل الموافقة الإلزامي (القيمة «yes» وحدها مقبولة في عرض السعر: validateInputs). لا يُرسل إلى المورّد. */
export const CONSENT_FIELD: GameInput = {
  key: CONSENT_KEY, labelAr: 'أوافق على إرسال بيانات دخول حسابي لإتمام الشحن', labelEn: 'I agree to share my account login to complete the top-up',
  type: 'consent', required: true, sensitive: false,
  options: [{ value: 'yes', labelAr: 'أوافق', labelEn: 'I agree' }],
  helpAr: LOGIN_WARNING.ar, helpFr: LOGIN_WARNING.fr, helpEn: LOGIN_WARNING.en,
};

const isZoneKey = (k: string) => /server|zone/i.test(k);
/** أطوال قصوى لما يكتبه المورّد ويظهر للزبون. */
const LABEL_MAX = 80;
const OPTION_LABEL_MAX = 60;
const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trim()}…` : s);

/**
 * حقول لعبة المتجر من حقول المورّد الإلزامية، بمفاتيحه نفسها (أي حقل يذكره): خياراته ← اختيار، البريد وكلمة
 * السر حساسان (يُشفّران عند الحفظ ولا يُعرضان)، ومعهما خانة موافقة إلزامية. الاسم العربي للمفاتيح المعروفة،
 * وإلا اسم المورّد.
 */
export function inputSchemaOf(fields: TopupField[]): GameInput[] {
  const out: GameInput[] = requiredFields(fields).map((f) => {
    const own = cap(f.label ?? f.key, LABEL_MAX);
    const [labelAr, labelEn] = LABELS[f.key] ?? [own, own];
    const secret = isPasswordField(f) || isEmailField(f) || LOGIN.test(f.key);
    if (f.options?.length) {
      // قائمة خيارات لحقل حساس تبقى حساسة (تُشفّر ولا تُعرض)
      return {
        key: f.key, labelAr, labelEn, type: 'select', required: true, sensitive: secret,
        options: f.options.map((o) => {
          const label = cap(o.label ?? o.value, OPTION_LABEL_MAX);
          return { value: o.value, labelAr: label, labelEn: label };
        }),
      };
    }
    if (isPasswordField(f)) {
      return { key: f.key, labelAr: LABELS.password[0], labelEn: LABELS.password[1], type: 'password', required: true, sensitive: true, regex: '^.{1,128}$' };
    }
    if (isEmailField(f)) {
      return { key: f.key, labelAr: LABELS.email[0], labelEn: LABELS.email[1], type: 'email', required: true, sensitive: true, regex: EMAIL_REGEX };
    }
    const known = f.key === 'riot_id' ? RIOT_REGEX : synonymGroup(f.key) === 'zone' || isZoneKey(f.key) ? SERVER_REGEX
      : synonymGroup(f.key) === 'account' || /_id$/.test(f.key) ? ID_REGEX : f.key === 'username' ? '^@?[A-Za-z0-9._-]{2,40}$' : FREE_REGEX;
    return { key: f.key, labelAr, labelEn, type: 'text', required: true, sensitive: LOGIN.test(f.key), regex: known };
  });
  if (needsLogin(requiredFields(fields))) out.push(CONSENT_FIELD);
  return out;
}

type SchemaLike = Array<{ key?: unknown; required?: unknown; options?: unknown; sensitive?: unknown }>;

/**
 * توقيع حقول اللعبة: مفاتيح الحقول الإلزامية بأعيانها مع خياراتها (لا دمج أدوار: مراجعة المال). لعبة تُستعمل
 * لعرض فقط إن كان توقيع حقولها هو توقيع حقول العرض تمامًا، وإلا تنقسم الفئة إلى لعبة أخرى.
 */
export function schemaSignature(schema: unknown): string {
  if (!Array.isArray(schema)) return '';
  const parts = (schema as SchemaLike).flatMap((f) => {
    if (!f || typeof f.key !== 'string' || f.required === false) return [];
    const opts = Array.isArray(f.options)
      ? (f.options as Array<{ value?: unknown }>).map((o) => String(o?.value ?? '')).sort().join('|')
      : '';
    // الحساسية جزء من التوقيع: لعبة موجودة بالحقل نفسه غير حساس لا تُستعمل لعرض يطلب بيانات دخول
    return [`${f.key}${f.sensitive === true ? '!' : ''}${opts ? `[${opts}]` : ''}`];
  });
  return parts.sort().join(',');
}

/** حقول لعبة (inputSchema) كما يقرؤها فحص التطابق. */
export function schemaFields(schema: unknown): SchemaField[] {
  if (!Array.isArray(schema)) return [];
  return (schema as SchemaLike).flatMap((f) => {
    if (!f || typeof f.key !== 'string') return [];
    const options = Array.isArray(f.options) ? (f.options as Array<{ value?: unknown }>).map((o) => ({ value: String(o?.value ?? '') })) : undefined;
    return [{ key: f.key, required: f.required !== false, ...(options && { options }) }];
  });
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
  // القوسان يُنزعان فقط إذا أحاطا بالبقية كلها: «Activision (IN)» تبقى كما هي (كان قوسها الأخير يسقط)
  const enclosed = /^[([][^()[\]]*[)\]]$/.test(rest);
  const inner = enclosed ? rest.slice(1, -1).trim() : rest;
  const restAr = regionAr(inner) ?? inner;
  const wrapped = enclosed ? `(${restAr})` : restAr;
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
  /** عرض FazerCards فُصل عن نظيره لأنه لا يشبهه (splitGroup). */
  variant?: string;
}

/** منتج نبيعه اليوم عبر GamesDrop (شحن مباشر) قد يكون هو العرض نفسه. */
export interface MergeCandidate {
  id: string;
  tokens: NameTokens;
  /** حقول لعبته. */
  schema: SchemaField[];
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
  /** المنتج ← حقول لعبته (كل رابط يُضاف يجب أن تملأ حقوله بالقيمة الصحيحة). */
  productSchemas: ReadonlyMap<string, SchemaField[]>;
  /** المنتج ← المورّدون الذين حذف المالك ربطه بهم (لا يُعاد أبدًا). */
  unlinked: ReadonlyMap<string, ReadonlySet<string>>;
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

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * حارس قبل الجمع: المعرّف نفسه عند المورّدين لا يكفي. العرضان واحد فقط إن تطابق اسم الفئة واسم العرض (بعد
 * التوحيد) وكانت نسبة السعرين بين 0.8 و1.25؛ وإلا يُفصل عرض FazerCards مجموعةً مستقلة (variant).
 */
export function splitGroup(rows: SnapshotOffer[]): SnapshotOffer[][] {
  const be = rows.find((r) => r.supplier === 'bulkepin');
  const fz = rows.find((r) => r.supplier === 'fazercards');
  if (!be || !fz) return [rows];
  const [lo, hi] = SAME_OFFER_PRICE_RATIO;
  const ratio = be.price && fz.price ? fz.price / be.price : 1;
  const same = norm(be.categoryName) === norm(fz.categoryName) && norm(be.name) === norm(fz.name) && ratio >= lo && ratio <= hi;
  return same ? [rows] : [[be], [{ ...fz, variant: 'fazercards' }]];
}

/** الصالح من عروض المجموعة، الأرخص أولًا (عند التساوي Bulk Epin أولًا: ترتيب ثابت). */
export function eligibleOffers(rows: SnapshotOffer[]): SnapshotOffer[] {
  return rows
    .filter((r) => r.excludeReason === null && r.price !== null)
    .sort((a, b) => a.price! - b.price! || a.supplier.localeCompare(b.supplier));
}

/** تقطيع العرض للمطابقة باسم منتجنا (tokensMatch من «منتجات أرخص عند هذا المورّد»). */
export const offerTokensOf = (r: Pick<SnapshotOffer, 'categoryName' | 'name' | 'region'>) =>
  nameTokens(`${r.categoryName} ${r.name}`, r.region ? columnRegions(r.region) : [], 'offer');

/** يصلح الرابط لمنتج بحقول لعبته هذه: كل حقل إلزامي عند المورّد يُملأ بمفتاحه أو بمرادف حقيقي، والخيارات متطابقة. */
export const offerFits = (r: SnapshotOffer, schema: SchemaField[]) => fieldsFit(r.fields, schema);

/**
 * منتج GamesDrop هو العرض نفسه بثقة عالية: تطابق الأسماء (tokensMatch) لمنتج واحد فقط، وحقول لعبته تملأ حقول
 * العرض الأرخص بالقيمة الصحيحة (fieldsFit)، وليس مربوطًا سلفًا بأحد المورّدين الجديدين، ولم يأخذه عرض آخر.
 */
export function mergeTarget(rows: SnapshotOffer[], ctx: PlanContext, supplierIds: ReadonlySet<string>): string | null {
  const t = offerTokensOf(rows[0]);
  if (!t.numbers.length) return null;
  const hits = (ctx.candidates.get(t.numbers.join(' ')) ?? []).filter((c) => tokensMatch(c.tokens, t));
  if (hits.length !== 1) return null;
  const c = hits[0];
  if (ctx.claimed.has(c.id) || [...c.providers].some((p) => supplierIds.has(p))) return null;
  if (!c.schema.length || !offerFits(rows[0], c.schema)) return null;
  return c.id;
}

/**
 * روابط تُضاف لمنتج موجود: العروض الصالحة لمورّد ليس للمنتج رابط عنده ولم يحذفه المالك، وعرضها غير مربوط
 * بمنتج آخر، وحقول لعبة المنتج تملأ حقوله بالقيمة الصحيحة.
 */
function missingLinks(productId: string, eligible: SnapshotOffer[], ctx: PlanContext): NewLink[] {
  const has = ctx.productProviders.get(productId) ?? new Set<string>();
  const removed = ctx.unlinked.get(productId) ?? new Set<string>();
  const schema = ctx.productSchemas.get(productId) ?? [];
  return eligible
    .filter((r) => !has.has(r.providerId) && !removed.has(r.providerId) && !ctx.linked.has(linkKey(r.providerId, r.providerSku)))
    .filter((r) => offerFits(r, schema))
    .map((r) => ({ providerId: r.providerId, providerSku: r.providerSku, cost: r.price! }));
}

/**
 * قرار مجموعة واحدة (عروض العرض نفسه عند المورّدين، بعد splitGroup):
 * 1. عرض منها مربوط بمنتج ← ذلك المنتج (تُضاف روابط المورّد الآخر إن نقصت وصلحت حقوله)؛
 * 2. رمز BF-TU موجود ← منتجه (محذوف = لا يُعاد أبدًا)؛
 * 3. منتج GamesDrop مطابق بثقة عالية ← تُضاف إليه الروابط دون تغيير سعره (ولا يُنشأ بديل إن حذف المالك روابطه)؛
 * 4. وإلا منتج جديد واحد بسعر أرخص تكلفة + 10%، وحقول لعبته من العرض الأرخص.
 */
export function planGroup(rows: SnapshotOffer[], ctx: PlanContext, supplierIds: ReadonlySet<string>): GroupPlan {
  const eligible = eligibleOffers(rows);
  const { category, offer, variant } = rows[0];
  const sku = topupSku(category, offer, variant);
  const linkedTo = rows.map((r) => ctx.linked.get(linkKey(r.providerId, r.providerSku))).find((x): x is string => !!x);
  const bf = ctx.bfSkus.get(sku);
  if (linkedTo && ctx.deleted.has(linkedTo)) return { kind: 'deleted', productId: linkedTo };
  if (linkedTo) return { kind: 'existing', productId: linkedTo, addLinks: missingLinks(linkedTo, eligible, ctx) };
  if (bf) return bf.deleted ? { kind: 'deleted', productId: bf.id } : { kind: 'existing', productId: bf.id, addLinks: missingLinks(bf.id, eligible, ctx) };
  if (!eligible.length) return { kind: 'excluded', reasons: [...new Set(rows.map((r) => r.excludeReason).filter((x): x is ExcludeReason => !!x))] };

  const target = mergeTarget(eligible, ctx, supplierIds);
  if (target) {
    ctx.claimed.add(target);
    // روابط حذفها المالك من هذا المنتج لا تعود، ولا يُنشأ منتج بديل عنها
    return { kind: ctx.unlinked.get(target)?.size ? 'existing' : 'merge', productId: target, addLinks: missingLinks(target, eligible, ctx) };
  }

  // حقول اللعبة من العرض الذي يعطي قوائم الخيارات (الخادم من قائمة أسلم من نص يكتبه الزبون)، ثم الأرخص؛ عرض
  // المورّد الآخر يُربط فقط إن ملأتها حقوله بالقيمة الصحيحة. السعر من أرخص ما رُبط
  const withOptions = (r: SnapshotOffer) => requiredFields(r.fields).filter((f) => f.options?.length).length;
  const primary = [...eligible].sort((a, b) => withOptions(b) - withOptions(a) || a.price! - b.price!)[0];
  const schema = schemaFields(inputSchemaOf(primary.fields));
  const usable = eligible.filter((r) => r === primary || offerFits(r, schema));
  const cost = Math.min(...usable.map((r) => r.price!));
  const sell = topupSell(cost);
  const links: Array<NewLink & { providerCost: number; priority: number }> = [];
  for (const r of usable) {
    if (ctx.linked.has(linkKey(r.providerId, r.providerSku))) continue;
    const cap = linkCap(r.price!, sell);
    if (cap === null) continue;
    links.push({ providerId: r.providerId, providerSku: r.providerSku, cost: r.price!, providerCost: cap, priority: links.length });
  }
  return {
    kind: 'create', sku, category, offer, categoryName: primary.categoryName, name: primary.name,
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
export type LinkSeen = 'seen' | 'gone' | 'unknown' | 'blocked';

export interface GoneLink {
  id: string;
  providerId: string;
  providerSku: string;
  isActive: boolean;
  /**
   * seen: قُرئ الآن؛ gone: اختفى بعد قراءة كاملة يُعتمد عليها؛ unknown: لا حكم (قراءة ناقصة أو ليس من اللقطة)؛
   * blocked: قُرئ الآن لكنه صار ممنوعًا (يدوي، مبلغ حر، موريتانيا، كلمة مستبعدة).
   */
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
  'giftGone', 'trialOnly', 'gamesdropDraft', 'supplierCapStop',
] as const;

const obj = (m: unknown): Record<string, unknown> => (m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : {});
const has = (m: Record<string, unknown>, k: string) => m[k] !== undefined && m[k] !== null;

export interface GoneDecisions {
  /** روابط تُوقف (اختفى عرضها) وتُعلَّم في metadata.supplierLinkGone. */
  disable: Array<{ linkId: string; productId: string; providerId: string; providerSku: string }>;
  /** روابط صار عرضها ممنوعًا: تُوقف بلا علامة «اختفى» فلا تُعاد أبدًا. */
  block: Array<{ linkId: string; productId: string; providerId: string }>;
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
 * - رابط صار عرضه ممنوعًا يُوقف ولا يُعاد؛
 * - منتج لم يبقَ له رابط مفعّل يُخفى بعلامة supplierGone، إلا ما أخفاه المالك (مخفي بلا علامة نظام، أو ownerHidden)؛
 * - منتج عليه supplierGone وعاد له رابط: يظهر، إلا ما أخفاه المالك أو جمّد سعره (يبقى بعلامة «عاد» ينتظره) أو
 *   أوقفته قفزة السعر أو إيقاف آخر (يبقى مخفيًا بعلامته تلك).
 */
export function goneDecisions(products: GoneProduct[]): GoneDecisions {
  const out: GoneDecisions = { disable: [], block: [], enable: [], hide: [], show: [], backLocked: [] };
  for (const p of products) {
    const m = obj(p.metadata);
    const ourGone = obj(m[LINK_GONE_KEY]);
    let active = 0;
    for (const l of p.links) {
      if (l.seen === 'blocked') {
        if (l.isActive) out.block.push({ linkId: l.id, productId: p.id, providerId: l.providerId });
      } else if (l.isActive && l.seen === 'gone') {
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

// ─── متابعة الأسعار ───

export interface FollowLink {
  id: string;
  providerId: string;
  providerSku: string;
  providerCost: number;
  isActive: boolean;
}

export interface FollowInput {
  id: string;
  sku: string;
  sellPrice: number;
  costPrice: number | null;
  discountPercent: number | null;
  metadata: unknown;
  fixed: FixedPrice[];
  links: FollowLink[];
}

/** ما قرأته هذه القراءة عن عرض رابط: متوفر بسعره، أو غير متوفر (غياب مؤكد). غيابه من الخريطة = لم يُقرأ. */
export type ReadOffer = { inStock: boolean; price: number | null };

export type FollowPlan =
  | { kind: 'skip'; reason: 'no_links' | 'unread' | 'none_in_stock' }
  | { kind: 'caps'; limits: Array<{ linkId: string; providerCost: number }> }
  | { kind: 'follow'; cost: number; decision: FollowDecision; limits: Array<{ linkId: string; providerCost: number }> };

/**
 * قرار سعر منتج واحد من القراءة الحالية (مراجعة المال): منتجنا (BF-TU) يُتابع فقط إن قُرئت هذه المرة كل روابطه
 * المفعّلة عند المورّدين (متوفر أو غير متوفر = حكم؛ لم يُقرأ = لا قرار، كـ unknown في فحص الأسعار)، فلا تصير تكلفة
 * المورّد الأغلى تكلفته لأن فئة الأرخص لم تُقرأ. التكلفة = أرخص المتوفر. منتج GamesDrop المدموج: حدّ شراء روابطه
 * المقروءة يُرفع فقط، وسعره لا يُلمس. حدّ الشراء لا يُرفع إلا تحت سعر البيع (بعد القرار).
 */
export function followPlan(p: FollowInput, read: ReadonlyMap<string, ReadOffer>, supplierIds: ReadonlySet<string>, ctx: FollowContext): FollowPlan {
  const ours = p.links.filter((l) => l.isActive && supplierIds.has(l.providerId));
  if (!ours.length) return { kind: 'skip', reason: 'no_links' };
  const ours_ = p.sku.startsWith(TOPUP_SKU_PREFIX);
  if (ours_ && ours.some((l) => !read.has(linkKey(l.providerId, l.providerSku)))) return { kind: 'skip', reason: 'unread' };
  const priced = ours.flatMap((l) => {
    const r = read.get(linkKey(l.providerId, l.providerSku));
    return r && r.inStock && r.price !== null && r.price > 0 ? [{ link: l, price: r.price }] : [];
  });
  if (!priced.length) return { kind: 'skip', reason: 'none_in_stock' };
  const limitsUnder = (sellUsd: number) => priced.flatMap(({ link, price }) => {
    if (price >= sellUsd) return [];
    const next = maxCost(price, sellUsd);
    return next > link.providerCost + PRICE_EPS ? [{ linkId: link.id, providerCost: next }] : [];
  });
  const sellNow = lowestSellUsd({ sellPrice: p.sellPrice, discountPercent: p.discountPercent, fixed: p.fixed }, ctx.rates);
  if (!ours_) return { kind: 'caps', limits: limitsUnder(sellNow) };
  const cost = Math.min(...priced.map((x) => x.price));
  const decision = followDecision({
    sellPrice: p.sellPrice, discountPercent: p.discountPercent, fixed: p.fixed, lastCost: p.costPrice,
    providerCost: Math.max(...ours.map((l) => l.providerCost)), locked: !!priceLockOf(p.metadata),
    lockedStop: hasMetaKey(p.metadata, 'lockedStop'), oldFreeze: false,
    // هامش المالك لهذا المنتج (افتراضيًا 10%: سعر الإضافة الأول = التكلفة + 10%)
    marginPercent: marginOf(p.metadata),
  }, cost, ctx);
  const limits = decision.action === 'raise' ? limitsUnder(decision.sellUsdAfter)
    : decision.action === 'stop' || decision.action === 'jump_stop' ? [] : limitsUnder(decision.sellUsdBefore);
  return { kind: 'follow', cost, decision, limits };
}
