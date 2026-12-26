import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf,
} from 'class-validator';

/** Suppliers the owner can connect from the dashboard (each has an adapter). */
export const CONNECTABLE = ['gamesdrop', 'reloadly', 'bulkepin', 'fazercards'] as const;

/** المورّدون الذين يحتاجون مفتاحًا سريًا مع المعرّف (OAuth2 client credentials). */
export const NEEDS_SECRET: ReadonlySet<string> = new Set(['reloadly']);

export const SECRET_REQUIRED_MESSAGE = 'المفتاح السري (Client Secret) مطلوب لربط Reloadly.';

export class ConnectProviderDto {
  @ApiProperty({ enum: CONNECTABLE }) @IsIn(CONNECTABLE) code!: (typeof CONNECTABLE)[number];

  /** The shop token from the supplier's dashboard. Stored encrypted, never returned. */
  @ApiProperty() @IsString() @Length(8, 512) apiKey!: string;

  /** المفتاح السري (Reloadly: Client Secret). مطلوب لـReloadly، يُحفظ مشفّرًا ولا يُعاد أبدًا. */
  @ApiPropertyOptional()
  @ValidateIf((o: ConnectProviderDto) => NEEDS_SECRET.has(o.code) || o.apiSecret !== undefined)
  @IsString({ message: SECRET_REQUIRED_MESSAGE }) @Length(8, 512, { message: SECRET_REQUIRED_MESSAGE })
  apiSecret?: string;

  /** وضع التجربة عند المورّد (Reloadly sandbox): لا شحن حقيقي ولا مال حقيقي. */
  @ApiPropertyOptional() @IsOptional() @IsBoolean() sandbox?: boolean;

  @ApiPropertyOptional({ example: 'MR' })
  @IsOptional() @Matches(/^[A-Z]{2}$/) countryCode?: string;

  /** Stop automatic purchases for the day once this much (supplier currency) was spent. */
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1_000_000) dailyLimit?: number;

  /** Warn the owner when the supplier balance falls under this. */
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1_000_000) lowBalanceAlert?: number;
}

export class ProviderLimitsDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1_000_000) dailyLimit?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1_000_000) lowBalanceAlert?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CatalogQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) search?: string;
  @ApiPropertyOptional({ example: 'Top Up' }) @IsOptional() @IsString() @MaxLength(40) category?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) page?: number;
}

export class LinkProductDto {
  @ApiProperty() @IsUUID() productId!: string;
  /** معرّف العرض: GamesDrop offerGroupId، أو FazerCards `gc|tu|gk:<الفئة>:<العرض>` (لذلك حتى 200 حرف). */
  @ApiProperty({ description: "The supplier's offer id (GamesDrop offerGroupId, FazerCards gc|tu|gk:<category>:<offer>)" }) @IsString() @Length(1, 200) providerSku!: string;
  /** The most the shop pays the supplier per unit; purchases above it are refused. */
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0.0001) @Max(100_000) providerCost!: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) priority?: number;
}

export class AutoDeliveryDto {
  @ApiProperty() @IsBoolean() enabled!: boolean;
}

/** مفتاح علامة كما يحسبه المتجر: g-pubg أو gc-apple-us. */
const BRAND_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export class DraftBrandQueryDto {
  @ApiProperty({ example: 'g-pubg' }) @IsString() @Length(2, 60) @Matches(BRAND_KEY) brand!: string;
}

export class SaveGamesDropDraftsDto {
  @ApiProperty({ example: 'g-pubg' }) @IsString() @Length(2, 60) @Matches(BRAND_KEY) brand!: string;
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) fingerprint!: string;
}

export class ActivateAvailableDto {
  /** المنتجات المربوطة التي رآها المالك «جاهزة»: تُفحص من جديد ويُفعَّل ما بقي جاهزًا فقط. */
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsUUID('all', { each: true }) linkIds!: string[];
}

export class PriceWatchDto {
  /** الفحص اليومي لأسعار المورّد يعمل أم لا. */
  @ApiProperty() @IsBoolean() enabled!: boolean;
  /** أقل ربح مقبول (بالمئة من سعر المورّد): تحته يُرفع سعر البيع إلى 10% على الأقل، أو يُحذَّر المالك إن جمّد السعر. */
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) minMarginPercent!: number;
}
