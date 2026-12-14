import { Channel } from 'src/common/enums';
import type {
  ApifyActorProvider,
  LinkedinJobBoardCollector,
  SegmentSearch,
} from 'src/modules/collectors';
import {
  BatchFileTooLargeError,
  batchStorageKey,
  ingestConfig,
  serializeBatchFile,
  storeBatchFile,
} from 'src/modules/ingest';
import type { SearchSegmentsRepository } from 'src/modules/segments';
import type { StorageService } from 'src/modules/storage';
import { buildBatch } from './collection.service';

/** Why a run cannot be recovered; nothing was written. */
export class RecoverRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecoverRefusal';
  }
}

export interface RecoverDeps {
  segments: SearchSegmentsRepository;
  storage: StorageService;
  apify: Pick<ApifyActorProvider, 'findRun' | 'items'>;
  collector: Pick<LinkedinJobBoardCollector, 'resultFrom'>;
}

export interface RecoverReport {
  runId: string;
  apifyRunId: string;
  rows: number;
  bytes: number;
  storageKey: string;
  written: boolean;
}

/**
 * Fetches a failed LinkedIn job-board run's dataset from Apify again (free:
 * the run already happened) and stores it as that run's pending batch, for
 * the ingest sweeper to pick up. The run stays failed with its error and no
 * cursor moves: the next tick searches the window again, and ingest drops
 * repeats. Refuses, writing nothing, a run it cannot recover.
 */
export async function recoverRun(
  deps: RecoverDeps,
  runId: string,
  options: { dryRun: boolean },
): Promise<RecoverReport> {
  const found = await deps.segments.findRunForRecovery(runId);
  if (!found) throw new RecoverRefusal(`run ${runId} not found`);
  const { run, hasBatch, queries } = found;
  if (run.status !== 'failed')
    throw new RecoverRefusal(`run ${runId} is ${run.status}, not failed`);
  if (hasBatch) throw new RecoverRefusal(`run ${runId} already has a batch`);
  if (run.channel !== Channel.LINKEDIN_JOB_BOARD)
    throw new RecoverRefusal(
      `recovery supports ${Channel.LINKEDIN_JOB_BOARD} only, not ${run.channel}`,
    );
  const apifyRunId = run.apifyRunId;
  if (!apifyRunId) throw new RecoverRefusal(`run ${runId} has no Apify run id`);
  if (queries.length === 0)
    throw new RecoverRefusal(`none of run ${runId}'s queries still exist`);

  const apifyRun = await deps.apify.findRun(apifyRunId);
  if (!apifyRun)
    throw new RecoverRefusal(`Apify no longer has run ${apifyRunId}`);
  let items: unknown[];
  try {
    items = await deps.apify.items(apifyRun.defaultDatasetId);
  } catch (error) {
    throw new RecoverRefusal(
      `Apify no longer has run ${apifyRunId} (its dataset could not be read: ${error instanceof Error ? error.message : String(error)})`,
    );
  }

  const channel = Channel.LINKEDIN_JOB_BOARD;
  const search: SegmentSearch = {
    channel,
    segmentKey: run.segmentKey,
    since: run.windowStart,
    until: run.windowEnd,
    queries,
  };
  // The run already holds its cost; recovery puts none on it.
  const result = deps.collector.resultFrom(search, {
    items,
    costUsd: apifyRun.usageTotalUsd ?? null,
    runId: apifyRunId,
    statusMessage: apifyRun.statusMessage ?? null,
  });
  const file = buildBatch(search, result, run.id);
  // The batch counts every member's copy, as the collector's do; the report
  // and its errors count the dataset's rows.
  const itemCount = Object.values(file.itemsByQuery).reduce(
    (count, list) => count + list.length,
    file.unattributed.length,
  );
  const rows = result.fetched;
  const bytes = serializeBatchFile(file).length;
  const storageKey = batchStorageKey(channel, run.windowEnd, run.id);
  const report = { runId, apifyRunId, rows, bytes, storageKey };
  // A dry run says too what a real one would refuse.
  if (bytes > ingestConfig.maxBatchFileBytes)
    throw new BatchFileTooLargeError(
      bytes,
      rows,
      ingestConfig.maxBatchFileBytes,
    );
  if (options.dryRun) return { ...report, written: false };

  // An earlier attempt may have stored the file and then failed to record
  // it; the run has no batch, so that object is nobody's.
  await deps.storage.delete(ingestConfig.bucket, storageKey);
  await storeBatchFile(deps.storage, storageKey, file, rows);
  await deps.segments.recordRecoveredBatch(
    { id: run.id, channel },
    {
      id: file.batchId,
      storageKey,
      formatVersion: 2,
      observedAt: run.windowEnd,
      itemCount,
      actor: file.source.actor,
      apifyRunId: file.source.apifyRunId,
    },
  );
  return { ...report, written: true };
}
