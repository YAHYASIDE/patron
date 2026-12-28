import {
  BadRequestException, Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Res, ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { CategoriesService } from './categories.service';
import { GamesService } from './games.service';
import { ProductsService, STORE_BUSY_RETRY_AFTER_S } from './products.service';
import { MARGIN_MAX, MARGIN_MIN } from '../providers/price-follow';
import { PricingService } from './pricing.service';
import { CodeStockService } from './code-stock.service';
import { Public } from '../../common/decorators/public.decorator';
import { DeferredSettingsService } from './deferred-settings.service';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import {
  AddCodesDto, CreateCategoryDto, CreateGameDto, CreateProductDto, FULL_PAGE_MAX, PriceLockDto, ProductMarginDto,
  PublicProductsQueryDto, QueryCatalogDto, storeViewQuery, UpdateCategoryDto, UpdateGameDto, UpdateProductDto, AdminQueryProductsDto,
} from './dto/catalog.dto';

// ─────────────── Storefront (public) ───────────────

/**
 * The public catalogue is the same for everyone and changes when the owner
 * edits it, so browsers and the edge may keep it a minute and refresh it in
 * the background for five more. A price change shows within a minute; the
 * quote always reprices from the database, so a cached price is never charged.
 */
const CATALOG_CACHE = 'public, max-age=60, stale-while-revalidate=300';

@ApiTags('catalog')
@Public()
@Controller('catalog')
export class CatalogPublicController {
  constructor(
    private categories: CategoriesService,
    private games: GamesService,
    private products: ProductsService,
    private pricing: PricingService,
    private deferred: DeferredSettingsService,
  ) {}

  /** التسليم المؤجَّل كما يراه الزبون: هل يعمل، ومهلة «يُسلَّم خلال…» التي ضبطها المالك. لا حدود ولا أحمال. */
  @Header('Cache-Control', CATALOG_CACHE) @Get('deferred-delivery')
  async deferredDelivery() {
    const s = await this.deferred.settings();
    return { enabled: s.enabled, timeoutMinutes: s.timeoutMinutes };
  }

  @Header('Cache-Control', CATALOG_CACHE) @Get('currencies') currencies() { return this.pricing.listCurrencies(); }

  @Header('Cache-Control', CATALOG_CACHE) @Get('categories') categoryTree() { return this.categories.findTree(); }

  @Header('Cache-Control', CATALOG_CACHE) @Get('categories/:idOrSlug') category(@Param('idOrSlug') idOrSlug: string) {
    return this.categories.findOne(idOrSlug);
  }

  @Header('Cache-Control', CATALOG_CACHE) @Get('games') gameList(@Query() query: QueryCatalogDto) { return this.games.findAll(query); }

  @Header('Cache-Control', CATALOG_CACHE) @Get('games/:idOrSlug') game(@Param('idOrSlug') idOrSlug: string) { return this.games.findOne(idOrSlug, true); }

  /** علامات بطاقات الدول الأخرى (بطاقة لكل علامة)؛ بطاقاتها بـ products?category=intl-cards&brand=<key>. */
  @Header('Cache-Control', CATALOG_CACHE) @Get('card-brands') cardBrands(@Query() query: QueryCatalogDto) {
    return this.products.cardBrands(query);
  }

  /** مناطق علامة واحدة (عالمي، أوروبا، ثم الدول) مع عدد ما في كل منطقة. */
  @Header('Cache-Control', CATALOG_CACHE) @Get('card-brands/:key/areas') brandAreas(@Param('key') key: string, @Query() query: QueryCatalogDto) {
    if (!/^[a-z0-9-]{1,80}$/.test(key)) throw new BadRequestException('Invalid brand');
    return this.products.brandAreas(key, query.category);
  }

  @Header('Cache-Control', CATALOG_CACHE) @Get('products')
  productList(@Query() query: PublicProductsQueryDto, @Res({ passthrough: true }) res?: Response) {
    // view=store: الحقول التي يقرؤها المتجر، بصفحات كبيرة مخزّنة قليلًا في الخادم، وبشروط المتجر وحدها
    if (query.view === 'store') {
      const store = storeViewQuery(query);
      if ('error' in store) throw new BadRequestException(store.error);
      return this.products.findStorePage(store).catch((e: unknown) => {
        // 503 «الكتالوج مشغول»: يقول للمتجر متى يعيد (يحترم Retry-After) بدل أن يعيد فورًا
        if (e instanceof ServiceUnavailableException) res?.setHeader('Retry-After', String(STORE_BUSY_RETRY_AFTER_S));
        throw e;
      });
    }
    // العرض الكامل يبقى بحده القديم (100)، فلا يُطلب الكتالوج كله بحقوله كلها في طلب واحد
    if (query.limit > FULL_PAGE_MAX) throw new BadRequestException(`limit must not be greater than ${FULL_PAGE_MAX}`);
    return this.products.findAllPublic(query);
  }

  @Header('Cache-Control', CATALOG_CACHE) @Get('products/:idOrSku') product(@Param('idOrSku') idOrSku: string, @Query('currency') currency?: string) {
    return this.products.findOnePublic(idOrSku, currency);
  }
}

// ─────────────── Admin ───────────────

@ApiBearerAuth()
@ApiTags('admin/catalog')
@Controller('admin/catalog')
export class CatalogAdminController {
  constructor(
    private categories: CategoriesService,
    private games: GamesService,
    private products: ProductsService,
    private codes: CodeStockService,
  ) {}

  // Categories
  @RequirePermissions('catalog.read') @Get('categories')
  listCategories() { return this.categories.findAll(); }

  @RequirePermissions('catalog.write') @Post('categories')
  createCategory(@Body() dto: CreateCategoryDto, @CurrentUser('id') actorId: string) {
    return this.categories.create(dto, actorId);
  }

  @RequirePermissions('catalog.write') @Patch('categories/:id')
  updateCategory(@Param('id') id: string, @Body() dto: UpdateCategoryDto, @CurrentUser('id') actorId: string) {
    return this.categories.update(id, dto, actorId);
  }

  @RequirePermissions('catalog.delete') @Delete('categories/:id')
  removeCategory(@Param('id') id: string, @CurrentUser('id') actorId: string) {
    return this.categories.remove(id, actorId);
  }

  // Games
  @RequirePermissions('catalog.read') @Get('games')
  listGames(@Query() query: QueryCatalogDto) { return this.games.findAll(query, true); }

  @RequirePermissions('catalog.write') @Post('games')
  createGame(@Body() dto: CreateGameDto, @CurrentUser('id') actorId: string) {
    return this.games.create(dto, actorId);
  }

  @RequirePermissions('catalog.write') @Patch('games/:id')
  updateGame(@Param('id') id: string, @Body() dto: UpdateGameDto, @CurrentUser('id') actorId: string) {
    return this.games.update(id, dto, actorId);
  }

  @RequirePermissions('catalog.delete') @Delete('games/:id')
  removeGame(@Param('id') id: string, @CurrentUser('id') actorId: string) {
    return this.games.remove(id, actorId);
  }

  // Products
  @RequirePermissions('catalog.read') @Get('products')
  listProducts(@Query() query: AdminQueryProductsDto) { return this.products.findAllAdmin(query); }

  @RequirePermissions('catalog.read') @Get('products/:id')
  product(@Param('id', ParseUUIDPipe) id: string) { return this.products.findOneAdmin(id); }

  @RequirePermissions('catalog.write') @Post('products')
  createProduct(@Body() dto: CreateProductDto, @CurrentUser('id') actorId: string) {
    return this.products.create(dto, actorId);
  }

  // Price and cost edits are separately gated from ordinary catalog edits.
  @RequirePermissions('catalog.write', 'catalog.pricing') @Patch('products/:id')
  updateProduct(@Param('id') id: string, @Body() dto: UpdateProductDto, @CurrentUser('id') actorId: string) {
    return this.products.update(id, dto, actorId);
  }

  // «تجميد سعر البيع»: الفحص اليومي لا يغيّر سعر هذا المنتج، ويوقف بيعه إن بلغ سعر الشراء سعر البيع
  @RequirePermissions('catalog.write', 'catalog.pricing') @Patch('products/:id/price-lock')
  setPriceLock(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PriceLockDto, @CurrentUser('id') actorId: string) {
    return this.products.setPriceLock(id, dto.locked, actorId);
  }

  // معاينة الهامش قبل حفظه (لا كتابة): السعر الجديد بالدولار والأوقية، وهل ينخفض
  @RequirePermissions('catalog.write', 'catalog.pricing') @Get('products/:id/margin')
  previewMargin(@Param('id', ParseUUIDPipe) id: string, @Query('marginPercent') raw?: string) {
    const n = raw === undefined || raw === '' ? null : Number(raw);
    if (n !== null && !(Number.isFinite(n) && n >= MARGIN_MIN && n <= MARGIN_MAX)) {
      throw new BadRequestException({ error: 'MARGIN_INVALID', message: 'الهامش رقم بين 1 و500.' });
    }
    return this.products.previewMargin(id, n === null ? null : Math.round(n * 100) / 100);
  }

  // هامش الربح لهذا المنتج: يعيد تسعيره فورًا (ما لم يكن سعره مجمّدًا)، ويتبعه الفحص الليلي عند غلاء المورّد
  @RequirePermissions('catalog.write', 'catalog.pricing') @Patch('products/:id/margin')
  setMargin(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductMarginDto, @CurrentUser('id') actorId: string) {
    return this.products.setMargin(id, dto.marginPercent ?? null, actorId);
  }

  @RequirePermissions('catalog.delete') @Delete('products/:id')
  removeProduct(@Param('id') id: string, @CurrentUser('id') actorId: string) {
    return this.products.remove(id, actorId);
  }

  // Codes in stock: delivered automatically once an order is paid
  @RequirePermissions('codes.manage') @Get('products/:id/codes')
  codeStock(@Param('id', ParseUUIDPipe) id: string) {
    return this.codes.summary(id);
  }

  @RequirePermissions('codes.manage') @Post('products/:id/codes')
  addCodes(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AddCodesDto, @CurrentUser('id') actorId: string) {
    return this.codes.add(id, dto, actorId);
  }

  @RequirePermissions('codes.manage') @Delete('products/:id/codes/:codeId')
  removeCode(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('codeId', ParseUUIDPipe) codeId: string,
    @CurrentUser('id') actorId: string,
  ) {
    return this.codes.remove(id, codeId, actorId);
  }
}
