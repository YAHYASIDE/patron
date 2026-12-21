import { BadRequestException, Body, Controller, Optional, Get, Header, HttpCode, NotFoundException, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_CARD_UPLOAD, publicCardPreview } from './prepaid-card-snapshot';
import type { Response } from 'express';

import { Public } from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PrepaidVoucherService } from './prepaid-voucher.service';
import { PriceExportService } from './price-export.service';

/**
 * «تصدير أسعار الشراء (CSV)»: كل أسعار الشراء عند المورّدين المرتبطين في ملف واحد. قراءة فقط عند
 * المورّدين: لا شراء ولا تعديل على المنتجات أو الأسعار، والملف بلا مفاتيح ولا بيانات زبائن.
 */
@ApiBearerAuth()
@ApiTags('admin/providers')
@Controller('admin/providers/price-export')
export class PriceExportController {
  constructor(private exporter: PriceExportService, @Optional() private vouchers?: PrepaidVoucherService) {}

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

  @RequirePermissions('providers.read') @Get('cards')
  cards(@Res({ passthrough: true }) res: Response) {
    res.setHeader('cache-control', 'no-store');
    return this.exporter.savedCardReview();
  }

  @RequirePermissions('providers.write') @HttpCode(200) @Post('cards/refresh')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  refreshCards(@CurrentUser('id') actorId?: string) {
    return this.exporter.refreshCardReview(actorId ?? null);
  }

  @RequirePermissions('providers.write') @HttpCode(200) @Post('cards/upload')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_CARD_UPLOAD, files: 1, fields: 0 } }))
  uploadCards(@UploadedFile() file?: { buffer: Buffer }, @CurrentUser('id') actorId?: string) {
    if (!file?.buffer?.length) throw new BadRequestException('اختر ملف تصدير أسعار PATRON.');
    return this.exporter.refreshCardReview(actorId ?? null, file.buffer);
  }

  @RequirePermissions('providers.read') @Get('cards/prepare')
  voucherStatus() { return this.vouchers?.status(); }

  @RequirePermissions('providers.rotate_key', 'catalog.write') @HttpCode(202) @Post('cards/prepare')
  @Throttle({ default: { limit: 2, ttl: 60_000 } })
  prepareVouchers(@Body() body: { approval?: { merchantReference: string; issuerReference: string } }, @CurrentUser('id') actorId?: string) {
    return this.vouchers?.start(actorId ?? null, body?.approval);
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


/** قائمة معاينة عامة، من دون معرّفات قابلة للشراء أو بيانات المورّد الخاصة. */
@ApiTags('catalog')
@Public()
@Controller('catalog/prepaid-cards')
export class PrepaidCardPreviewController {
  constructor(private exporter: PriceExportService, @Optional() private vouchers?: PrepaidVoucherService) {}

  @Header('Cache-Control', 'no-store')
  @Get()
  async list(@Query('market') market?: string) {
    const preview = publicCardPreview(await this.exporter.savedCardReview(), market === 'GLOBAL');
    const active = await this.vouchers?.purchasable().catch(() => new Map<string, string>());
    return { ...preview, cards: preview.cards.map(c => {
      const productId = c.network === 'Mastercard' && c.faceMax === null && (preview.market === 'MR' || (c.mauritania === 'allowed' && c.available)) ? active?.get(JSON.stringify([c.name, c.face, c.currency])) : undefined;
      return { ...c, ...(productId ? { productId } : {}) };
    }) };
  }
}

