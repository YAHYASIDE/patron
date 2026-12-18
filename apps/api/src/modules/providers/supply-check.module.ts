import { Global, Module } from '@nestjs/common';
import { ProvidersModule } from './providers.module';
import { SupplyFeasibilityService } from './supply-feasibility.service';
import { SUPPLY_CHECK } from '../orders/supply-check';

/**
 * يعطي وحدة الطلبات فحص أسعار المورّدين قبل الدفع دون أن تستورد وحدة المورّدين (التي تستورد
 * وحدة الطلبات): وحدة عامة تقدّم الرمز SUPPLY_CHECK، يحقنه QuotesService.
 */
@Global()
@Module({
  imports: [ProvidersModule],
  providers: [{ provide: SUPPLY_CHECK, useExisting: SupplyFeasibilityService }],
  exports: [SUPPLY_CHECK],
})
export class SupplyCheckModule {}
