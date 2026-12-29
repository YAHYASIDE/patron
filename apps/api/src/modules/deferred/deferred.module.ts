import { Module } from '@nestjs/common';

import { CatalogModule } from '../catalog/catalog.module';
import { OrdersModule } from '../orders/orders.module';
import { ProvidersModule } from '../providers/providers.module';
import { RefundsModule } from '../refunds/refunds.module';
import { DeferredController } from './deferred.controller';
import { DeferredDeliveryService } from './deferred-delivery.service';

/**
 * التسليم المؤجَّل: الدورة الدقيقية (تسليم ما كفى رصيده، واسترجاع ما انتهت مهلته إلى المحفظة)، ولوحة المالك
 * «بانتظار الرصيد» وإعداداتها. تستورد المحرّك والاسترجاع والطلبات ولا يستوردها أحد غير الطوابير والتطبيق.
 */
@Module({
  imports: [CatalogModule, OrdersModule, ProvidersModule, RefundsModule],
  controllers: [DeferredController],
  providers: [DeferredDeliveryService],
  exports: [DeferredDeliveryService],
})
export class DeferredModule {}
