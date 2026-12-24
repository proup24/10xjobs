import type { CheckReport } from 'src/modules/matcher/check/match-check.service';
import { formatReport } from './match-check';

const empty: CheckReport = {
  stale: [],
  searchesBehind: [],
  failed: [],
  recomputed: 0,
  differences: [],
};

describe('formatReport', () => {
  it('prints one line per finding, then the summary', () => {
    expect(
      formatReport(
        {
          stale: [{ jobId: 'j1', test: 'facts_inputs' }],
          searchesBehind: ['p1'],
          failed: [{ kind: 'job', target: 'j2', lastError: 'Acme Corp' }],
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
          ],
        },
        10,
      ),
    ).toEqual([
      'stale job=j1 test=facts_inputs',
      'searches behind profile=p1',
      // An error text may quote a posting, so it stays in the table.
      'failed line kind=job target=j2 (see match_requests."lastError")',
      'difference job=j3 profile=p1 kind=decision fields=outcome,rule:location',
      'difference job=j4 kind=facts fields=factsHash',
      'exchange rates job=j5 profile=p1 fields=rule:salary',
      'Not clean: 1 stale, 1 with searches behind, 1 failed lines, 2 differences in 9 recomputed jobs (10 asked), 1 more from exchange rates only',
    ]);
  });

  it('prints the first 50 of a section, and the true total', () => {
    const lines = formatReport(
      {
        ...empty,
        stale: Array.from({ length: 1234 }, (_, i) => ({
          jobId: `j${i}`,
          test: 'decision' as const,
        })),
      },
      0,
    );
    expect(lines).toHaveLength(52);
    expect(lines[50]).toBe('... and 1184 more');
    expect(lines[51]).toBe(
      'Not clean: 1234 stale, 0 with searches behind, 0 failed lines',
    );
  });

  it('says when it is clean', () => {
    expect(formatReport(empty, 0)).toEqual([
      'Clean: 0 stale, 0 with searches behind, 0 failed lines',
    ]);
  });
});
