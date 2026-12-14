import type { ActorRun } from 'apify-client';
import { Channel } from 'src/common/enums';
import type { SearchSegmentRunRow } from 'src/database';
import { LinkedinJobBoardCollector } from 'src/modules/collectors';
import type { ApifyActorProvider } from 'src/modules/collectors/providers/apify/apify.provider';
import {
  BatchFileTooLargeError,
  batchStorageKey,
  ingestConfig,
  parseBatchFile,
} from 'src/modules/ingest';
import type { RecoverableRun } from 'src/modules/segments';
import { FakeSearchSegmentsRepository } from 'src/modules/segments/testing/fakes';
import { MemoryStorageService } from 'src/modules/storage/testing';
import { RecoverRefusal, recoverRun } from './recover-run';

const windowStart = new Date('2026-12-14T09:17:00Z');
const windowEnd = new Date('2026-12-14T10:17:00Z');
const query = (id: string) => ({
  id,
  keyword: `kw ${id}`,
  params: { location: 'europe', workType: '2' },
});

function failedRun(
  over: Partial<SearchSegmentRunRow> = {},
): SearchSegmentRunRow {
  return {
    id: 'seg-run-1',
    channel: Channel.LINKEDIN_JOB_BOARD,
    segmentKey: 'europe|2',
    queryIds: ['q1', 'q2'],
    windowStart,
    windowEnd,
    status: 'failed',
    error: 'The object exceeded the maximum allowed size',
    apifyRunId: 'hIy',
    ...over,
  } as SearchSegmentRunRow;
}

function setup(
  over: Partial<SearchSegmentRunRow> = {},
  recoverable: Partial<RecoverableRun> = {},
) {
  const segments = new FakeSearchSegmentsRepository();
  const run = failedRun(over);
  segments.recoverable.set(run.id, {
    run,
    hasBatch: false,
    queries: [query('q1'), query('q2')],
    ...recoverable,
  });
  const storage = new MemoryStorageService();
  const put = vi.spyOn(storage, 'put');
  const record = vi.spyOn(segments, 'recordRecoveredBatch');
  const items = [{ id: 'j1' }, { id: 'j2' }, { id: 'j3' }];
  const apify = {
    findRun: vi.fn(
      async (_runId: string): Promise<ActorRun | null> =>
        ({
          id: 'hIy',
          defaultDatasetId: 'ds1',
          usageTotalUsd: 0.61,
          statusMessage: 'done',
        }) as ActorRun,
    ),
    items: vi.fn(async (_datasetId: string): Promise<unknown[]> => items),
  };
  const collector = new LinkedinJobBoardCollector(
    {} as unknown as ApifyActorProvider,
  );
  const deps = { segments, storage, apify, collector };
  return { deps, run, segments, storage, apify, put, record };
}

