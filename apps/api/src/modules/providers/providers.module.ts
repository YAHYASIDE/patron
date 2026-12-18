import { Module } from '@nestjs/common';
import { ProviderRegistry } from './provider-registry.service';
import { ProviderEngine } from './provider-engine.service';
import { ProvidersService } from './providers.service';
import { FazerCardsAdapter } from './adapters/fazercards.adapter';
import { FoxReloadAdapter } from './adapters/foxreload.adapter';
import { GamesDropAdapter } from './adapters/gamesdrop.adapter';
import { ReloadlyAdapter } from './adapters/reloadly.adapter';
import { ProvidersController } from './providers.controller';
import { PriceWatchService } from './price-watch.service';
import { CatalogCensusService } from './catalog-census.service';
import { CatalogImportService } from './catalog-import.service';
import { BulkCatalogService } from './bulk-catalog.service';
import { ProviderSetupService } from './provider-setup.service';
import { ReloadlyCensusService } from './reloadly-census.service';
import { IntlAirtimeService } from './intl-airtime.service';
import { OrdersModule } from '../orders/orders.module';

@Module({
  imports: [OrdersModule], // إعادة احتساب حالة الطلب بعد «إعادة المحاولة» اليدوية
  controllers: [ProvidersController],
  providers: [ProviderRegistry, ProviderEngine, ProvidersService, ProviderSetupService, PriceWatchService, CatalogCensusService, CatalogImportService, BulkCatalogService, ReloadlyCensusService, IntlAirtimeService, FazerCardsAdapter, FoxReloadAdapter, GamesDropAdapter, ReloadlyAdapter],
  exports: [ProviderEngine, ProviderRegistry, ProvidersService, PriceWatchService, BulkCatalogService, IntlAirtimeService],
})
export class ProvidersModule {}
