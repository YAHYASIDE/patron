import { Controller, Get, HttpCode, NotFoundException, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PriceExportService } from './price-export.service';

/**
 * «تصدير أسعار الشراء (CSV)»: كل أسعار الشراء عند المورّدين المرتبطين في ملف واحد. قراءة فقط عند
 * المورّدين: لا شراء ولا تعديل على المنتجات أو الأسعار، والملف بلا مفاتيح ولا بيانات زبائن.
 */
@ApiBearerAuth()
@ApiTags('admin/providers')
@Controller('admin/providers/price-export')
export class PriceExportController {
  constructor(private exporter: PriceExportService) {}

  @ApiOperation({ summary: 'Status of the supplier purchase-price export' })
  @RequirePermissions('providers.read') @Get()
  status() {
    return this.exporter.status();
  }

  @ApiOperation({ summary: 'Start the supplier purchase-price export in the background (read only)' })
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @RequirePermissions('providers.read') @HttpCode(202) @Post()
  start(@CurrentUser('id') actorId?: string) {
    return this.exporter.start(actorId ?? null);
  }

  @ApiOperation({ summary: 'Download the latest export (.csv.gz, or plain .csv with ?plain=1)' })
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('providers.read') @Get('file')
  async file(@Query('plain') plain: string | undefined, @Res({ passthrough: true }) res: Response, @CurrentUser('id') actorId?: string) {
    const asCsv = plain === '1' || plain === 'true';
    const file = await this.exporter.latestFile(asCsv);
    if (!file) throw new NotFoundException('لا يوجد ملف تصدير بعد. ابدأ التصدير ثم انتظر انتهاءه.');
    await this.exporter.auditDownload(actorId ?? null, file.name);
    res.setHeader('content-type', asCsv ? 'text/csv; charset=utf-8' : 'application/gzip');
    res.setHeader('content-disposition', `attachment; filename="${file.name}"`);
    res.setHeader('cache-control', 'no-store');
    // المتصفح إن أغلق الاتصال يُغلق الملف أيضًا
    if (res.destroyed || res.writableEnded) file.body.destroy();
    else res.once('close', () => file.body.destroy());
    return new StreamableFile(file.body, file.size !== null ? { length: file.size } : {});
  }
}
