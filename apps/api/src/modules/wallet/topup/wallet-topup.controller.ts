import {
  Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';

import { AuthUser, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { Idempotent } from '../../../common/idempotency/idempotent.decorator';
import { IdempotencyInterceptor } from '../../../common/idempotency/idempotency.interceptor';
import { imageInterceptor, sendImage } from '../../uploads/uploads.controller';
import { IncomingFile } from '../../uploads/uploads.service';
import { WalletTopupService } from './wallet-topup.service';
import {
  AdminTopupQueryDto, ApproveTopupDto, CreateTopupDto, RejectTopupDto, SubmitTopupDto, TopupListQueryDto, TopupSettingsDto,
} from './wallet-topup.dto';

/** الزبون يشحن محفظته بتحويل يدوي: طلب، إيصال، إرسال للمراجعة. */
@ApiBearerAuth()
@ApiTags('wallet')
@Controller('wallet/topups')
@UseInterceptors(IdempotencyInterceptor)
export class WalletTopupController {
  constructor(private topups: WalletTopupService) {}

  @ApiOperation({ summary: 'Top-up form: currencies with limits and the transfer accounts for the customer country' })
  @Get('options')
  options(@CurrentUser('id') userId: string) {
    return this.topups.options(userId);
  }

  @ApiOperation({ summary: 'Request a wallet top-up by manual transfer (nothing is credited until staff approve)' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Idempotent()
  @Post()
  create(@CurrentUser('id') userId: string, @Body() dto: CreateTopupDto) {
    return this.topups.create(userId, dto);
  }

  @Get()
  mine(@CurrentUser('id') userId: string, @Query() q: TopupListQueryDto) {
    return this.topups.listMine(userId, q);
  }

  @Get(':id')
  one(@CurrentUser('id') userId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.topups.forCustomer(id, userId);
  }

  @ApiOperation({ summary: 'Attach a screenshot of the transfer (kept, never deleted; 10 at most)' })
  @ApiConsumes('multipart/form-data')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200) @Post(':id/proof')
  @UseInterceptors(imageInterceptor())
  proof(@CurrentUser('id') userId: string, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: IncomingFile) {
    return this.topups.attachProof(userId, id, file);
  }

  @ApiOperation({ summary: 'Send the top-up for review: the number paid from (receipt already attached)' })
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200) @Post(':id/submit')
  submit(@CurrentUser('id') userId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SubmitTopupDto) {
    return this.topups.submit(userId, id, dto);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200) @Post(':id/cancel')
  cancel(@CurrentUser('id') userId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.topups.cancel(userId, id);
  }
}

/** المالك يراجع طلبات الشحن: الصلاحية نفسها التي توافق على التحويلات اليدوية. */
@ApiBearerAuth()
@ApiTags('admin/wallet')
@Controller('admin/wallet/topups')
export class WalletTopupAdminController {
  constructor(private topups: WalletTopupService) {}

  @RequirePermissions('payments.read') @Get()
  list(@Query() q: AdminTopupQueryDto) {
    return this.topups.list(q);
  }

  @RequirePermissions('payments.read') @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.topups.detail(id);
  }

  /** إيصال هذا الطلب، خاص بالموظفين: الأحدث، أو `?proofId=` لإيصال سابق له (لا لطلب آخر). */
  @RequirePermissions('payments.read') @Get(':id/proof')
  async receipt(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('proofId', new ParseUUIDPipe({ optional: true })) proofId: string | undefined,
    @Res() res: Response,
  ) {
    sendImage(res, await this.topups.proof(id, proofId), 'private, no-store');
  }

  @ApiOperation({ summary: 'The money arrived: credit the wallet once (optional different amount needs a note)' })
  @RequirePermissions('orders.fulfil_manual') @HttpCode(200) @Post(':id/approve')
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveTopupDto, @CurrentUser() user: AuthUser) {
    // أكثر من المطلوب: لمن يملك wallet.adjust (والمالك super_admin يملك كل الصلاحيات)
    const aboveRequest = user.roles.includes('super_admin') || user.permissions.includes('wallet.adjust');
    return this.topups.approve(user.id, id, dto, { aboveRequest });
  }

  @RequirePermissions('orders.fulfil_manual') @HttpCode(200) @Post(':id/reject')
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectTopupDto, @CurrentUser('id') actorId: string) {
    return this.topups.reject(actorId, id, dto.reason);
  }
}

/** إعداد شحن المحفظة في «الإعدادات». مسار منفصل حتى لا يصطدم بـ :id. */
@ApiBearerAuth()
@ApiTags('admin/wallet')
@Controller('admin/wallet/topup-settings')
export class WalletTopupSettingsController {
  constructor(private topups: WalletTopupService) {}

  @RequirePermissions('payments.read') @Get()
  get() {
    return this.topups.settings();
  }

  @RequirePermissions('settings.manage') @Put()
  set(@Body() dto: TopupSettingsDto, @CurrentUser('id') actorId: string) {
    return this.topups.updateSettings(dto, actorId);
  }
}
