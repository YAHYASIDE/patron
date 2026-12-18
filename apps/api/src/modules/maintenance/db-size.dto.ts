import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';

import { MAX_CAPACITY_MB, MIN_CAPACITY_MB } from './db-size.service';

/** سعة قرص قاعدة البيانات بالميغابايت: من 256 م.ب إلى 1 ت.ب. */
export class DbCapacityDto {
  @ApiProperty({ minimum: MIN_CAPACITY_MB, maximum: MAX_CAPACITY_MB, example: 4096 })
  @IsInt() @Min(MIN_CAPACITY_MB) @Max(MAX_CAPACITY_MB)
  capacityMb: number;
}
