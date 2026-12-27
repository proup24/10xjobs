import { Module } from '@nestjs/common';
import { DatabaseModule, DatabaseService } from 'src/database';
import { FactsModule } from 'src/modules/facts';
import { RatesModule } from 'src/modules/rates';
import {
  CheckRunsRepository,
  PrismaCheckRunsRepository,
} from './check/check-runs.repository';
import { ScheduledMatchCheck } from './check/scheduled-check';
import {
  MatcherRepository,
  PrismaMatcherRepository,
} from './repositories/matcher.repository';
import {
  MatchRequestsRepository,
  PrismaMatchRequestsRepository,
} from './requests/match-requests.repository';
import { MatcherService } from './services/matcher.service';

/** Decides processed jobs, from their combined facts, against published profiles and stores the results. */
@Module({
  imports: [DatabaseModule, FactsModule, RatesModule],
  providers: [
    MatcherService,
    { provide: MatcherRepository, useClass: PrismaMatcherRepository },
    {
      provide: MatchRequestsRepository,
      useClass: PrismaMatchRequestsRepository,
    },
    { provide: CheckRunsRepository, useClass: PrismaCheckRunsRepository },
    {
      provide: ScheduledMatchCheck,
      inject: [DatabaseService, CheckRunsRepository],
      useFactory: (database: DatabaseService, runs: CheckRunsRepository) =>
        new ScheduledMatchCheck(database, runs),
    },
  ],
  exports: [
    MatcherService,
    MatcherRepository,
    MatchRequestsRepository,
    ScheduledMatchCheck,
  ],
})
export class MatcherModule {}
