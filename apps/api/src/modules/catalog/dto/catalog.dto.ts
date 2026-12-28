import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNumber, IsObject, IsOptional,
  IsPositive, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested, ValidationOptions, registerDecorator,
} from 'class-validator';
import { DeliveryMode, ProductType } from '@prisma/client';
import { PaginationDto } from '../../../common/dto/pagination.dto';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// ── Categories ──

export class CreateCategoryDto {
  @IsString() @Matches(SLUG, { message: 'slug must be kebab-case' }) slug!: string;
  @IsString() @Length(2, 80) nameAr!: string;
  @IsString() @Length(2, 80) nameEn!: string;
  @IsOptional() @IsString() iconUrl?: string;
  @IsOptional() @IsString() bannerUrl?: string;
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class UpdateCategoryDto extends CreateCategoryDto {}

// ── Games ──

/**
 * نمط يطبَّق على ما يكتبه الزبون: يجب أن يكون صالحًا، وبلا مكرِّر داخل مجموعة مكرَّرة مثل
 * `(a+)+` الذي قد يجمّد الخادم بإدخال طويل (ReDoS).
 */
export function isSafeRegex(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 200) return false;
  try {
    new RegExp(value);
  } catch {
    return false;
  }
  return !/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{?]/.test(value) && !/\\[1-9]/.test(value);
}
function IsSafeRegex(options?: ValidationOptions) {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: 'isSafeRegex',
      target: object.constructor,
      propertyName,
      options: { message: `${propertyName} must be a simple, valid pattern`, ...options },
      validator: { validate: isSafeRegex },
    });
}

export class GameInputFieldDto {
  @IsString() key!: string;
  @IsString() labelAr!: string;
  @IsString() labelEn!: string;
  @IsString() type!: string;
  @IsBoolean() required!: boolean;
  @IsOptional() @IsString() @MaxLength(200) @IsSafeRegex() regex?: string;
  @IsOptional() @IsBoolean() sensitive?: boolean;
}

export class CreateGameDto {
  @IsString() @Matches(SLUG) slug!: string;
  @IsString() @Length(2, 80) nameAr!: string;
  @IsString() @Length(2, 80) nameEn!: string;
  @IsUUID() categoryId!: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() coverUrl?: string;
  @IsOptional() @IsString() logoUrl?: string;
  @IsOptional() @IsString() publisher?: string;
  @IsOptional() @IsArray() @Type(() => GameInputFieldDto) inputSchema?: GameInputFieldDto[];
  @IsOptional() @IsBoolean() isFeatured?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() sortOrder?: number;
}
export class UpdateGameDto extends CreateGameDto {}

// ── Products ──

/** A fixed price in one currency, used instead of converting sellPrice. 0 would give the product away. */
export class ProductPriceDto {
  @IsString() @Length(3, 3) currencyCode!: string;
  @IsNumber({ maxDecimalPlaces: 4 }) @IsPositive() sellPrice!: number;
}

export class CreateProductDto {
  @IsString() @Length(3, 40) sku!: string;
  @IsEnum(ProductType) type!: ProductType;
  @IsEnum(DeliveryMode) delivery!: DeliveryMode;
  @IsString() @Length(2, 120) nameAr!: string;
  @IsString() @Length(2, 120) nameEn!: string;
  @IsUUID() categoryId!: string;
  @IsOptional() @IsUUID() gameId?: string;

  /** Always expressed in the platform base currency. */
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) costPrice!: number;
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) sellPrice!: number;

  /**
   * Fixed prices per currency. On update the list replaces them all: a currency
   * left out goes back to automatic (converted from sellPrice), [] clears every one.
   * Validated item by item; without it a stray field reached Prisma as a 500.
   */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ProductPriceDto)
  prices?: ProductPriceDto[];
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() imageUrl?: string;
  @IsOptional() @IsInt() @Min(0) stockQty?: number;
  @IsOptional() @IsInt() @Min(1) maxPerOrder?: number;
  /** The owner's own discount (whole percent), applied to every currency. null clears it. */
  @IsOptional() @IsInt() @Min(0) @Max(90) discountPercent?: number | null;
  @IsOptional() @IsObject() metadata?: Record<string, unknown>;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsBoolean() isFeatured?: boolean;
  /** «أسلّمه بنفسي»: orderable without a supplier or code stock (catalog/availability.ts). */
  @IsOptional() @IsBoolean() selfDelivery?: boolean;
  @IsOptional() @IsInt() sortOrder?: number;
}
/**
 * A product edit sends only what changed (the dashboard's quick edit toggles
 * one field); the service checks the result against the saved product.
 */
