import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { DbCapacityDto } from './db-size.dto';
import { DbSizeService } from './db-size.service';

/** بطاقة «مساحة قاعدة البيانات» في الإعدادات: القراءة والتعديل بصلاحية إعدادات المنصّة. */
@ApiTags('admin-ops')
@ApiBearerAuth()
@Controller('admin/ops/db-size')
export class DbSizeController {
  constructor(private readonly dbSize: DbSizeService) {}

  @ApiOperation({ summary: 'Database size, capacity, percent used and the largest tables' })
  @RequirePermissions('settings.manage') @Get()
  overview() {
    return this.dbSize.overview();
  }

  @ApiOperation({ summary: 'Change the database disk capacity (MB) the alerts compare against' })
  @RequirePermissions('settings.manage') @Put('capacity')
  setCapacity(@Body() dto: DbCapacityDto, @CurrentUser('id') actorId: string) {
    return this.dbSize.setCapacity(dto.capacityMb, actorId);
  }
}
