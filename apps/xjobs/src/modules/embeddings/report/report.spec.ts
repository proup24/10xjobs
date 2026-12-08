import { buildGateReport, type ReportInput, type ReportJob } from './report';

const OPTS = { margin: 0.05, minHistory: 20, historyPerProfile: 200 };
const HOUR = 3_600_000;
const T = new Date('2026-12-01T12:00:00Z');
const before = (h: number) => new Date(T.getTime() - h * HOUR);
const after = (h: number) => new Date(T.getTime() + h * HOUR);

/** A unit vector at `angle` radians in two dimensions. */
const at = (angle: number) =>
  Float32Array.from([Math.cos(angle), Math.sin(angle)]);

/** Stored vectors of a job at `angle`: one chunk, the same job vector. */
const vectors = (angle: number) => ({ chunks: [at(angle)], vector: at(angle) });

/** A job first seen at T, at `angle`, that the matcher never kept and the prefilter passed. */
const job = (
  jobId: string,
  angle: number,
  over: Partial<ReportJob> = {},
): ReportJob => ({
  jobId,
  kind: 'job',
  firstSeenAt: T,
  ...vectors(angle),
  outcomes: [],
  prefilterSkipped: false,
  ...over,
});

/** 20 listings at angles 0, 0.01, … 0.19 in a profile's history, decided at `decidedAt`. */
function history(
  decidedAt: Date,
  step = 0.01,
): Pick<ReportInput, 'historyJobs' | 'verdicts'> {
  const ids = Array.from({ length: 20 }, (_, i) => `b${i}`);
  return {
    historyJobs: ids.map((jobId, i) => ({ jobId, ...vectors(i * step) })),
    verdicts: ids.map((jobId) => ({
      profileId: 'p',
      jobId,
      outcome: 'qualified',
      decidedAt,
    })),
  };
}

