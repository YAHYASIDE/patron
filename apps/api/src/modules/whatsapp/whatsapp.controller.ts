import { Body, Controller, Get, Header, Headers, HttpCode, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsInt, IsString, Length, Max, Min } from 'class-validator';
import { Request } from 'express';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { WhatsappService } from './whatsapp.service';

export class WhatsappReplyDto {
  @IsBoolean() enabled!: boolean;
  @IsString() @Length(1, 900) welcome!: string;
  @IsInt() @Min(1) @Max(100_000) monthlyCap!: number;
}

@ApiTags('webhooks')
@Public()
@Controller('webhooks/whatsapp')
export class WhatsappWebhookController {
  constructor(private whatsapp: WhatsappService) {}

  @ApiOperation({ summary: 'Meta webhook verification' })
  @Get()
  @Header('Content-Type', 'text/plain')
  verify(@Query() query: Record<string, unknown>) {
    return this.whatsapp.verify(query['hub.mode'], query['hub.verify_token'], query['hub.challenge']);
  }

  @ApiOperation({ summary: 'Incoming WhatsApp messages (signature checked against the raw body)' })
  // Meta تعيد إرسال ما تأخّر دفعة واحدة، والتوقيع هو الحماية
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @HttpCode(200)
  @Post()
  receive(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Body() body: unknown,
  ) {
    return this.whatsapp.receive(req.rawBody, signature, body);
  }
}

@ApiBearerAuth()
@ApiTags('admin/shop')
@Controller('admin/shop/whatsapp-reply')
export class WhatsappAdminController {
  constructor(private whatsapp: WhatsappService) {}

  @RequirePermissions('settings.manage')
  @Get()
  state() {
    return this.whatsapp.state();
  }

  @RequirePermissions('settings.manage')
  @Put()
  save(@Body() dto: WhatsappReplyDto, @CurrentUser('id') actorId: string) {
    return this.whatsapp.save(dto, actorId);
  }
}
