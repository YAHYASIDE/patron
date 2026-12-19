import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';

import { AgentPricesController, AgentsAdminController, AgentSelfController } from './agents.controller';
import { CatalogModule } from '../catalog/catalog.module';
import { AgentsService } from './agents.service';
import { AgentSelfService } from './agent-self.service';
import { CommissionsService } from './commissions.service';
import { AGENTS_QUEUE, CommissionsProcessor } from './commissions.processor';

/**
 * Referral agents (المندوبون): accounts and codes, order attribution, the
 * commission lifecycle driven by order events, payouts and statements.
 * The queue is exported so the outbox relay can hand it order events.
 */
@Module({
  imports: [BullModule.registerQueue({ name: AGENTS_QUEUE }), CatalogModule], // CatalogModule: سعر الجملة
  controllers: [AgentsAdminController, AgentSelfController, AgentPricesController],
  providers: [AgentsService, AgentSelfService, CommissionsService, CommissionsProcessor],
  exports: [BullModule, CommissionsService],
})
export class AgentsModule {}
