import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { JOB_FACT_INPUT_COLUMNS } from '@xjobs/database/matches';
import { DatabaseService } from 'src/database';
import type { JobFactsDocument } from '../schema/facts';
import type { FactConflict } from '../rules/combine';
import type { PlaceEntry } from '../../ingest/normalize/merge';
import type { ListingRow } from '../rules/listing';

export interface FactsInputs {
  extractionId: string;
  /** The stored `job_extractions.data`, not yet parsed. */
  extraction: unknown;
  schemaVersion: number;
  /** The extraction's `createdAt`: which reading of place strictness it had. */
  extractedAt: Date;
  /** The job row's `updatedAt` as read. */
  jobUpdatedAt: Date;
  /** The job's `factsInputVersion`, read with the other inputs. */
  inputVersion: number;
  listing: ListingRow;
  /** `normalized_jobs.descriptionText`: the posting's languages are detected from it. */
  descriptionText: string | null;
}

export interface SavedFacts {
  jobId: string;
  extractionId: string;
  /** The job's `updatedAt` when its inputs were loaded; information only. */
  builtAt: Date;
  /**
   * The job's `factsInputVersion` when its inputs were loaded, so an ingest change between the
   * load and the save leaves the facts stale.
   */
  inputVersion: number;
  factsVersion: number;
  factsHash: string;
  facts: JobFactsDocument;
  closed: boolean;
  conflicts: FactConflict[];
}

/**
 * What a listing change must raise `factsInputVersion` on (the triggers): a field added to
 * the listing fails the build here until they watch it.
 */
type Watched = (typeof JOB_FACT_INPUT_COLUMNS)[number] | 'places' | 'expiresAt';
type Read = keyof ListingRow | 'descriptionText';
type Assert<T extends true> = T;
export type ListingInputsAreWatched = Assert<
  [Read, Watched] extends [Watched, Read] ? true : false
>;

/** Every read and write the facts build makes. */
export abstract class FactsRepository {
  /** The job's current extraction and its listing columns; null without a current extraction. */
  abstract loadInputs(jobId: string): Promise<FactsInputs | null>;
  /** The stored hash and version, never the build time. */
  abstract current(
    jobId: string,
  ): Promise<{ factsHash: string; factsVersion: number } | null>;
  /** Upserts the facts row (always setting `builtAt`) and replaces the job's conflicts in one transaction. */
  abstract save(row: SavedFacts): Promise<void>;
  /**
   * Marks stale (`builtAt = '-infinity'`) the facts of jobs listed in a country (their
   * country column or any entry of their `places`), or whose openings name it (a country place, or a city place in it); returns how many.
   */
  abstract markStale(where: { countryCode: string }): Promise<number>;
}

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';
const INT = 'pg/int4@1';
const JSONB = 'pg/jsonb@1';
const TIMESTAMP = 'pg/timestamptz-date@1';

const WORKPLACE = new Set(['remote', 'hybrid', 'onsite']);

