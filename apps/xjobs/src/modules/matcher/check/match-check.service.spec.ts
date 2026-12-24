import type { StoredMatch } from '../repositories/matcher.repository';
import type { StoredJob } from './compare';
import { MatchCheckRepository } from './match-check.repository';
import {
  isClean,
  MatchCheckService,
  type CheckReport,
} from './match-check.service';

const row = (over: Partial<StoredMatch> = {}): StoredMatch => ({
  profileId: 'p1',
  userId: 'u1',
  jobId: 'j1',
  extractionId: 'e1',
  factsHash: 'h1',
  profileVersion: 1,
  eligibilityVersion: 0,
  outcome: 'qualified',
  unverified: false,
  review: null,
  stackMissing: 0,
  locationTier: 1,
  locationRank: 2,
  checks: [],
  fitSources: null,
  placePostedAt: null,
  placeFirstSeenAt: null,
  ...over,
});

const stored = (over: Partial<StoredMatch> = {}): StoredJob => ({
  factsHash: 'h1',
  closed: false,
  published: ['p1'],
  rows: [row(over)],
});

/** Each read of the stored job takes the next of `reads`; the last one repeats. */
class FakeRepository extends MatchCheckRepository {
  sampled: number[] = [];
  jobs = ['j1'];
  constructor(private readonly reads: (StoredJob | null)[]) {
    super();
  }
  listStale = () => Promise.resolve([]);
  listSearchesBehind = () => Promise.resolve([]);
  listFailed = () => Promise.resolve([]);
  sample(n: number) {
    this.sampled.push(n);
    return Promise.resolve(this.jobs);
  }
  loadCurrent() {
    const next = this.reads.length > 1 ? this.reads.shift() : this.reads[0];
    return Promise.resolve(next ?? null);
  }
}

type Fresh = { factsHash: string; rows: StoredMatch[] } | null;

/** The n-th matcher made computes the n-th of `results`; the last one repeats. */
function setup(reads: (StoredJob | null)[], results: Fresh[]) {
  const repo = new FakeRepository(reads);
  let made = 0;
  const service = new MatchCheckService(repo, () => {
    const result = results[Math.min(made++, results.length - 1)];
    return { preview: () => Promise.resolve(result) };
  });
  return { repo, service };
}

const fresh: Fresh = { factsHash: 'h1', rows: [row()] };

describe('MatchCheckService', () => {
  it('samples nothing without a recompute', async () => {
    const { repo, service } = setup([stored()], [fresh]);
    const report = await service.run({ recompute: 0 });
    expect(repo.sampled).toEqual([]);
    expect(report).toEqual({
      stale: [],
      searchesBehind: [],
      failed: [],
      asked: 0,
      sampled: 0,
      recomputed: 0,
      dropped: 0,
      notComputed: 0,
      differences: [],
    });
  });

  it('counts an equal job as recomputed', async () => {
    const { repo, service } = setup([stored()], [fresh]);
    const report = await service.run({ recompute: 20 });
    expect(repo.sampled).toEqual([20]);
    expect(report).toMatchObject({
      asked: 20,
      sampled: 1,
      recomputed: 1,
      dropped: 0,
      differences: [],
    });
  });

  it('counts a job that changes during every comparison as dropped', async () => {
    const { service } = setup(
      ['rejected', 'review', 'rejected', 'review', 'rejected'].map((outcome) =>
        stored({ outcome: outcome as StoredMatch['outcome'] }),
      ),
      [fresh],
    );
    const report = await service.run({ recompute: 1 });
    expect(report).toMatchObject({
      sampled: 1,
      recomputed: 0,
      dropped: 1,
      differences: [],
    });
    expect(isClean(report)).toBe(false);
  });

  it('is not clean when the sample is empty', async () => {
    const { repo, service } = setup([stored()], [fresh]);
    repo.jobs = [];
    const report = await service.run({ recompute: 500 });
    expect(report).toMatchObject({ asked: 500, sampled: 0, recomputed: 0 });
    expect(isClean(report)).toBe(false);
  });

  it('reports a difference once when the job did not change meanwhile', async () => {
    const { service } = setup([stored({ outcome: 'rejected' })], [fresh]);
    const report = await service.run({ recompute: 1 });
    expect(report.recomputed).toBe(1);
    expect(report.differences).toEqual([
      { jobId: 'j1', profileId: 'p1', kind: 'decision', fields: ['outcome'] },
    ]);
  });

  it('is quiet when the engine saved the new decision meanwhile', async () => {
    const { service } = setup(
      [stored({ outcome: 'rejected' }), stored()],
      [fresh],
    );
    const report = await service.run({ recompute: 1 });
    expect(report).toMatchObject({ recomputed: 1, differences: [] });
  });

  it('drops a job that went stale or left the set meanwhile', async () => {
    const { service } = setup([stored({ outcome: 'rejected' }), null], [fresh]);
    const report = await service.run({ recompute: 1 });
    expect(report).toMatchObject({
      recomputed: 0,
      dropped: 1,
      differences: [],
    });
  });

  it('still reports a difference left after a change', async () => {
    const { service } = setup(
      [stored({ outcome: 'rejected' }), stored({ outcome: 'review' })],
      [fresh],
    );
    const report = await service.run({ recompute: 1 });
    expect(report.differences).toHaveLength(1);
  });

  it('compares again with a fresh vocabulary before it reports', async () => {
    const old: Fresh = { factsHash: 'old', rows: [row()] };
    const { service } = setup([stored()], [old, fresh]);
    const report = await service.run({ recompute: 1 });
    expect(report).toMatchObject({ recomputed: 1, differences: [] });
  });

  it('reports a job that cannot be computed, and does not count it', async () => {
    const { service } = setup([stored()], [null]);
    const report = await service.run({ recompute: 1 });
    expect(report).toMatchObject({
      sampled: 1,
      recomputed: 0,
      dropped: 0,
      notComputed: 1,
    });
    expect(report.differences).toEqual([
      { jobId: 'j1', profileId: null, kind: 'facts', fields: ['not_computed'] },
    ]);
  });
});

describe('isClean', () => {
  const empty: CheckReport = {
    stale: [],
    searchesBehind: [],
    failed: [],
    asked: 3,
    sampled: 3,
    recomputed: 3,
    dropped: 0,
    notComputed: 0,
    differences: [],
  };
  const difference = { jobId: 'j1', profileId: 'p1', fields: ['outcome'] };

  it('is true for an empty report and for rates differences alone', () => {
    expect(isClean(empty)).toBe(true);
    expect(
      isClean({ ...empty, differences: [{ ...difference, kind: 'rates' }] }),
    ).toBe(true);
  });

  it('is true when fewer jobs were compared than asked for', () => {
    expect(isClean({ ...empty, asked: 500, sampled: 4, dropped: 1 })).toBe(
      true,
    );
  });

  it('is true without a recompute', () => {
    expect(isClean({ ...empty, asked: 0, sampled: 0, recomputed: 0 })).toBe(
      true,
    );
  });

  it.each([
    { recomputed: 0, dropped: 3 },
    { stale: [{ jobId: 'j1', test: 'decision' as const }] },
    { searchesBehind: ['p1'] },
    { failed: [{ kind: 'job', target: 'j1', lastError: null }] },
    { differences: [{ ...difference, kind: 'decision' as const }] },
    { differences: [{ ...difference, kind: 'facts' as const }] },
  ])('is false with %o', (over) => {
    expect(isClean({ ...empty, ...over })).toBe(false);
  });
});
