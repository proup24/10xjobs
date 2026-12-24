import type { DatabaseClient } from '@xjobs/database';
import type { DatabaseService } from 'src/database';

/**
 * Runs `work` in one read-only transaction, and refuses when it is not. A transaction, not a
 * read-only session: the hosted pooler may hand a session's setting on to the live engine.
 *
 * At the default isolation each statement sees what is committed by then, but SQL's `now()`
 * stays at the start. `work` gets that time, for the code that reads a clock of its own.
 */
export function inReadOnlyTransaction<T>(
  db: DatabaseClient,
  work: (database: DatabaseService, now: Date) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      tx.raw.sql`SET TRANSACTION READ ONLY`.affectedCount().build(),
    );
    const [mode] = await tx.query(
      tx.raw.sql`SHOW transaction_read_only`
        .returnsRow({ transaction_read_only: 'pg/text@1' })
        .build(),
    );
    if (mode?.transaction_read_only !== 'on')
      throw new Error('The transaction is not read-only; nothing was checked');
    const [start] = await tx.query(
      tx.raw.sql`SELECT now() AS now`
        .returnsRow({ now: 'pg/timestamptz-date@1' })
        .build(),
    );
    // The reads the check makes use only `raw`, `query` and `orm`, which a transaction has too.
    const database = { db: tx } as unknown as DatabaseService;
    return work(database, start.now as Date);
  });
}
