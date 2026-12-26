import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { ProvidersService } from './providers.service';
import { ProviderEngine } from './provider-engine.service';
import { ProviderSetupService } from './provider-setup.service';
import { PriceWatchService } from './price-watch.service';
import { CatalogImportService } from './catalog-import.service';
import { ReloadlyCensusService } from './reloadly-census.service';
import { ReloadlyGiftcardsService } from './reloadly-giftcards.service';
import { OrdersService } from '../orders/orders.service';
import {
  AutoDeliveryDto, CatalogQueryDto, ConnectProviderDto, LinkProductDto, ProviderLimitsDto, SaveGamesDropDraftsDto, DraftBrandQueryDto, ActivateAvailableDto, PriceWatchDto,
} from './dto/provider-setup.dto';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiBearerAuth()
@ApiTags('admin/providers')
@Controller('admin/providers')
export class ProvidersController {
  constructor(
    private providers: ProvidersService,
    private engine: ProviderEngine,
    private setup: ProviderSetupService,
    private orders: OrdersService,
    private priceWatch: PriceWatchService,
    private catalogImport: CatalogImportService,
    private reloadlyCensus: ReloadlyCensusService,
    private reloadlyGiftcards: ReloadlyGiftcardsService,
  ) {}

  @RequirePermissions('providers.read') @Get()
  findAll() {
    return this.providers.findAll();
  }

  @RequirePermissions('providers.read') @HttpCode(200) @Post('health-check')
  healthCheck() {
    return this.providers.runHealthChecks();
  }

  @RequirePermissions('providers.rotate_key') @HttpCode(200) @Post(':id/rotate-key')
  rotateKey(
    @Param('id') id: string,
    @Body('apiKey') apiKey: string,
    @Body('apiSecret') apiSecret: string | undefined,
    @CurrentUser('id') actorId: string,
  ) {
    return this.providers.rotateKey(id, apiKey, apiSecret, actorId);
  }

  // ─── Owner setup (dashboard «المورّدون») ───

  /** Connect (or re-key) a supplier account. The token is stored encrypted and never returned. */
  @RequirePermissions('providers.rotate_key') @HttpCode(200) @Post('connect')
  connect(@Body() dto: ConnectProviderDto, @CurrentUser('id') actorId: string) {
    return this.setup.connect(dto, actorId);
  }

  @RequirePermissions('providers.read') @Get(':id/status')
  status(@Param('id', ParseUUIDPipe) id: string) {
    return this.setup.status(id);
  }

  @RequirePermissions('providers.write') @Patch(':id/limits')
  limits(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProviderLimitsDto, @CurrentUser('id') actorId: string) {
    return this.setup.setLimits(id, dto, actorId);
  }

  /** Read-only search of the supplier's catalog. */
  @RequirePermissions('providers.read') @Get(':id/catalog')
  catalog(@Param('id', ParseUUIDPipe) id: string, @Query() q: CatalogQueryDto) {
    return this.setup.catalog(id, q);
  }

  /** العلامات التي يبيعها المتجر عبر هذا المورّد. */
  @RequirePermissions('providers.read') @Get(':id/draft-import/brands')
  draftBrands(@Param('id', ParseUUIDPipe) id: string) {
    return this.setup.draftBrands(id);
  }

  /** معاينة الفئات الناقصة من علامة واحدة، دون كتابة أي شيء. */
  @RequirePermissions('providers.read') @Get(':id/draft-import')
  previewDrafts(@Param('id', ParseUUIDPipe) id: string, @Query() q: DraftBrandQueryDto) {
    return this.setup.previewDrafts(id, q.brand);
  }

  @RequirePermissions('providers.write', 'catalog.write') @Post(':id/draft-import')
  saveDrafts(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveGamesDropDraftsDto, @CurrentUser('id') actorId: string) {
    return this.setup.saveDrafts(id, dto.brand, dto.fingerprint, actorId);
  }

  @RequirePermissions('providers.read') @Get(':id/links')
  links(@Param('id', ParseUUIDPipe) id: string) {
    return this.setup.links(id);
  }

  @RequirePermissions('providers.write') @Post(':id/links')
  link(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LinkProductDto, @CurrentUser('id') actorId: string) {
    return this.setup.link(id, dto, actorId);
  }

  @RequirePermissions('providers.write') @Delete('links/:linkId')
  unlink(@Param('linkId', ParseUUIDPipe) linkId: string, @CurrentUser('id') actorId: string) {
    return this.setup.unlink(linkId, actorId);
  }

