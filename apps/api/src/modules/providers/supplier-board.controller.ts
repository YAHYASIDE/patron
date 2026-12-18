import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { SupplierBoardService } from './supplier-board.service';
import { CompareQueryDto } from './dto/supplier-board.dto';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';

/**
 * لوحة المورّدين (قراءة فقط): بطاقة لكل مورّد، صفحة كل مورّد، ومقارنة الأسعار.
 * متحكّم منفصل على المسار نفسه حتى لا يتغيّر ProvidersController.
 */
@ApiBearerAuth()
@ApiTags('admin/providers')
@Controller('admin/providers')
export class SupplierBoardController {
  constructor(private board: SupplierBoardService) {}

  /** بطاقات المورّدين: الرصيد المحفوظ، المنتجات، صرف اليوم. لا نداء للمورّد. */
  @RequirePermissions('providers.read') @Get('board')
  list() {
    return this.board.board();
  }

  /** مقارنة أسعار المورّدين: الروابط الحية ثم آخر إحصاء لكتالوج Reloadly. */
  @RequirePermissions('providers.read') @Get('compare')
  compare(@Query() q: CompareQueryDto) {
    return this.board.compare(q);
  }

  /** كل شيء عن مورّد واحد: الحالة والرصيد، ما عنده، ما نبيعه منه، آخر محاولات الشراء. */
  @RequirePermissions('providers.read') @Get(':id/overview')
  overview(@Param('id', ParseUUIDPipe) id: string) {
    return this.board.overview(id);
  }
}
