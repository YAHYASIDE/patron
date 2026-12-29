import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SupplierTopupsService } from './supplier-topups.service';

/**
 * «كل منتجات الشحن من المورّدين» (Bulk Epin وFazerCards): حالة آخر تشغيل، وزر التشغيل. التشغيل يضيف منتجات
 * ويربطها (catalog.write + providers.write)، ولا يشتري شيئًا.
 */
@ApiBearerAuth()
@ApiTags('admin/providers')
@Controller('admin/providers/supplier-topups')
export class SupplierTopupsController {
  constructor(private topups: SupplierTopupsService) {}

  @ApiOperation({ summary: 'Last run of the supplier top-ups import (Bulk Epin + FazerCards)' })
  @RequirePermissions('providers.read') @Get()
  status() {
    return this.topups.status();
  }

  @ApiOperation({ summary: 'Start the supplier top-ups import in the background' })
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @RequirePermissions('providers.write', 'catalog.write') @HttpCode(202) @Post()
  start(@CurrentUser('id') actorId?: string) {
    return this.topups.start(actorId ?? null);
  }
}
