import type { DatabaseTransaction } from '@xjobs/database';
import { foldPlaceName } from '../places/fold';

/**
 * Raises `factsInputVersion` on the listings in the matched set whose city is one of the
 * country's newly created cities, under any spelling: their facts were built before the city
 * existed, and the raise writes their match request. Only the `city` column is read, so a
 * listing that names the city only in `places` stays. Takes the caller's transaction, so the
 * city and the mark land together; `updatedAt` stays. Returns how many jobs.
 */
export async function bumpNewCityJobs(
  tx: Pick<DatabaseTransaction, 'raw' | 'query'>,
  countryCode: string,
  names: readonly string[],
): Promise<number> {
  // Compared here, not in SQL: `foldPlaceName` stays the one meaning of "the same name".
  const wanted = new Set(names.map(foldPlaceName));
  const cities = await tx.query(
    tx.raw.sql`SELECT DISTINCT city FROM normalized_jobs
        WHERE "countryCode" = ${countryCode}::text AND kind = 'job' AND city IS NOT NULL`
      .returnsRow({ city: 'pg/text@1' })
      .build(),
  );
  const spellings = cities
    .map((r) => r.city as string)
    .filter((city) => wanted.has(foldPlaceName(city)));
  if (spellings.length === 0) return 0;
  const rows = await tx.query(
    // Locked in id order, like every writer of several jobs.
    tx.raw.sql`WITH affected AS MATERIALIZED (
        SELECT j.id
        FROM normalized_jobs j
        WHERE j."countryCode" = ${countryCode}::text AND j.kind = 'job' AND j.city IS NOT NULL
          AND j.city IN (SELECT jsonb_array_elements_text(${JSON.stringify(spellings)}::jsonb))
          AND job_in_match_set(j)
        ORDER BY j.id
        FOR NO KEY UPDATE OF j
      )
      UPDATE normalized_jobs n SET "factsInputVersion" = n."factsInputVersion" + 1
      FROM affected a
      WHERE n.id = a.id
      RETURNING n.id`
      .returnsRow({ id: 'pg/uuid@1' })
      .build(),
  );
  return rows.length;
}
