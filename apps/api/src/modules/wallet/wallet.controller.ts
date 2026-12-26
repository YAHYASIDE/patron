import { Body, Controller, Get, HttpCode, Post, Query, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { WalletService } from './wallet.service';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/idempotency/idempotent.decorator';
import { IdempotencyInterceptor } from '../../common/idempotency/idempotency.interceptor';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AdjustWalletDto } from '../payments/dto/payment.dto';

@ApiBearerAuth()
@ApiTags('wallet')
@Controller('wallet')
export class WalletController {
  constructor(private wallet: WalletService) {}

  @Get() balances(@CurrentUser('id') userId: string) {
    return this.wallet.listForUser(userId);
  }

  @Get('transactions')
  history(@CurrentUser('id') userId: string, @Query('currency') currency?: string) {
    return this.wallet.history(userId, currency);
  }

  /** يتطلب Idempotency-Key: النقر المزدوج أو إعادة الإرسال لا يضيف المبلغ مرتين. */
  @RequirePermissions('wallet.adjust') @HttpCode(200) @Post('adjust')
  @Idempotent() @UseInterceptors(IdempotencyInterceptor)
  adjust(@Body() dto: AdjustWalletDto, @CurrentUser() actor: AuthUser) {
    return this.wallet.adjust(dto.userId, dto.currency, dto.amount, dto.reason, actor.id, actor);
  }
}
