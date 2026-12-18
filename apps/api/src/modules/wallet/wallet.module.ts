import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';
import { UploadsModule } from '../uploads/uploads.module';
import { WalletTopupService } from './topup/wallet-topup.service';
import { WalletTopupAdminController, WalletTopupController, WalletTopupSettingsController } from './topup/wallet-topup.controller';
import { TOPUP_QUEUE, WalletTopupExpiryProcessor } from './topup/wallet-topup-expiry.processor';

/** المحفظة (دفتر الحركات) وشحنها بتحويل يدوي يوافق عليه المالك. */
@Module({
  imports: [UploadsModule, BullModule.registerQueue({ name: TOPUP_QUEUE })],
  controllers: [WalletController, WalletTopupController, WalletTopupAdminController, WalletTopupSettingsController],
  providers: [WalletService, WalletTopupService, WalletTopupExpiryProcessor],
  exports: [WalletService, WalletTopupService],
})
export class WalletModule {}
