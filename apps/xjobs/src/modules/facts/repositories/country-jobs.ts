import type { DatabaseTransaction } from '@xjobs/database';

/**
 * Raises `factsInputVersion` on the jobs with facts that a city change can move: listed in the
 * country (its country column or any entry of its `places`), or whose facts name it (a country
 * place, or a city place in it). Their facts are then stale, and a job in the matched set gets
 * a match request. Takes the caller's transaction, so the change and the mark land together;
 * `updatedAt` stays, the listing did not change. Returns how many jobs.
 */
export async function bumpCountryJobs(
  tx: Pick<DatabaseTransaction, 'raw' | 'query'>,
  countryCode: string,
): Promise<number> {
  const rows = await tx.query(
    // Locked in id order: this can touch thousands of rows while ingest writes them.
    tx.raw.sql`WITH affected AS MATERIALIZED (
        SELECT j.id
        FROM normalized_jobs j JOIN job_facts f ON f."jobId" = j.id
        WHERE j."countryCode" = ${countryCode}::text
          OR (jsonb_typeof(j.places) = 'array' AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(j.places) e
            WHERE e->>'countryCode' = ${countryCode}::text))
          -- Every place the vocabulary resolved: office places, hiring scope places (facts
          -- built before scopes have none) and the company's places.
          OR EXISTS (
            SELECT 1
            FROM (
              SELECT pl
                FROM jsonb_array_elements(f.facts->'openings') o,
                  jsonb_array_elements(COALESCE(o->'places', '[]'::jsonb)) pl
              UNION ALL
              SELECT pl
                FROM jsonb_array_elements(f.facts->'openings') o,
                  jsonb_array_elements(COALESCE(o->'scope'->'places', '[]'::jsonb)) pl
              UNION ALL
              SELECT pl
                FROM jsonb_array_elements(COALESCE(f.facts->'companyLocation'->'places', '[]'::jsonb)) pl
            ) x(pl)
            WHERE CASE pl->>'kind'
              WHEN 'country' THEN pl->>'code'
              WHEN 'city' THEN pl->>'countryCode'
            END = ${countryCode}::text)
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
