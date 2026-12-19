import { Body, Controller, Get, Header, HttpCode, Ip, Param, ParseUUIDPipe, Post, Query, Req, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';

import { OrdersService } from './orders.service';
import { QuotesService } from './quotes.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { Idempotent } from '../../common/idempotency/idempotent.decorator';
import { IdempotencyInterceptor } from '../../common/idempotency/idempotency.interceptor';
import { CreateOrderDto, CreateQuoteDto, QueryOrdersDto, ManualFulfilDto, DeliverClosingSupplierDto } from './dto/order.dto';

@ApiBearerAuth()
@ApiTags('checkout')
@Controller('checkout')
@UseInterceptors(IdempotencyInterceptor)
export class CheckoutController {
  constructor(private quotes: QuotesService, private orders: OrdersService) {}

  @ApiOperation({
    summary: 'Create a checkout quote',
    description:
      'Freezes sell price, provider cost, FX rate and tax for 15 minutes. ' +
      'The resulting order is built from these frozen values and performs no ' +
      'pricing arithmetic of its own.',
  })
  @ApiResponse({ status: 201, description: 'Quote created; binding for 15 minutes.' })
  @ApiResponse({ status: 400, description: 'OUT_OF_STOCK, FX_RATE_UNAVAILABLE or validation failure.' })
  // Quotes are cheap individually but each one is rows in two tables; this
  // stops a client loop from filling the table between sweeper runs.
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('quotes')
  createQuote(@CurrentUser('id') userId: string, @Body() dto: CreateQuoteDto, @Ip() ip: string) {
    return this.quotes.create(userId, dto, ip);
  }

  @Get('quotes/:id')
  getQuote(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.quotes.findOne(id, userId);
  }

  @ApiOperation({
    summary: 'Create an order from a quote',
    description:
      'Consumes the quote and copies every monetary value verbatim. Requires ' +
      'an Idempotency-Key; a replay returns the original order rather than ' +
      'creating a second one.',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '8–200 chars, unique per intent.' })
  @ApiResponse({ status: 201, description: 'Order created, awaiting payment.' })
  @ApiResponse({ status: 400, description: 'QUOTE_EXPIRED or QUOTE_CONSUMED.' })
  @ApiResponse({ status: 409, description: 'IDEMPOTENCY_KEY_MISMATCH or REQUEST_IN_PROGRESS.' })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Idempotent()
  @Post('orders')
  createOrder(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateOrderDto,
    @Req() req: Request,
    @Ip() ip: string,
  ) {
    return this.orders.createFromQuote(userId, dto.quoteId, { ip, userAgent: req.headers['user-agent'] });
  }
}

@ApiBearerAuth()
@ApiTags('orders')
@Controller('orders')
export class OrdersController {
  constructor(private orders: OrdersService) {}

  @Get()
  findMine(@CurrentUser('id') userId: string, @Query() query: QueryOrdersDto) {
    return this.orders.findAllForUser(userId, query);
  }

  @Get(':id')
  findOne(@CurrentUser('id') userId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.orders.findOne(id, userId);
  }

  @ApiOperation({
    summary: 'Reveal a delivered code',
    description:
      'Decrypts and returns the delivered value. Separate from the order ' +
      'payload so codes do not sit in list responses, logs or browser caches. ' +
      'Every call is written to the audit log.',
  })
  @ApiResponse({ status: 403, description: 'The order belongs to another account.' })
  // Tightly limited: this is the endpoint that returns the actual goods.
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(200)
  @Post('items/:itemId/reveal')
  reveal(@CurrentUser('id') userId: string, @Param('itemId') itemId: string) {
    return this.orders.revealResult(itemId, userId);
  }
}

@ApiBearerAuth()
@ApiTags('admin/orders')
@Controller('admin/orders')
export class OrdersAdminController {
  constructor(private orders: OrdersService) {}

  @RequirePermissions('orders.read') @Get()
  findAll(@Query() query: QueryOrdersDto) {
    return this.orders.findAllAdmin(query);
  }

  /** What needs the owner now: failed or late deliveries, transfers waiting, payments taken twice. */
  @RequirePermissions('orders.read') @Get('attention')
  attention() {
    return this.orders.attention();
  }

  @RequirePermissions('orders.read') @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.orders.findOneAdmin(id);
  }

  /** Deliver a paid item by hand: the codes are encrypted and the customer reveals them. */
  @RequirePermissions('orders.fulfil_manual') @HttpCode(200) @Post(':id/items/:itemId/deliver')
  deliver(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: ManualFulfilDto,
    @CurrentUser('id') actorId: string,
  ) {
    return this.orders.deliverManually(id, itemId, dto, actorId);
  }

  /**
   * «سلّم يدويًا وأغلق طلب المورّد»: المورّد نفّذ الطلب لكن أكواده ناقصة أو عالقة، فيسلّم الموظف بنفسه ويُغلق
   * الطلب المفتوح بسبب مكتوب مدقَّق. بلا طلب مفتوح يعمل كالتسليم اليدوي العادي. التسليم اليدوي العادي يبقى 409.
   */
  @RequirePermissions('orders.retry', 'orders.fulfil_manual') @HttpCode(200) @Post(':id/items/:itemId/deliver-closing-supplier-order')
  deliverClosingSupplierOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: DeliverClosingSupplierDto,
    @CurrentUser('id') actorId: string,
  ) {
    const { note, ...delivery } = dto;
    return this.orders.deliverManually(id, itemId, delivery, actorId, { note: note.trim() });
  }

  /** Codes stocked after the order was paid: hand them out now. */
  @RequirePermissions('orders.fulfil_manual') @HttpCode(200) @Post(':id/deliver-from-stock')
  async deliverFromStock(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') actorId: string) {
    const delivered = await this.orders.deliverFromStock(id, actorId);
    return { delivered, order: await this.orders.findOneAdmin(id) };
  }

  /**
   * «المورّد أكّد عدم التنفيذ»: يُغلق شراءً بقي معلّقًا عند المورّد ويجعل البند فاشلًا، فيعمل بعده
   * الاسترجاع أو الشراء من جديد. صلاحيتا «إعادة المحاولة» و«التسليم اليدوي» معًا.
   */
  @RequirePermissions('orders.retry', 'orders.fulfil_manual') @HttpCode(200) @Post(':id/items/:itemId/close-supplier-order')
  closeSupplierOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @CurrentUser('id') actorId: string,
    @Body('note') note?: string,
  ) {
    return this.orders.closeSupplierOrder(id, itemId, actorId, typeof note === 'string' ? note : undefined);
  }

  /**
   * أكواد مورّد محجوزة: وصلت بعد أن سُلّم البند أو استُرجع (اشتباه دفع مزدوج). كشفها مدقَّق، ويحتاج
   * صلاحيتي «التسليم اليدوي» و«مخزون الأكواد» معًا.
   */
  // يعيد أكوادًا مفكوكة: لا تُخزَّن في أي ذاكرة وسيطة، ومعدّل محدود كنقطة كشف أكواد الزبون
  @Throttle({ default: { limit: 20, ttl: 60_000 } }) @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('orders.fulfil_manual', 'codes.manage') @HttpCode(200) @Post(':id/items/:itemId/held-results/reveal')
  revealHeldResults(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @CurrentUser('id') actorId: string,
  ) {
    return this.orders.revealHeldResults(id, itemId, actorId);
  }

  @RequirePermissions('orders.cancel') @HttpCode(200) @Post(':id/cancel')
  cancel(@Param('id') id: string, @Body('reason') reason: string, @CurrentUser('id') actorId: string) {
    return this.orders.cancelUnpaid(id, reason ?? 'Cancelled by staff', actorId);
  }
}
