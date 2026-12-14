import { describe, expect, it } from 'vitest';
import { groupByJob, publishedRows, type MatchRow } from './group';

// The generated row type is non-null; the columns are nullable in Postgres.
type Over = { [K in keyof MatchRow]?: MatchRow[K] | null };
const row = (over: Over = {}): MatchRow =>
  ({
    jobId: 'J',
    profileId: 'P1',
    closed: false,
    unverified: false,
    channels: ['LINKEDIN_JOB_BOARD'],
    postedAt: '2026-11-10T12:00:00Z',
    publishedAt: null,
    firstSeenAt: '2026-11-10T13:00:00Z',
    viewedAt: null,
    stackMissing: null,
    checks: [],
    ...over,
  }) as MatchRow;

describe('groupByJob', () => {
  it('merges one job across profiles and keeps the fewest missing', () => {
    const jobs = groupByJob([
      row({ profileId: 'P1', stackMissing: 3 }),
      row({ profileId: 'P2', stackMissing: 1 }),
    ]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].rows).toHaveLength(2);
    expect(jobs[0].fewestMissing).toBe(1);
  });
  it('ignores null (a stack fail) and is null when all are null', () => {
    const [a] = groupByJob([
      row({ profileId: 'P1', stackMissing: null }),
      row({ profileId: 'P2', stackMissing: 2 }),
    ]);
    expect(a.fewestMissing).toBe(2);
    expect(groupByJob([row()])[0].fewestMissing).toBeNull();
  });
  it('lists the missing units of the row with the fewest missing', () => {
    const stack = (missing: string[]) => [
      { rule: 'stack', detail: { mains: [], missing } },
    ];
    const [a] = groupByJob([
      row({ profileId: 'P1', stackMissing: 2, checks: stack(['a', 'b']) }),
      row({ profileId: 'P2', stackMissing: 1, checks: stack(['c']) }),
    ]);
    expect(a.missingUnits).toEqual(['c']);
  });
  it('lists the missing units of a stack fail, and none for a legacy detail', () => {
    const [a] = groupByJob([
      row({
        stackMissing: null,
        checks: [{ rule: 'stack', detail: { mains: [], missing: ['go'] } }],
      }),
    ]);
    expect(a.missingUnits).toEqual(['go']);
    const [b] = groupByJob([
      row({
        checks: [{ rule: 'stack', detail: { covered: ['a'], score: 0.5 } }],
      }),
    ]);
    expect(b.missingUnits).toEqual([]);
  });
  it('drops closed jobs', () => {
    expect(groupByJob([row({ closed: true })])).toEqual([]);
  });
  it('keeps closed jobs when asked', () => {
    const [job] = groupByJob([row({ closed: true })], { keepClosed: true });
    expect(job.rows).toHaveLength(1);
  });
  it('sorts by effective posted time, date-only at 00:00Z', () => {
    const jobs = groupByJob([
      row({ jobId: 'A', postedAt: null, publishedAt: '2026-11-10' }),
      row({ jobId: 'B', postedAt: '2026-11-10T08:00:00Z' }),
      row({ jobId: 'C', postedAt: '2026-11-09T23:00:00Z' }),
    ]);
    expect(jobs.map((j) => j.jobId)).toEqual(['B', 'A', 'C']);
    expect(jobs[1].postedExact).toBe(false);
  });
  it('breaks ties by job id', () => {
    const jobs = groupByJob([row({ jobId: 'b' }), row({ jobId: 'a' })]);
    expect(jobs.map((j) => j.jobId)).toEqual(['a', 'b']);
  });
  it('marks viewed from viewedAt', () => {
    expect(
      groupByJob([row({ viewedAt: '2026-11-10T14:00:00Z' })])[0].viewed,
    ).toBe(true);
  });
});

describe('publishedRows', () => {
  it("drops rows of profiles that aren't published, so every view and count skips them", () => {
    const rows = [
      row({ jobId: 'a', profileId: 'P1' }),
      row({ jobId: 'a', profileId: 'D' }),
      row({ jobId: 'b', profileId: 'D' }),
      row({ jobId: 'c', profileId: 'gone' }),
    ];
    const kept = publishedRows(rows, [
      { id: 'P1', state: 'published' },
      { id: 'D', state: 'draft' },
    ]);
    expect(kept.map((r) => `${r.jobId}:${r.profileId}`)).toEqual(['a:P1']);
    expect(groupByJob(kept).map((j) => j.jobId)).toEqual(['a']);
  });
});
