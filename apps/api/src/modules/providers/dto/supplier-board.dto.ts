import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

/** مرشّحات صفحة «مقارنة الأسعار». */
export class CompareQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) search?: string;
  @ApiPropertyOptional({ example: 'steam-wallet' }) @IsOptional() @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/) @MaxLength(60) brand?: string;
  @ApiPropertyOptional({ example: 'US' }) @IsOptional() @Matches(/^[A-Za-z]{2}$|^GLOBAL$/) country?: string;
  @ApiPropertyOptional({ enum: ['reloadly', 'gamesdrop'] }) @IsOptional() @IsIn(['reloadly', 'gamesdrop']) cheaper?: 'reloadly' | 'gamesdrop';
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) page?: number;
}
