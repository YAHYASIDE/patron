import { Module } from '@nestjs/common';
import { CatalogAdminController, CatalogPublicController } from './catalog.controller';
import { CategoriesService } from './categories.service';
import { GamesService } from './games.service';
import { ProductsService } from './products.service';
import { PricingService } from './pricing.service';
import { CodeStockService } from './code-stock.service';
import { WholesaleService } from './wholesale.service';

@Module({
  controllers: [CatalogPublicController, CatalogAdminController],
  providers: [CategoriesService, GamesService, ProductsService, PricingService, CodeStockService, WholesaleService],
  // PricingService is exported: Orders and Payments must reuse the exact
  // same conversion and rounding rules the storefront quoted.
  // WholesaleService: سعر الجملة للمندوبين في عرض السعر (Orders) وصفحة المندوب (Agents).
  exports: [PricingService, ProductsService, WholesaleService],
})
export class CatalogModule {}
