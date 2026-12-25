import type { DatabaseClient, DatabaseService } from 'src/database';
import { PrismaPlaceVocabularyRepository } from 'src/modules/facts/places/place-vocabulary.repository';
import { PrismaFactsRepository } from 'src/modules/facts/repositories/facts.repository';
import { FactsService } from 'src/modules/facts/services/facts.service';
import { PrismaRatesRepository } from 'src/modules/rates/rates.repository';
import { PrismaMatcherRepository } from '../repositories/matcher.repository';
import { MatcherService } from '../services/matcher.service';
import { PrismaMatchCheckRepository } from './match-check.repository';
import { MatchCheckService, type CheckReport } from './match-check.service';
import { inReadOnlyTransaction } from './read-only';

/** The facts' places, without the cities first seen after `citiesSeenBy`. */
class VocabularySeenBy extends PrismaPlaceVocabularyRepository {
  constructor(
    database: DatabaseService,
    private readonly citiesSeenBy?: Date,
  ) {
    super(database);
  }

  override load() {
    return super.load({ citiesSeenBy: this.citiesSeenBy });
  }
}

/** The decision's places, without the same cities. */
class MatcherRepositorySeenBy extends PrismaMatcherRepository {
  constructor(
    database: DatabaseService,
    private readonly citiesSeenBy?: Date,
  ) {
    super(database, new PrismaRatesRepository(database));
  }

  override loadContext() {
    return super.loadContext({ citiesSeenBy: this.citiesSeenBy });
  }
}

/**
 * A matcher that reads the time from `now` everywhere. With `citiesSeenBy` it knows only the
 * cities first seen by then, for the facts and for the decision. Each one keeps what it read to
 * itself, so a shorter city list never reaches another matcher.
 */
export const createMatcher = (
  database: DatabaseService,
  now: () => Date,
  citiesSeenBy?: Date,
): MatcherService => {
  const vocabulary = new VocabularySeenBy(database, citiesSeenBy);
  return new MatcherService(
    new MatcherRepositorySeenBy(database, citiesSeenBy),
    new FactsService(new PrismaFactsRepository(database), vocabulary, now),
    vocabulary,
    () => now().getTime(),
  );
};

/** `now`: the time SQL's `now()` gives on `database`, so both agree on what has expired. */
export const createMatchCheck = (
  database: DatabaseService,
  now: Date,
): MatchCheckService =>
  new MatchCheckService(
    new PrismaMatchCheckRepository(
      database,
      new PrismaMatcherRepository(
        database,
        new PrismaRatesRepository(database),
      ),
    ),
    (opts) => createMatcher(database, () => now, opts?.citiesSeenBy),
  );

export const checkMatches = (
  db: DatabaseClient,
  opts: { recompute: number },
): Promise<CheckReport> =>
  inReadOnlyTransaction(db, (database, now) =>
    createMatchCheck(database, now).run(opts),
  );
