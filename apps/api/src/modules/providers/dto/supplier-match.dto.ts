import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, IsUUID, Length, ValidateNested } from 'class-validator';

/** أقصى عدد للروابط في طلب «اربط المحدد» واحد. */
export const MATCH_APPLY_MAX = 200;

export class MatchPairDto {
  @ApiProperty() @IsUUID() productId!: string;
  /** معرّف العرض عند المورّد الجديد كما في الاقتراح (حتى 200 حرف مثل LinkProductDto). */
  @ApiProperty() @IsString() @Length(1, 200) providerSku!: string;
}

export class ApplyMatchesDto {
  /** الأزواج التي اختارها المالك من قائمة الاقتراحات؛ يعيد الخادم حسابها ويربط ما بقي منها مقترحًا فقط. */
  @ApiProperty({ type: [MatchPairDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MATCH_APPLY_MAX)
  @ValidateNested({ each: true }) @Type(() => MatchPairDto)
  items!: MatchPairDto[];
}