export class UpdateProductDto extends PartialType(CreateProductDto) {}

// ── Queries ──

export class QueryCatalogDto extends PaginationDto {
  @IsOptional() @IsUUID() categoryId?: string;
  /**
   * القسم برمزه (pc-keys)، وexcludeCategory: كل شيء إلا هذه الأقسام، برموز مفصولة بفواصل
   * (المتجر يحمّل الكتالوج دون مفاتيح ستيم وبطاقات الدول الأخرى).
   */
  @IsOptional() @IsString() @Matches(/^[a-z0-9-]{1,60}$/) category?: string;
  @IsOptional() @IsString() @Matches(/^[a-z0-9-]{1,60}(,[a-z0-9-]{1,60}){0,5}$/) excludeCategory?: string;
  /** علامة البطاقة (metadata.cardBrand.key) في قسم البطاقات: كل فئات أديداس ودولها مثلًا. */
  @IsOptional() @IsString() @Matches(/^[a-z0-9-]{1,80}$/) brand?: string;
  /** منطقة التفعيل (metadata.area.code): GLOBAL، EU، ROW، أو رمز دولة مثل AU. */
  @IsOptional() @IsString() @Matches(/^[A-Z0-9-]{2,30}$/) area?: string;
  /** رابط لعبة (slug): منتجات لعبة واحدة، لتظهر صفحتها قبل وصول الكتالوج كله. */
  @IsOptional() @IsString() @Matches(/^[a-z0-9-]{1,80}$/) game?: string;
  @IsOptional() @IsUUID() gameId?: string;
  @IsOptional() @IsEnum(ProductType) type?: ProductType;
  @IsOptional() @Type(() => Boolean) @IsBoolean() isActive?: boolean;
  @IsOptional() @Type(() => Boolean) @IsBoolean() isFeatured?: boolean;

  /** Currency the customer is shopping in; defaults to the base currency. */
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
}

/** فلاتر لوحة الإدارة وحدها. `status` نص لا قيمة منطقية: التحويل التلقائي يقرأ "false" على أنها true. */
export class AdminQueryProductsDto extends QueryCatalogDto {
  @IsOptional() @IsIn(['active', 'stopped', 'sold_out']) status?: 'active' | 'stopped' | 'sold_out';
  @IsOptional() @IsEnum(DeliveryMode) delivery?: DeliveryMode;
  /** معرّف مورّد مربوط بالمنتج، أو none: بلا أي ربط مفعّل. */
  @IsOptional() @Matches(/^(none|[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})$/) supplier?: string;
}

/** حجم صفحة عرض المتجر (view=store): ثابت، و`limit` المرسل يُتجاهل فيه فلا يُنوَّع به التخزين. */
export const STORE_PAGE_MAX = 1000;
/** آخر صفحة يقبلها عرض المتجر: 50 ألف منتج (الكتالوج اليوم 5,726 في 6 صفحات)، وسقف لتنويع المفاتيح. */
export const STORE_MAX_PAGE = 50;
/** أكبر صفحة للعرض الكامل، كما كانت قبل عرض المتجر (PaginationDto). */
export const FULL_PAGE_MAX = 100;
/**
 * الأقسام الكبيرة التي يستبعدها المتجر من كتالوجه، وحدها المقبولة في excludeCategory مع view=store
 * (تطابق KEYS_CATEGORY وINTL_CATEGORY وAIRTIME_CATEGORY في وحدات المورّدين؛ يثبته اختبار).
 */
export const STORE_EXCLUDABLE = ['intl-airtime', 'intl-cards', 'pc-keys'] as const;

/**
 * قائمة المنتجات العامة (GET /catalog/products). `view=store`: الحقول التي يقرؤها المتجر فقط، بصفحات من
 * STORE_PAGE_MAX مخزّنة قليلًا في الخادم، فيحمّل المتجر كتالوجه بطلبات قليلة. دون view يبقى العرض الكامل
 * بحد 100 كما كان (المتحكم يرفض أكثر منه)، فلا يتغيّر شيء على لوحة الإدارة وتطبيق الهاتف والمتاجر القديمة.
 * خادم أقدم لا يعرف view يرفض الطلب بـ 400، والمتجر يعود عندها إلى الطريقة القديمة.
 */
