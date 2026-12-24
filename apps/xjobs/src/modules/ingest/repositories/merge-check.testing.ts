import type { DatabaseClient } from '@xjobs/database';
import { expect } from 'vitest';
import { changedColumns, JOB_JSON_COLUMNS } from './changed-columns';
import { mergeJob } from './jobs.writer';

/**
 * Expects the stored row of a job to equal a full merge of its sources: the
 * merge differs from the row in no column (the company link aside). A column
 * `remerge` skipped as unchanged would show up here as stale.
 */
export async function expectRowMerged(
  db: DatabaseClient,
  jobId: string,
): Promise<void> {
  const stored = await db.orm.public.NormalizedJob.where({
    id: jobId,
  }).first();
  const merged = await db.transaction((tx) => mergeJob(tx, jobId));
  expect(stored).not.toBeNull();
  expect(merged).not.toBeNull();
  expect(changedColumns(stored!, merged!.columns, JOB_JSON_COLUMNS)).toEqual(
    {},
  );
}