  /** Automatic delivery for one linked product (off by default). */
  @RequirePermissions('providers.write') @HttpCode(200) @Post('links/:linkId/auto')
  auto(@Param('linkId', ParseUUIDPipe) linkId: string, @Body() dto: AutoDeliveryDto, @CurrentUser('id') actorId: string) {
    return this.setup.setAuto(linkId, dto.enabled, actorId);
  }

  /** فحص كل المنتجات المربوطة بسعر المورّد وتوفّره الآن (قراءة فقط). */
  @RequirePermissions('providers.read') @Get(':id/activate-available')
  activationPlan(@Param('id', ParseUUIDPipe) id: string) {
    return this.setup.activationPlan(id);
  }

  /** إظهار ما رآه المالك «جاهزًا» وتشغيل شرائه التلقائي، بعد فحصه من جديد. */
  @RequirePermissions('providers.write', 'catalog.write') @HttpCode(200) @Post(':id/activate-available')
  activateAvailable(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ActivateAvailableDto, @CurrentUser('id') actorId: string) {
    return this.setup.activateAvailable(id, dto.linkIds, actorId);
  }

  /** الفحص اليومي لأسعار المورّد: إعداداته ونتيجة آخر فحص. */
  @RequirePermissions('providers.read') @Get('price-watch')
  priceWatchState() {
    return this.priceWatch.state();
  }

  @RequirePermissions('providers.write') @Put('price-watch')
  savePriceWatch(@Body() dto: PriceWatchDto, @CurrentUser('id') actorId: string) {
    return this.priceWatch.save({ enabled: dto.enabled, minMarginPercent: dto.minMarginPercent }, actorId);
  }

  /** «افحص الآن»: يبدأ في الخلفية (قراءة فقط عند المورّد؛ قد يُجمّد منتجات ربحها ضعيف). */
  @RequirePermissions('providers.write', 'catalog.write') @HttpCode(202) @Post('price-watch/run')
  runPriceWatch(@CurrentUser('id') actorId: string) {
    return this.priceWatch.start(actorId);
  }

  /** «أضف كل منتجات المورّد»: إحصاء الكتالوج ونتيجة آخر إضافة. */
  @RequirePermissions('providers.read') @Get('catalog-import')
  catalogImportState() {
    return this.catalogImport.state();
  }

  /** يبدأ في الخلفية: يضيف دفعة من عروض المورّد غير الموجودة عندنا، ظاهرة وبالشراء التلقائي. لا يشتري شيئًا. */
  @RequirePermissions('providers.write', 'catalog.write') @HttpCode(202) @Post('catalog-import/run')
  runCatalogImport(@CurrentUser('id') actorId: string) {
    return this.catalogImport.start(actorId);
  }

  /**
   * يعيد إحصاء كتالوج Reloadly ومقارنة أسعاره بـ GamesDrop الآن، ويعيد الملخص المحفوظ.
   * قراءة فقط عند Reloadly: لا شراء ولا تعديل على المنتجات. null إن لم يكن Reloadly مربوطًا.
   */
  @RequirePermissions('providers.read') @HttpCode(200) @Post('reloadly/census')
  runReloadlyCensus() {
    return this.reloadlyCensus.run();
  }

  /**
   * يربط الآن بطاقات Reloadly المطابقة (الدولة والعملة والقيمة نفسها) بمنتجات GamesDrop كمورّد ثانٍ، ويحدّث
   * حدّ الشراء للروابط الموجودة. لا يشتري شيئًا ولا يغيّر سعرًا ولا يعيد ربط ما فكّه المالك.
   */
  @RequirePermissions('providers.write') @HttpCode(200) @Post('reloadly/link-giftcards')
  linkReloadlyGiftcards() {
    return this.reloadlyGiftcards.run('manual');
  }

  /** The supplier's documented test purchase (GamesDrop offer 999): no real stock, no real money. */
  @RequirePermissions('providers.write') @HttpCode(200) @Post(':id/test-order')
  testOrder(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') actorId: string) {
    return this.setup.testOrder(id, actorId);
  }

  /** Operator retry, optionally pinned to a specific provider. */
  @RequirePermissions('orders.retry') @HttpCode(200) @Post('fulfil/:orderItemId')
  async retry(@Param('orderItemId', ParseUUIDPipe) orderItemId: string, @Body('providerId') providerId?: string) {
    const result = await this.engine.retry(orderItemId, providerId);
    // مثل مسار الطابور: تُعاد حالة الطلب من بنوده، فلا يبقى «فاشلًا» بعد تسليم ناجح
    await this.orders.syncStatus(result.orderId);
    return result;
  }
}
