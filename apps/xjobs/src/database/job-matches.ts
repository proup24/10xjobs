import type { DatabaseTransaction } from '@xjobs/database';

/**
 * Deletes every profile's match on these jobs; returns how many. Called in the
 * transaction that merges or archives the jobs, after their rows are updated, or
 * in one that locked jobs already merged or archived (the scheduled match check):
 * the matcher locks a job before it saves a decision, so it either committed
 * first and is deleted here, or waits and then sees the job is gone.
 */
export async function deleteJobMatches(
  tx: Pick<DatabaseTransaction, 'raw' | 'query'>,
  jobIds: readonly string[],
): Promise<number> {
  if (jobIds.length === 0) return 0;
  const rows = await tx.query(
    tx.raw.sql`DELETE FROM job_matches
      WHERE "jobId" = ANY(ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(jobIds)}::jsonb))::uuid[])
      RETURNING id`
      .returnsRow({ id: 'pg/uuid@1' })
      .build(),
  );
  return rows.length;
}
