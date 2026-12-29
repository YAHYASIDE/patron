import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { SupplierMatchService } from './supplier-match.service';
import { ApplyMatchesDto } from './dto/supplier-match.dto';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

/**
 * «منتجات أرخص عند هذا المورّد» (Bulk Epin وFazerCards): الاقتراحات من آخر ملف لتصدير الأسعار، وربط ما
 * اختاره المالك. متحكّم منفصل على المسار نفسه حتى لا يتغيّر ProvidersController.
 */
@ApiBearerAuth()
@ApiTags('admin/providers')
@Controller('admin/providers')
export class SupplierMatchController {
  constructor(private matches: SupplierMatchService) {}

  /** قراءة فقط: منتجاتنا التي لها عرض مطابق أرخص عند هذا المورّد. */
  @RequirePermissions('providers.read') @Get(':id/match-suggestions')
  suggestions(@Param('id', ParseUUIDPipe) id: string) {
    return this.matches.suggestions(id);
  }

  /** يربط المحدد بعد إعادة الحساب، ويشغّل شراءه التلقائي. لا يغيّر سعر بيع ولا يشتري شيئًا. */
  @RequirePermissions('providers.write', 'catalog.write') @HttpCode(200) @Post(':id/match-suggestions/apply')
  apply(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ApplyMatchesDto, @CurrentUser('id') actorId: string) {
    return this.matches.apply(id, dto.items, actorId);
  }
}