describe('buildGateReport', () => {
  it('lists a qualified listing scored below the cutoff as lost', () => {
    const h = history(before(2));
    const report = buildGateReport(
      {
        profiles: [{ profileId: 'p', vector: [1, 0] }],
        jobs: [job('far', Math.PI / 2, { outcomes: ['qualified'] })],
        historyJobs: h.historyJobs,
        verdicts: [
          ...h.verdicts,
          {
            profileId: 'p',
            jobId: 'far',
            outcome: 'qualified',
            decidedAt: after(1),
          },
        ],
      },
      OPTS,
    );
    expect(report.byKind.job).toEqual({
      scored: 1,
      noCutoff: 0,
      wouldSkip: 1,
      callsSaved: 1,
      lost: 1,
    });
    expect(report.lostJobs).toEqual([
      expect.objectContaining({
        jobId: 'far',
        kind: 'job',
        bestProfileId: 'p',
      }),
    ]);
    // Its nearest history job is b19, 0.19 rad away from 0: cos(π/2 − 0.19).
    expect(report.lostJobs[0]!.bestScore).toBeCloseTo(Math.sin(0.19), 5);
  });

  it('gives a job no cutoff when its profile’s history was decided after it was first seen', () => {
    const h = history(after(2));
    const report = buildGateReport(
      {
        profiles: [{ profileId: 'p', vector: [1, 0] }],
        jobs: [job('far', Math.PI / 2)],
        ...h,
      },
      OPTS,
    );
    expect(report.total).toEqual({
      scored: 1,
      noCutoff: 1,
      wouldSkip: 0,
      callsSaved: 0,
      lost: 0,
    });
    // As of now the profile has its 20 jobs and a cutoff.
    expect(report.profiles[0]).toMatchObject({
      profileId: 'p',
      historySize: 20,
    });
    expect(report.profiles[0]!.cutoff).not.toBeNull();
  });

  it('leaves a verdict decided exactly at T, and the job’s own verdict, out of its history', () => {
    const h = history(before(2));
    const report = buildGateReport(
      {
        profiles: [{ profileId: 'p', vector: [1, 0] }],
        jobs: [job('far', Math.PI / 2, { outcomes: ['qualified'] })],
        historyJobs: [
          ...h.historyJobs,
          { jobId: 'near', ...vectors(Math.PI / 2 - 0.01) },
        ],
        verdicts: [
          ...h.verdicts,
          // Its own verdict, oddly decided before T: never its own neighbour.
          {
            profileId: 'p',
            jobId: 'far',
            outcome: 'qualified',
            decidedAt: before(1),
          },
          // Not strictly before T.
          { profileId: 'p', jobId: 'near', outcome: 'qualified', decidedAt: T },
        ],
      },
      OPTS,
    );
    expect(report.lostJobs.map((j) => j.jobId)).toEqual(['far']);
    expect(report.lostJobs[0]!.bestScore).toBeCloseTo(Math.sin(0.19), 5);
  });

  it('scores each history job without itself among its neighbours', () => {
    // The profile text is opposite every history job, so each one's score is its nearest
    // other history job: 0.1 rad away. With itself counted, every score would be 1.
    const h = history(before(2), 0.1);
    const report = buildGateReport(
      { profiles: [{ profileId: 'p', vector: [-1, 0] }], jobs: [], ...h },
      OPTS,
    );
    expect(report.profiles[0]!.cutoff).toBeCloseTo(Math.cos(0.1) - 0.05, 5);
  });

  it('counts a skipped post as lost when one of its roles was qualified, not when all were rejected', () => {
    const h = history(before(2));
    const report = buildGateReport(
      {
        profiles: [{ profileId: 'p', vector: [1, 0] }],
        jobs: [
          job('post-kept', Math.PI / 2, {
            kind: 'post',
            outcomes: ['rejected', 'qualified'],
          }),
          job('post-rejected', Math.PI / 2, {
            kind: 'post',
            outcomes: ['rejected'],
          }),
        ],
        ...h,
      },
      OPTS,
    );
    expect(report.byKind.post).toEqual({
      scored: 2,
      noCutoff: 0,
      wouldSkip: 2,
      callsSaved: 2,
      lost: 1,
    });
    expect(report.lostJobs.map((j) => j.jobId)).toEqual(['post-kept']);
    expect(report.profiles[0]!.wouldSkip).toBe(2);
  });
  it('counts a skipped listing as lost when its only kept outcome is not a history verdict', () => {
    // A closed listing qualified at an old profile version: no current verdict, still lost.
    const h = history(before(2));
    const report = buildGateReport(
      {
        profiles: [{ profileId: 'p', vector: [1, 0] }],
        jobs: [job('closed', Math.PI / 2, { outcomes: ['review'] })],
        ...h,
      },
      OPTS,
    );
    expect(report.total.lost).toBe(1);
    expect(report.lostJobs.map((j) => j.jobId)).toEqual(['closed']);
  });

  it('saves no call on a job the prefilter already skipped, though it would skip it', () => {
    const h = history(before(2));
    const report = buildGateReport(
      {
        profiles: [{ profileId: 'p', vector: [1, 0] }],
        jobs: [
          job('prefiltered', Math.PI / 2, { prefilterSkipped: true }),
          job('sent', Math.PI / 2),
        ],
        ...h,
      },
      OPTS,
    );
    expect(report.total).toEqual({
      scored: 2,
      noCutoff: 0,
      wouldSkip: 2,
      callsSaved: 1,
      lost: 0,
    });
    expect(report.profiles[0]!.wouldSkip).toBe(2);
  });

  it('counts the history verdicts whose job has no vector', () => {
    const h = history(before(2));
    const report = buildGateReport(
      {
        profiles: [{ profileId: 'p', vector: [1, 0] }],
        jobs: [job('in-window', 0, { outcomes: ['qualified'] })],
        historyJobs: h.historyJobs.slice(2),
        verdicts: [
          ...h.verdicts,
          {
            profileId: 'p',
            jobId: 'in-window',
            outcome: 'qualified',
            decidedAt: after(1),
          },
        ],
      },
      OPTS,
    );
    // b0 and b1 lost their vectors; the window job has its own.
    expect(report.historyWithoutVector).toBe(2);
    expect(report.profiles[0]!.historySize).toBe(19);
  });
});
