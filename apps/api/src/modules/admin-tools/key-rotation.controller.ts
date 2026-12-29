import { Controller, Get, HttpCode, Ip, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { KeyRotationService } from './key-rotation.service';

/** تدوير مفتاح التشفير (ENCRYPTION_KEY)، للمالك وحده. */
@ApiTags('admin/security')
@ApiBearerAuth()
@Controller('admin/security/encryption')
export class KeyRotationController {
  constructor(private rotation: KeyRotationService) {}

  @ApiOperation({ summary: 'How much encrypted data is on the current key and how much on the previous one (owner only)' })
  @ApiResponse({ status: 403, description: 'OWNER_ONLY.' })
  @RequirePermissions('settings.manage')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get()
  status(@CurrentUser() actor: AuthUser) {
    return this.rotation.status(actor);
  }

  @ApiOperation({ summary: 'Re-encrypt everything still on the previous key with the current one (owner only, audited)' })
  @ApiResponse({ status: 400, description: 'NO_PREVIOUS_KEY.' })
  @ApiResponse({ status: 403, description: 'OWNER_ONLY.' })
  @RequirePermissions('settings.manage')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @HttpCode(200)
  @Post('reencrypt')
  reencrypt(@CurrentUser() actor: AuthUser, @Req() req: Request, @Ip() ip: string) {
    return this.rotation.reencrypt(actor, { ip, userAgent: req.headers['user-agent'] });
  }
}
