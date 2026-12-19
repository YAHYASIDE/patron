import { Module } from '@nestjs/common';
import { CatalogAdminController, CatalogPublicController } from './catalog.controller';
import { CategoriesService } from './categories.service';
import { GamesService } from './games.service';
import { ProductsService } from './products.service';
import { PricingService } from './pricing.service';
import { CodeStockService } from './code-stock.service';
import { WholesaleService } from './wholesale.service';
import { DeferredSettingsService } from './deferred-settings.service';

@Module({
  controllers: [CatalogPublicController, CatalogAdminController],
  providers: [CategoriesService, GamesService, ProductsService, PricingService, CodeStockService, WholesaleService, DeferredSettingsService],
  // PricingService is exported: Orders and Payments must reuse the exact
  // same conversion and rounding rules the storefront quoted.
  // WholesaleService: سعر الجملة للمندوبين في عرض السعر (Orders) وصفحة المندوب (Agents).
  // DeferredSettingsService: إعداد التسليم المؤجَّل وحدوده (عرض السعر، المحرّك، لوحة المالك).
  exports: [PricingService, ProductsService, WholesaleService, DeferredSettingsService],
})
export class CatalogModule {}
