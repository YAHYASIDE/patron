import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { TrialModeService } from './trial-mode.service';

export class TrialModeDto {
  /** وضع التجربة: إظهار كل منتجات الموردين. */
  @ApiProperty() @IsBoolean() enabled!: boolean;
}

/** مفتاح «وضع التجربة» في إعدادات لوحة الإدارة. */
@ApiBearerAuth()
@ApiTags('admin/store')
@Controller('admin/store/trial-mode')
export class TrialModeController {
  constructor(private trial: TrialModeService) {}

  @RequirePermissions('catalog.read') @Get()
  state() {
    return this.trial.state();
  }

  @RequirePermissions('catalog.write') @Put()
  set(@Body() dto: TrialModeDto, @CurrentUser('id') actorId: string) {
    return this.trial.set(dto.enabled, actorId);
  }
}