export class PublicProductsQueryDto extends QueryCatalogDto {
  // إعادة تعريف القيد تحل محل قيد PaginationDto (class-validator يُسقط القيود الموروثة للحقل نفسه)
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(STORE_PAGE_MAX)
  limit = 20;

  @IsOptional() @IsIn(['store']) view?: 'store';

  /** الدفعة التالية من القائمة العامة دون سقف الصفحات؛ لا تُقبل في view=store. */
  @IsOptional() @IsUUID() after?: string;

  /** اقتراحات الكتابة: بداية كلمة، لا حرف في وسط اسم غير متعلق. */
  @IsOptional() @IsIn(['prefix']) match?: 'prefix';
}

/**
 * كل حقل في PublicProductsQueryDto مصنّف لعرض المتجر (اختبار يفشل إن أُضيف حقل دون تصنيفه):
 * - STORE_VIEW_PARAMS: ما يرسله المتجر، وكلها في مفتاح التخزين (limit ثابت على STORE_PAGE_MAX).
 * - STORE_VIEW_IGNORED: بقيمة افتراضية ولا أثر لها على القائمة ولا على المفتاح.
 * - STORE_VIEW_REJECTED: شروط تُنوّع النتيجة، فتُرفض مع view=store (400) كي لا يتجاوز أحد التخزين بها.
 */
export const STORE_VIEW_PARAMS = ['view', 'currency', 'excludeCategory', 'page', 'limit'] as const;
export const STORE_VIEW_IGNORED = ['order'] as const;
export const STORE_VIEW_REJECTED = [
  'after', 'match', 'search', 'categoryId', 'category', 'brand', 'area', 'gameId', 'game', 'type', 'isActive', 'isFeatured',
] as const;

/** شروط عرض المتجر بعد التطبيع: ما يدخل مفتاح التخزين وحده. */
export interface StoreViewQuery {
  currency?: string;
  /** الأقسام المستبعدة مرتبة بلا تكرار (`intl-cards,pc-keys`)، أو undefined. */
  excludeCategory?: string;
  page: number;
  limit: number;
  skip: number;
}

/** يتحقق من طلب view=store ويطبّعه، أو يعيد سبب الرفض (400). */
export function storeViewQuery(q: PublicProductsQueryDto): StoreViewQuery | { error: string } {
  const record = q as unknown as Record<string, unknown>;
  for (const k of STORE_VIEW_REJECTED) {
    if (record[k] !== undefined) return { error: `${k} is not allowed with view=store` };
  }
  if (q.page > STORE_MAX_PAGE) return { error: `page must not be greater than ${STORE_MAX_PAGE} with view=store` };
  let excludeCategory: string | undefined;
  if (q.excludeCategory !== undefined) {
    const slugs = [...new Set(q.excludeCategory.split(','))].sort();
    const unknown = slugs.find((s) => !(STORE_EXCLUDABLE as readonly string[]).includes(s));
    if (unknown) return { error: `excludeCategory accepts only ${STORE_EXCLUDABLE.join(', ')} with view=store` };
    excludeCategory = slugs.join(',');
  }
  return {
    currency: q.currency,
    excludeCategory,
    page: q.page,
    limit: STORE_PAGE_MAX,
    skip: (q.page - 1) * STORE_PAGE_MAX,
  };
}

export class AddCodesDto {
  /** One code per entry (the dashboard splits a pasted list by line). */
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000)
  @IsString({ each: true }) @Length(1, 500, { each: true })
  codes!: string[];

  @IsOptional() @IsString() @Length(0, 60) batchRef?: string;
  @IsOptional() @IsDateString() expiresAt?: string;
}

/** هامش الربح لهذا المنتج (طلب المالك، 19 ديسمبر 2026): null = الهامش الافتراضي (10%) أو قاعدة المورّد المعتادة. */
export class ProductMarginDto {
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(500) marginPercent!: number | null;
}

/** زر «تجميد سعر البيع» في صفحة المنتج. */
export class PriceLockDto {
  @IsBoolean() locked!: boolean;
}
