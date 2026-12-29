import { Module } from '@nestjs/common';

import { WhatsappAdminController, WhatsappWebhookController } from './whatsapp.controller';
import { WhatsappService } from './whatsapp.service';

@Module({
  controllers: [WhatsappWebhookController, WhatsappAdminController],
  providers: [WhatsappService],
})
export class WhatsappModule {}