describe('recoverRun', () => {
  it("stores the dataset as the failed run's batch", async () => {
    const { deps, run, segments, storage, apify } = setup();

    const report = await recoverRun(deps, run.id, { dryRun: false });

    const key = batchStorageKey(Channel.LINKEDIN_JOB_BOARD, windowEnd, run.id);
    expect(apify.findRun).toHaveBeenCalledWith('hIy');
    expect(apify.items).toHaveBeenCalledWith('ds1');
    expect(report).toMatchObject({
      runId: run.id,
      apifyRunId: 'hIy',
      rows: 3,
      storageKey: key,
      written: true,
    });
    const data = await storage.get(ingestConfig.bucket, key);
    expect(report.bytes).toBe(data.length);
    expect(segments.recovered).toHaveLength(1);
    expect(segments.recovered[0].run).toEqual({
      id: run.id,
      channel: Channel.LINKEDIN_JOB_BOARD,
    });
    // Like the collector's batches: every member's copy counts.
    expect(segments.recovered[0].batch).toMatchObject({
      storageKey: key,
      itemCount: 6,
      formatVersion: 2,
      observedAt: windowEnd,
      actor: 'harvestapi/linkedin-job-search',
      apifyRunId: 'hIy',
    });
    const file = parseBatchFile(data);
    expect(file).toMatchObject({
      formatVersion: 2,
      batchId: segments.recovered[0].batch.id,
      channel: Channel.LINKEDIN_JOB_BOARD,
      segmentRunId: run.id,
      observedAt: windowEnd.toISOString(),
      source: { actor: 'harvestapi/linkedin-job-search', apifyRunId: 'hIy' },
      unattributed: [],
    });
    expect(Object.keys(file.itemsByQuery)).toEqual(['q1', 'q2']);
    expect(file.itemsByQuery.q1.map((item) => item.rank)).toEqual([1, 2, 3]);
  });

  it('dry run writes nothing', async () => {
    const { deps, run, put, record } = setup();

    const report = await recoverRun(deps, run.id, { dryRun: true });

    expect(report).toMatchObject({ rows: 3, written: false });
    expect(report.bytes).toBeGreaterThan(0);
    expect(put).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  describe('refuses', () => {
    async function refuses(
      prepared: ReturnType<typeof setup>,
      message: string,
      runId = prepared.run.id,
    ) {
      const attempt = recoverRun(prepared.deps, runId, { dryRun: false });
      await expect(attempt).rejects.toThrow(RecoverRefusal);
      await expect(attempt).rejects.toThrow(message);
      expect(prepared.put).not.toHaveBeenCalled();
      expect(prepared.record).not.toHaveBeenCalled();
    }

    it('an unknown run', async () => {
      await refuses(setup(), 'run nope not found', 'nope');
    });

    it('a run that did not fail', async () => {
      await refuses(
        setup({ status: 'succeeded' }),
        'run seg-run-1 is succeeded, not failed',
      );
    });

    it('a run that already has a batch', async () => {
      await refuses(
        setup({}, { hasBatch: true }),
        'run seg-run-1 already has a batch',
      );
    });

    it('a channel other than the LinkedIn job board', async () => {
      await refuses(
        setup({ channel: Channel.LINKEDIN_POSTS }),
        'recovery supports LINKEDIN_JOB_BOARD only, not LINKEDIN_POSTS',
      );
    });

    it('a run with no Apify run id', async () => {
      await refuses(
        setup({ apifyRunId: null }),
        'run seg-run-1 has no Apify run id',
      );
    });

    it('an Apify run Apify no longer has', async () => {
      const prepared = setup();
      prepared.apify.findRun.mockResolvedValueOnce(null);
      await refuses(prepared, 'Apify no longer has run hIy');
    });

    it('a dataset Apify no longer has', async () => {
      const prepared = setup();
      prepared.apify.items.mockRejectedValueOnce(new Error('404'));
      await refuses(prepared, 'Apify no longer has run hIy');
    });

    it('a run whose queries were all deleted', async () => {
      await refuses(
        setup({}, { queries: [] }),
        "none of run seg-run-1's queries still exist",
      );
    });
  });

  it('replaces a leftover object from an earlier attempt', async () => {
    const { deps, run, storage, segments } = setup();
    const key = batchStorageKey(Channel.LINKEDIN_JOB_BOARD, windowEnd, run.id);
    await storage.put(ingestConfig.bucket, key, Buffer.from('partial'));
    const order: string[] = [];
    const del = storage.delete.bind(storage);
    vi.spyOn(storage, 'delete').mockImplementation(async (...args) => {
      order.push('delete');
      return del(...args);
    });
    const put = MemoryStorageService.prototype.put.bind(storage);
    vi.spyOn(storage, 'put').mockImplementation(async (...args) => {
      order.push('put');
      return put(...args);
    });
    const record =
      FakeSearchSegmentsRepository.prototype.recordRecoveredBatch.bind(
        segments,
      );
    vi.spyOn(segments, 'recordRecoveredBatch').mockImplementation(
      async (...args) => {
        order.push('record');
        return record(...args);
      },
    );

    await recoverRun(deps, run.id, { dryRun: false });

    expect(order).toEqual(['delete', 'put', 'record']);
    expect(
      parseBatchFile(await storage.get(ingestConfig.bucket, key)).segmentRunId,
    ).toBe(run.id);
  });

  it('over the size limit refuses with BatchFileTooLargeError', async () => {
    const limits = ingestConfig as { maxBatchFileBytes: number };
    const limit = limits.maxBatchFileBytes;
    limits.maxBatchFileBytes = 10;
    try {
      const { deps, run, put, record } = setup();
      await expect(recoverRun(deps, run.id, { dryRun: false })).rejects.toThrow(
        BatchFileTooLargeError,
      );
      expect(put).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    } finally {
      limits.maxBatchFileBytes = limit;
    }
  });
});
