import type { CheckReport } from 'src/modules/matcher/check/match-check.service';
import { formatReport } from './match-check';

const empty: CheckReport = {
  stale: [],
  searchesBehind: [],
  failed: [],
  waiting: [],
  asked: 0,
  sampled: 0,
  recomputed: 0,
  dropped: 0,
  notComputed: 0,
  differences: [],
};

describe('formatReport', () => {
  it('prints one line per finding, then the summary', () => {
    expect(
      formatReport({
        asked: 10,
        sampled: 9,
        dropped: 0,
        notComputed: 0,
        stale: [{ jobId: 'j1', test: 'facts_inputs' }],
        searchesBehind: ['p1'],
        failed: [{ kind: 'job', target: 'j2', lastError: 'Acme Corp' }],
        waiting: [{ kind: 'profile', target: 'p2' }],
        recomputed: 9,
        differences: [
          {
            jobId: 'j3',
            profileId: 'p1',
            kind: 'decision',
            fields: ['outcome', 'rule:location'],
          },
          {
            jobId: 'j4',
            profileId: null,
            kind: 'facts',
            fields: ['factsHash'],
          },
          {
            jobId: 'j5',
            profileId: 'p1',
            kind: 'rates',
            fields: ['rule:salary'],
          },
          {
            jobId: 'j6',
            profileId: null,
            kind: 'new_city',
            fields: ['factsHash'],
          },
        ],
      }),
    ).toEqual([
      'stale job=j1 test=facts_inputs',
      'searches behind profile=p1',
      // An error text may quote a posting, so it stays in the table.
      'failed line kind=job target=j2 (see match_requests."lastError")',
      'waiting line kind=profile target=p2',
      'difference job=j3 profile=p1 kind=decision fields=outcome,rule:location',
      'difference job=j4 kind=facts fields=factsHash',
      'exchange rates job=j5 profile=p1 fields=rule:salary',
      'new city job=j6 fields=factsHash',
      'Not clean: 1 stale, 1 with searches behind, 1 failed lines, 1 waiting lines, 2 differences, 1 more from exchange rates only, 1 more from new cities only, recomputed 9 of the 10 jobs asked for (9 sampled, 0 dropped because they changed during the run, 0 could not be computed)',
    ]);
  });

  it('prints the first 50 of a section, and the true total', () => {
    const lines = formatReport({
      ...empty,
      stale: Array.from({ length: 1234 }, (_, i) => ({
        jobId: `j${i}`,
        test: 'decision' as const,
      })),
    });
    expect(lines).toHaveLength(52);
    expect(lines[50]).toBe('... and 1184 more');
    expect(lines[51]).toBe(
      'Not clean: 1234 stale, 0 with searches behind, 0 failed lines, 0 waiting lines',
    );
  });

  it('says when it is clean', () => {
    expect(formatReport(empty)).toEqual([
      'Clean: 0 stale, 0 with searches behind, 0 failed lines, 0 waiting lines',
    ]);
  });

  const recompute = (over: Partial<CheckReport>) =>
    formatReport({ ...empty, asked: 500, sampled: 500, ...over });

  it('stays short when every job asked for was compared', () => {
    expect(recompute({ recomputed: 500 })).toEqual([
      'Clean: 0 stale, 0 with searches behind, 0 failed lines, 0 waiting lines, 0 differences, 0 more from exchange rates only, 0 more from new cities only, recomputed 500 jobs',
    ]);
  });

  it('makes a partial recompute plain, and stays clean', () => {
    expect(recompute({ sampled: 40, recomputed: 38, dropped: 2 })).toEqual([
      'Clean: 0 stale, 0 with searches behind, 0 failed lines, 0 waiting lines, 0 differences, 0 more from exchange rates only, 0 more from new cities only, recomputed 38 of the 500 jobs asked for (40 sampled, 2 dropped because they changed during the run, 0 could not be computed)',
    ]);
  });

  it('is not clean when a job could not be computed: that is a difference', () => {
    expect(
      recompute({
        recomputed: 499,
        notComputed: 1,
        differences: [
          {
            jobId: 'j1',
            profileId: null,
            kind: 'facts',
            fields: ['not_computed'],
          },
        ],
      }),
    ).toEqual([
      'difference job=j1 kind=facts fields=not_computed',
      'Not clean: 0 stale, 0 with searches behind, 0 failed lines, 0 waiting lines, 1 differences, 0 more from exchange rates only, 0 more from new cities only, recomputed 499 of the 500 jobs asked for (500 sampled, 0 dropped because they changed during the run, 1 could not be computed)',
    ]);
  });

  it('is not clean when no job was compared, and says why', () => {
    expect(recompute({ sampled: 0 })).toEqual([
      'no job was compared: the recompute check says nothing about the stored decisions',
      'Not clean: 0 stale, 0 with searches behind, 0 failed lines, 0 waiting lines, 0 differences, 0 more from exchange rates only, 0 more from new cities only, recomputed 0 of the 500 jobs asked for (0 sampled, 0 dropped because they changed during the run, 0 could not be computed)',
    ]);
  });
});
