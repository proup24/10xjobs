import { describe, expect, it, vi } from 'vitest';
import { MemoryStorageService } from '../storage/testing';
import { RETENTION } from './config/retention.config';
import type { RetentionRepository } from './retention.repository';
import { RETENTION_ORDER, RetentionService } from './retention.service';
import { retentionCutoffs, type RetentionStep } from './retention.types';

const NOW = new Date('2026-12-08T04:30:00Z');
const opts = {
  now: NOW,
  dryRun: false,
  budgetMs: null,
  fileCatchUpDays: null,
};

function setup(clock: () => number = () => 0) {
  const repo = {
    count: vi.fn<RetentionRepository['count']>(async () => 3),
    deleteSome: vi.fn<RetentionRepository['deleteSome']>(async () => 0),
    batchFileFolders: vi.fn<RetentionRepository['batchFileFolders']>(
      async () => [],
    ),
  };
  const storage = new MemoryStorageService();
  const deletePrefix = vi.spyOn(storage, 'deletePrefix');
  const service = new RetentionService(
    repo as unknown as RetentionRepository,
    storage,
    clock,
  );
  return { repo, storage, deletePrefix, service };
}

describe('RetentionService', () => {
  it('runs the steps in order with the batch files before the orphans', async () => {
    const { repo, service } = setup();
    repo.batchFileFolders.mockResolvedValue([
      { channel: 'linkedin-job-board', day: '2026-10-20' },
    ]);
    const report = await service.run(opts);
    expect(report.steps.map((s) => s.step)).toEqual([
      'sightings',
      'rawVersions',
      'normalizedVersions',
      'extractions',
      'attempts',
      'units',
      'batchFolders',
      'orphanRawItems',
      'batches',
      'segmentRuns',
    ]);
    expect(RETENTION_ORDER).toHaveLength(9);
    expect(repo.deleteSome.mock.calls.map((c) => c[0])).toEqual(
      RETENTION_ORDER,
    );
    expect(report.budgetHit).toBe(false);
    expect(report.dryRun).toBe(false);
  });

  it('loops a step while it returns a full batch', async () => {
    const { repo, service } = setup();
    const full = RETENTION.batchSize;
    repo.deleteSome.mockImplementation(async (step: RetentionStep) => {
      if (step !== 'sightings') return 0;
      return repo.deleteSome.mock.calls.filter((c) => c[0] === 'sightings')
        .length <= 2
        ? full
        : 7;
    });
    const report = await service.run(opts);
    const calls = repo.deleteSome.mock.calls.filter(
      (c) => c[0] === 'sightings',
    );
    expect(calls).toHaveLength(3);
    expect(calls[0][1]).toEqual(retentionCutoffs(NOW));
    expect(calls[0][2]).toBe(full);
    expect(report.steps[0].deleted).toBe(2 * full + 7);
  });

  it('stops at the budget and runs no later step', async () => {
    let t = 0;
    const { repo, service } = setup(() => t);
    repo.deleteSome.mockImplementation(async (step: RetentionStep) => {
      if (step === 'extractions') {
        t = 1000;
        return RETENTION.batchSize;
      }
      return 0;
    });
    const report = await service.run({ ...opts, budgetMs: 1000 });
    expect(report.budgetHit).toBe(true);
    expect(repo.deleteSome.mock.calls.map((c) => c[0])).toEqual([
      'sightings',
      'rawVersions',
      'normalizedVersions',
      'extractions',
    ]);
    expect(report.steps.map((s) => s.step).at(-1)).toBe('extractions');
    expect(report.steps.at(-1)?.deleted).toBe(RETENTION.batchSize);
  });

  it('dry run counts and deletes nothing', async () => {
    const { repo, deletePrefix, service } = setup();
    repo.batchFileFolders.mockResolvedValue([
      { channel: 'a', day: '2026-10-01' },
      { channel: 'b', day: '2026-10-02' },
    ]);
    const report = await service.run({ ...opts, dryRun: true, budgetMs: 0 });
    expect(repo.deleteSome).not.toHaveBeenCalled();
    expect(deletePrefix).not.toHaveBeenCalled();
    expect(repo.count.mock.calls.map((c) => c[0])).toEqual(RETENTION_ORDER);
    expect(report.dryRun).toBe(true);
    expect(report.budgetHit).toBe(false);
    expect(report.steps.find((s) => s.step === 'batchFolders')?.deleted).toBe(
      2,
    );
    expect(report.steps.find((s) => s.step === 'sightings')?.deleted).toBe(3);
  });

  it('passes the catch-up lower bound, or null', async () => {
    const a = setup();
    await a.service.run({ ...opts, fileCatchUpDays: 14 });
    const c = retentionCutoffs(NOW);
    expect(a.repo.batchFileFolders).toHaveBeenCalledWith(
      c,
      new Date(c.window.getTime() - 14 * 86_400_000),
    );
    const b = setup();
    await b.service.run(opts);
    expect(b.repo.batchFileFolders).toHaveBeenCalledWith(c, null);
  });

  it('deletes each folder by its prefix in the batches bucket', async () => {
    const { repo, deletePrefix, service } = setup();
    repo.batchFileFolders.mockResolvedValue([
      { channel: 'linkedin-job-board', day: '2026-10-20' },
    ]);
    const report = await service.run(opts);
    expect(deletePrefix).toHaveBeenCalledWith(
      'collection-batches',
      'linkedin-job-board/2026-10-20',
    );
    expect(report.steps.find((s) => s.step === 'batchFolders')?.deleted).toBe(
      1,
    );
  });

  it('lets a step error propagate', async () => {
    const { repo, service } = setup();
    repo.deleteSome.mockRejectedValue(new Error('boom'));
    await expect(service.run(opts)).rejects.toThrow('boom');
  });
});