@Injectable()
export class PrismaFactsRepository extends FactsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  private get db() {
    return this.database.db;
  }

  async loadInputs(jobId: string): Promise<FactsInputs | null> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT e.id AS "extractionId", e."schemaVersion", e.data,
          e."createdAt" AS "extractedAt",
          j."workplaceType", j."countryCode", j."regionCode", j.city, j."geoId",
          j.location, j."salaryMin", j."salaryMax", j."salaryCurrency",
          j."salaryPeriod", j."salaryProvidedByEmployer", j."experienceLevel",
          j."contractType", j."expiresAt", j."updatedAt", j."descriptionText", j.places,
          j."factsInputVersion"
        FROM normalized_jobs j JOIN job_extractions e ON e.id = j."currentExtractionId"
        WHERE j.id = ${jobId}::uuid`
        .returnsRow({
          extractionId: UUID,
          schemaVersion: INT,
          data: JSONB,
          extractedAt: TIMESTAMP,
          workplaceType: TEXT,
          countryCode: TEXT,
          regionCode: TEXT,
          city: TEXT,
          geoId: TEXT,
          location: TEXT,
          salaryMin: INT,
          salaryMax: INT,
          salaryCurrency: TEXT,
          salaryPeriod: TEXT,
          salaryProvidedByEmployer: BOOL,
          experienceLevel: TEXT,
          contractType: TEXT,
          expiresAt: TIMESTAMP,
          updatedAt: TIMESTAMP,
          descriptionText: TEXT,
          places: JSONB,
          factsInputVersion: INT,
        })
        .build(),
    );
    if (!row) return null;
    const workplace = row.workplaceType as string | null;
    return {
      extractionId: row.extractionId as string,
      extraction: row.data,
      schemaVersion: row.schemaVersion as number,
      extractedAt: row.extractedAt as Date,
      jobUpdatedAt: row.updatedAt as Date,
      inputVersion: row.factsInputVersion as number,
      descriptionText: row.descriptionText as string | null,
      listing: {
        workplaceType:
          workplace !== null && WORKPLACE.has(workplace)
            ? (workplace as ListingRow['workplaceType'])
            : null,
        countryCode: row.countryCode as string | null,
        regionCode: row.regionCode as string | null,
        city: row.city as string | null,
        geoId: row.geoId as string | null,
        location: row.location as string | null,
        salaryMin: row.salaryMin as number | null,
        salaryMax: row.salaryMax as number | null,
        salaryCurrency: row.salaryCurrency as string | null,
        salaryPeriod: row.salaryPeriod as string | null,
        salaryProvidedByEmployer: row.salaryProvidedByEmployer as
          | boolean
          | null,
        experienceLevel: row.experienceLevel as string | null,
        contractType: row.contractType as string | null,
        places: Array.isArray(row.places) ? (row.places as PlaceEntry[]) : null,
        expiresAt: row.expiresAt as Date | null,
      },
    };
  }

  async current(
    jobId: string,
  ): Promise<{ factsHash: string; factsVersion: number } | null> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT "factsHash", "factsVersion" FROM job_facts
        WHERE "jobId" = ${jobId}::uuid`
        .returnsRow({ factsHash: TEXT, factsVersion: INT })
        .build(),
    );
    return row
      ? {
          factsHash: row.factsHash as string,
          factsVersion: row.factsVersion as number,
        }
      : null;
  }

  async save(row: SavedFacts): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(
        tx.raw.sql`INSERT INTO job_facts
            ("jobId", "extractionId", "factsVersion", "factsHash", facts, closed, "inputVersion",
             "builtAt", "createdAt", "updatedAt")
          VALUES (${row.jobId}::uuid, ${row.extractionId}::uuid, ${row.factsVersion}::int,
            ${row.factsHash}::text, ${JSON.stringify(row.facts)}::jsonb, ${row.closed}::boolean,
            ${row.inputVersion}::int, ${row.builtAt.toISOString()}::timestamptz, now(), now())
          ON CONFLICT ("jobId") DO UPDATE SET
            "extractionId" = EXCLUDED."extractionId", "factsVersion" = EXCLUDED."factsVersion",
            "factsHash" = EXCLUDED."factsHash", facts = EXCLUDED.facts, closed = EXCLUDED.closed,
            "inputVersion" = EXCLUDED."inputVersion", "builtAt" = EXCLUDED."builtAt",
            "updatedAt" = now()`
          .affectedCount()
          .build(),
      );
      await tx.execute(
        tx.raw
          .sql`DELETE FROM job_fact_conflicts WHERE "jobId" = ${row.jobId}::uuid`
          .affectedCount()
          .build(),
      );
      for (const c of row.conflicts)
        await tx.execute(
          tx.raw.sql`INSERT INTO job_fact_conflicts
              (id, "jobId", "extractionId", field, "listingValue", "descriptionValue", quote, winner)
            VALUES (${randomUUID()}::uuid, ${row.jobId}::uuid, ${row.extractionId}::uuid,
              ${c.field}::text, ${JSON.stringify(c.listingValue ?? null)}::jsonb,
              ${JSON.stringify(c.descriptionValue ?? null)}::jsonb, ${c.quote}::text, ${c.winner}::text)`
            .affectedCount()
            .build(),
        );
    });
  }

  async markStale(where: { countryCode: string }): Promise<number> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`UPDATE job_facts f SET "builtAt" = '-infinity', "updatedAt" = now()
        FROM normalized_jobs j
        WHERE j.id = f."jobId"
          AND (j."countryCode" = ${where.countryCode}::text
            OR (jsonb_typeof(j.places) = 'array' AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(j.places) e
              WHERE e->>'countryCode' = ${where.countryCode}::text))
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
              END = ${where.countryCode}::text))
        RETURNING f."jobId"`
        .returnsRow({ jobId: UUID })
        .build(),
    );
    return rows.length;
  }
}
