import { PrepaidVoucherService } from './prepaid-voucher.service';
import { Module } from '@nestjs/common';
import { ProviderRegistry } from './provider-registry.service';
import { ProviderEngine } from './provider-engine.service';
import { ProvidersService } from './providers.service';
import { FazerCardsAdapter } from './adapters/fazercards.adapter';
import { FoxReloadAdapter } from './adapters/foxreload.adapter';
import { GamesDropAdapter } from './adapters/gamesdrop.adapter';
import { ReloadlyAdapter } from './adapters/reloadly.adapter';
import { BulkEpinAdapter } from './adapters/bulkepin.adapter';
import { ProvidersController } from './providers.controller';
import { PriceWatchService } from './price-watch.service';
import { CatalogCensusService } from './catalog-census.service';
import { CatalogImportService } from './catalog-import.service';
import { BulkCatalogService } from './bulk-catalog.service';
import { TrialCatalogService } from './trial-catalog.service';
import { ProviderSetupService } from './provider-setup.service';
import { ReloadlyCensusService } from './reloadly-census.service';
import { IntlAirtimeService } from './intl-airtime.service';
import { ReloadlyGiftcardsService } from './reloadly-giftcards.service';
import { SupplierBoardController } from './supplier-board.controller';
import { SupplierBoardService } from './supplier-board.service';
import { OrdersModule } from '../orders/orders.module';
import { LiveQuoteService } from './live-quote.service';
import { SupplyFeasibilityService } from './supply-feasibility.service';
import { PrepaidCardPreviewController, PriceExportController } from './price-export.controller';
import { PriceExportService } from './price-export.service';
import { LegacyCodeRedactionService } from './legacy-code-redaction.service';
import { SupplierMatchController } from './supplier-match.controller';
import { SupplierMatchService } from './supplier-match.service';
import { SupplierTopupsController } from './supplier-topups.controller';
import { SupplierTopupsService } from './supplier-topups.service';
import { SensitiveInputsService } from './sensitive-inputs.service';
import { DeferredAwaitingService } from './deferred-awaiting.service';
import { CatalogModule } from '../catalog/catalog.module';

@Module({
  // OrdersModule: إعادة احتساب حالة الطلب بعد «إعادة المحاولة» اليدوية؛ CatalogModule: إعداد التسليم المؤجَّل
  imports: [OrdersModule, CatalogModule],
  controllers: [PrepaidCardPreviewController, PriceExportController, SupplierTopupsController, ProvidersController, SupplierBoardController, SupplierMatchController],
  providers: [PrepaidVoucherService, ProviderRegistry, ProviderEngine, ProvidersService, ProviderSetupService, PriceWatchService, CatalogCensusService, CatalogImportService, BulkCatalogService, ReloadlyCensusService, IntlAirtimeService, ReloadlyGiftcardsService, SupplierBoardService, LiveQuoteService, SupplyFeasibilityService, TrialCatalogService, PriceExportService, LegacyCodeRedactionService, SupplierMatchService, SupplierTopupsService, SensitiveInputsService, DeferredAwaitingService, FazerCardsAdapter, FoxReloadAdapter, GamesDropAdapter, ReloadlyAdapter, BulkEpinAdapter],
  exports: [ProviderEngine, ProviderRegistry, ProvidersService, PriceWatchService, SupplierTopupsService, SensitiveInputsService, BulkCatalogService, IntlAirtimeService, ReloadlyGiftcardsService, LiveQuoteService, SupplyFeasibilityService, DeferredAwaitingService],
})
export class ProvidersModule {}

