import { describe, expect, it } from 'vitest';
import { parseHourlyExportArgs, toExport } from './hourly-export-sql';

const at = new Date('2026-11-20T10:00:00.000Z');

function job(overrides: Record<string, unknown> = {}) {
  return {
    rawItemId: 'r1',
    sourceKey: 'linkedin-job:1',
    rawFirstSeenAt: at,
    jobId: 'j1',
    jobFirstSeenAt: at,
    normalizedPostedAt: null,
    payloadPostedDate: null,
    ...overrides,
  };
}

function shape(jobs: ReturnType<typeof job>[], outcomes: string[] = []) {
  return toExport({
    runs: [],
    batches: [],
    sightings: [],
    jobs,
    matches: outcomes.map((outcome) => ({ jobId: 'j1', outcome })),
  }).jobs;
}

describe('toExport', () => {
  it('picks qualified over review', () => {
    expect(
      shape([job()], ['review', 'qualified', 'rejected'])[0].bestOutcome,
    ).toBe('qualified');
  });

  it('picks review when no match qualified', () => {
    expect(shape([job()], ['rejected', 'review'])[0].bestOutcome).toBe(
      'review',
    );
  });

  it('is null when the job has no qualified or review match', () => {
    expect(shape([job()], ['rejected'])[0].bestOutcome).toBeNull();
    expect(shape([job()])[0].bestOutcome).toBeNull();
    expect(
      shape([job({ jobId: null })], ['qualified'])[0].bestOutcome,
    ).toBeNull();
  });

  it('takes postedAt from the normalized job, else from the payload', () => {
    const normalized = new Date('2026-11-20T08:00:00.000Z');
    expect(
      shape([
        job({
          normalizedPostedAt: normalized,
          payloadPostedDate: '2026-11-19',
        }),
      ])[0].postedAt,
    ).toEqual(normalized);
    expect(
      shape([job({ payloadPostedDate: '2026-11-19T07:00:00.000Z' })])[0]
        .postedAt,
    ).toBe('2026-11-19T07:00:00.000Z');
    expect(shape([job()])[0].postedAt).toBeNull();
  });
});

describe('parseHourlyExportArgs', () => {
  it('defaults the window and folder', () => {
    expect(parseHourlyExportArgs([])).toEqual({
      from: '2026-11-16',
      to: '2026-12-05',
      out: 'tmp/hourly-export',
    });
  });

  it('reads flags after a leading --', () => {
    expect(
      parseHourlyExportArgs(['--', '--from', '2026-11-20', '--out', 'x']),
    ).toEqual({ from: '2026-11-20', to: '2026-12-05', out: 'x' });
  });

  it('rejects bad dates and unknown flags', () => {
    expect(() => parseHourlyExportArgs(['--from', 'soon'])).toThrow(/--from/);
    expect(() => parseHourlyExportArgs(['--nope'])).toThrow(/unknown/);
  });
});
