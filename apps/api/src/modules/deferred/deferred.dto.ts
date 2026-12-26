import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

/** إعداد التسليم المؤجَّل: كل حقل اختياري، وما لم يُرسل يبقى كما كان. */
export class DeferredSettingsDto {
  @ApiPropertyOptional({ description: 'بيع المنتج غير المموّل تسليمًا مؤجَّلًا' }) @IsOptional() @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ example: 60, description: 'المهلة من الدفع حتى الاسترجاع التلقائي (دقائق)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(10) @Max(2_880)
  timeoutMinutes?: number;

  @ApiPropertyOptional({ example: 20, description: 'أقصى عدد بنود مؤجَّلة مفتوحة معًا' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1_000)
  maxOpenItems?: number;

  @ApiPropertyOptional({ example: 300, description: 'أقصى قيمة بنود مؤجَّلة مفتوحة معًا (دولار)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100_000)
  maxOpenValueUsd?: number;
}
