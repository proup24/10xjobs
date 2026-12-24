import type { DatabaseClient } from '@xjobs/database';
import { deleteJobMatches } from 'src/database/job-matches';
import { archivePostRoleJobs } from 'src/database/role-jobs';

type Raw = DatabaseClient['raw'];

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';

export interface ArchiveResult {
  jobs: number;
  /** Jobs by the status they had before; `none` for a null status. */
  byStatus: Record<string, number>;
  /** Matches of the archived jobs themselves; their role jobs' matches go too, uncounted. */
  matchesDeleted: number;
  /** Role jobs of the archived post jobs, archived with them. */
  roleJobs: number;
}

/**
 * Jobs linked to at least one sighted raw item, none of whose sightings is in
 * a batch of another actor, and not archived yet. Spliced in as `id IN (…)`.
 * Sightings older than 30 days are deleted (data retention), so "seen only by
 * this actor" is judged on the last 30 days.
 */
function archivableIds(raw: Raw, actor: string) {
  return raw.sql`SELECT j.id FROM normalized_jobs j
    WHERE j."processingStatus" IS DISTINCT FROM 'archived'
      AND EXISTS (
        SELECT 1 FROM normalized_job_sources s
        JOIN raw_item_sightings x ON x."rawItemId" = s."rawItemId"
        JOIN collection_batches b ON b.id = x."batchId"
        WHERE s."jobId" = j.id AND b.actor = ${actor}::text)
      AND NOT EXISTS (
        SELECT 1 FROM normalized_job_sources s
        JOIN raw_item_sightings x ON x."rawItemId" = s."rawItemId"
        JOIN collection_batches b ON b.id = x."batchId"
        WHERE s."jobId" = j.id AND b.actor <> ${actor}::text)`.returnsRow({
    id: UUID,
  });
}

/**
 * Archives every job whose sources were seen only in batches of `actor`: the
 * job leaves the processor and the matcher, and its `job_matches` rows are
 * deleted; an archived post job's role jobs are archived too, and lose theirs.
 * One transaction, so a failure leaves nothing half-archived. With `dryRun`
 * nothing is written and the counts say what would change. Already archived
 * jobs are skipped, so a second run archives nothing.
 */
export async function archiveActorJobs(
  db: DatabaseClient,
  actor: string,
  opts: { dryRun: boolean },
): Promise<ArchiveResult> {
  return db.transaction(async (tx) => {
    const { raw } = tx;
    const rows = await tx.query(
      raw.sql`SELECT COALESCE("processingStatus", 'none') AS status
        FROM normalized_jobs WHERE id IN (${archivableIds(raw, actor)})`
        .returnsRow({ status: TEXT })
        .build(),
    );
    const byStatus: Record<string, number> = {};
    for (const r of rows) {
      const status = r.status as string;
      byStatus[status] = (byStatus[status] ?? 0) + 1;
    }
    const jobs = rows.length;
    if (jobs === 0) return { jobs, byStatus, matchesDeleted: 0, roleJobs: 0 };

    if (opts.dryRun) {
      const counted = await tx.query(
        raw.sql`SELECT id FROM job_matches
          WHERE "jobId" IN (${archivableIds(raw, actor)})`
          .returnsRow({ id: UUID })
          .build(),
      );
      const roles = await tx.query(
        raw.sql`SELECT id FROM normalized_jobs
          WHERE kind = 'post_role'
            AND "processingStatus" IS DISTINCT FROM 'archived'
            AND "parentJobId" IN (${archivableIds(raw, actor)})`
          .returnsRow({ id: UUID })
          .build(),
      );
      return {
        jobs,
        byStatus,
        matchesDeleted: counted.length,
        roleJobs: roles.length,
      };
    }

    // The status first, then the matches: a decision the matcher saves meanwhile
    // is deleted too. `currentExtractionId` stays for the record.
    const archived = await tx.query(
      raw.sql`UPDATE normalized_jobs
        SET "processingStatus" = 'archived', "processingError" = NULL,
          "processingStartedAt" = NULL, "updatedAt" = now()
        WHERE id IN (${archivableIds(raw, actor)}) RETURNING id`
        .returnsRow({ id: UUID })
        .build(),
    );
    const ids = archived.map((r) => r.id as string);
    const matchesDeleted = await deleteJobMatches(tx, ids);
    // Role jobs have no sources, so archivableIds never picks them: they go
    // with their post job. Only post ids have role jobs; the rest match none.
    const roleJobs = await archivePostRoleJobs(tx, ids);
    return { jobs, byStatus, matchesDeleted, roleJobs };
  });
}
