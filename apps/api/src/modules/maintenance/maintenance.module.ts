import { Module } from '@nestjs/common';
import { RetentionService } from './retention.service';
import { RollupService } from './rollup.service';
import { DbSizeService } from './db-size.service';
import { DbSizeController } from './db-size.controller';

@Module({
  controllers: [DbSizeController],
  providers: [RetentionService, RollupService, DbSizeService],
  exports: [RetentionService, RollupService, DbSizeService],
})
export class MaintenanceModule {}
