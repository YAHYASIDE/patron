import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { DeferredSettingsService } from '../catalog/deferred-settings.service';
import { DeferredDeliveryService } from './deferred-delivery.service';
import { DeferredSettingsDto } from './deferred.dto';

/** لوحة المالك: «بانتظار الرصيد» وإعداد التسليم المؤجَّل. */
@ApiBearerAuth()
@ApiTags('admin/deferred')
@Controller('admin/deferred')
export class DeferredController {
  constructor(
    private deferred: DeferredDeliveryService,
    private settings: DeferredSettingsService,
  ) {}

  @ApiOperation({ summary: 'البنود بانتظار رصيد المورّد مجمّعة لكل مورّد، مع المبلغ الناقص والإعداد والحمل المفتوح' })
  @RequirePermissions('orders.read') @Get()
  overview() {
    return this.deferred.overview();
  }

  @ApiOperation({ summary: 'طلبات مدفوعة فشلت بسبب قيد رصيد المورّد، للعرض فقط' })
  @RequirePermissions('orders.read') @Get('balance-failures')
  balanceFailures() { return this.deferred.balanceFailures(); }

  @ApiOperation({ summary: 'تعديل إعداد التسليم المؤجَّل (مع سجل تدقيق)' })
  @RequirePermissions('settings.manage') @Put('settings')
  setSettings(@Body() dto: DeferredSettingsDto, @CurrentUser('id') actorId: string) {
    return this.settings.setSettings(dto, actorId);
  }

  @ApiOperation({ summary: '«سلّم الآن»: يشتري البند من مورّد رصيده يكفي الآن (يرفض إن لم يكفِ رصيد أي مورّد)' })
  @RequirePermissions('orders.retry') @HttpCode(200) @Post('items/:itemId/deliver')
  deliverNow(@Param('itemId', ParseUUIDPipe) itemId: string, @CurrentUser('id') actorId: string) {
    return this.deferred.deliverNow(itemId, actorId);
  }

  @ApiOperation({ summary: '«استرجع الآن إلى المحفظة»: يعيد ثمن البند المنتظر إلى محفظة الزبون مرة واحدة' })
  @RequirePermissions('payments.refund') @HttpCode(200) @Post('items/:itemId/refund')
  refundNow(@Param('itemId', ParseUUIDPipe) itemId: string, @CurrentUser('id') actorId: string) {
    return this.deferred.refundNow(itemId, actorId);
  }
}
