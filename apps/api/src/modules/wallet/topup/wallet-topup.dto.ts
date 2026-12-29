import { Transform, Type } from 'class-transformer';
import {
  IsBoolean, IsEnum, IsInt, IsObject, IsOptional, IsString, Length, Matches, Max, Min,
} from 'class-validator';
import { WalletTopupStatus } from '@prisma/client';

/** المبلغ يصل نصًا ("500.5")؛ الرقم يُقبل ويُحوَّل إلى نص. */
const asString = ({ value }: { value: unknown }) => (typeof value === 'number' ? String(value) : value);
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

const AMOUNT_RE = /^\d{1,10}(\.\d{1,4})?$/;

export class CreateTopupDto {
  @Transform(upper) @IsString() @Matches(/^[A-Z]{3}$/) currency!: string;

  /** المبلغ المطلوب شحنه، بعملة الطلب. */
  @Transform(asString) @IsString() @Matches(AMOUNT_RE, { message: 'amount must be a positive number' })
  amount!: string;

  /** معرّف أحد حسابات التحويل المفعّلة (GET /wallet/topups/options). */
  @Transform(trim) @IsString() @Length(1, 64) accountKey!: string;
}

export class SubmitTopupDto {
  /** الرقم أو الحساب الذي حُوّل منه المبلغ. */
  @Transform(trim) @IsString() @Length(4, 120) payerPhone!: string;
  @IsOptional() @Transform(trim) @IsString() @Length(0, 100) reference?: string;
}

export class TopupListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
}

export class AdminTopupQueryDto {
  @IsOptional() @IsEnum(WalletTopupStatus) status?: WalletTopupStatus;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  /** رقم الطلب، هاتف الزبون، الرقم الذي حُوّل منه أو مرجع التحويل. */
  @IsOptional() @Transform(trim) @IsString() @Length(1, 120) search?: string;
}

export class ApproveTopupDto {
  /** المبلغ الذي يُضاف فعلًا؛ يُترك فارغًا ليُضاف المبلغ المطلوب. غيره يحتاج ملاحظة. */
  @IsOptional() @Transform(asString) @IsString() @Matches(AMOUNT_RE, { message: 'amount must be a positive number' })
  amount?: string;
  @IsOptional() @Transform(trim) @IsString() @Length(0, 300) note?: string;
}

export class RejectTopupDto {
  @Transform(trim) @IsString() @Length(3, 300) reason!: string;
}

export class TopupSettingsDto {
  @IsBoolean() enabled!: boolean;
  /** أقل مبلغ لكل عملة: { "MRU": "100" }. يُفحص في الخدمة. */
  @IsObject() min!: Record<string, string>;
  @IsObject() max!: Record<string, string>;
  @Type(() => Number) @IsInt() @Min(1) @Max(20) maxOpenPerUser!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(720) expireHours!: number;
}
