import { Global, Module } from '@nestjs/common';

import { TrialModeController } from './trial-mode.controller';
import { TrialModeService } from './trial-mode.service';

/**
 * وضع التجربة متاح لكل الوحدات (المتجر، السلة، محرّك الشراء من المورّد) دون أن تستورد إحداها الأخرى.
 */
@Global()
@Module({
  controllers: [TrialModeController],
  providers: [TrialModeService],
  exports: [TrialModeService],
})
export class TrialModeModule {}
