import { Module } from '@nestjs/common';
import { DatabaseModule } from 'src/database';
import { StorageModule } from '../storage';
import {
  PrismaRetentionRepository,
  RetentionRepository,
} from './retention.repository';
import { RetentionService } from './retention.service';

/** The data-retention sweep. */
@Module({
  imports: [DatabaseModule, StorageModule],
  providers: [
    RetentionService,
    { provide: RetentionRepository, useClass: PrismaRetentionRepository },
  ],
  exports: [RetentionService],
})
export class RetentionModule {}
