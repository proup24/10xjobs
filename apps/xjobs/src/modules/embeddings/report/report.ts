import {
  cutoffFor,
  type ProfileVector,
  scoreJob,
  wouldSkip,
} from '../scoring/score';
import { cosine } from '../scoring/vectors';

export type Outcome = 'qualified' | 'review' | 'rejected';

/**
 * A job's stored vectors. Float32Array, not number[]: the report holds up to 30 days
 * of chunk vectors at once (about 9 KB a job).
 */
export interface StoredVectors {
  /** Chunk vectors; empty once retention swept them (the job vector then stands in). */
  chunks: Float32Array[];
  vector: Float32Array;
}

/** A listing or post first seen in the report's window. */
export interface ReportJob extends StoredVectors {
  jobId: string;
  kind: 'job' | 'post';
  firstSeenAt: Date;
  /**
   * Every matcher outcome on the listing (a post: on its roles), for any profile, at any
   * profile version, published or not. A closed job keeps the verdicts of the version that
   * judged it, and those still count toward lost.
   */
  outcomes: Outcome[];
  /** The prefilter skipped it: no Claude call to save. */
  prefilterSkipped: boolean;
}

/** A listing in some profile's history (B) that is not in `jobs`: first seen before the window. */
export interface HistoryJob extends StoredVectors {
  jobId: string;
}

/** A profile's verdict on a listing, at the profile's current `matchVersion`. */
export interface ReportVerdict {
  profileId: string;
  jobId: string;
  outcome: Outcome;
  decidedAt: Date;
}

export interface ReportInput {
  jobs: ReportJob[];
  historyJobs: HistoryJob[];
  /** Published profiles' current text vectors (A). */
  profiles: ProfileVector[];
  verdicts: ReportVerdict[];
}

export interface GateOptions {
  margin: number;
  minHistory: number;
  historyPerProfile: number;
}

export interface KindCounts {
  scored: number;
  /** Jobs some profile had no cutoff for (or with no profile): never skipped. */
  noCutoff: number;
  /** Jobs below every profile's cutoff. */
  wouldSkip: number;
  /** Would-be skips the prefilter had not skipped: the Claude calls the gate would save. */
  callsSaved: number;
  /** Would-be skips that a profile qualified or sent to review. */
  lost: number;
}

export interface LostJob {
  jobId: string;
  kind: 'job' | 'post';
  bestScore: number | null;
  bestProfileId: string | null;
  /** Text and history scores of the best profile. */
  textScore: number | null;
  historyScore: number | null;
}

export interface ProfileGate {
  profileId: string;
  /** History jobs (B) with a vector, as of now. */
  historySize: number;
  /** The cutoff as of now; null under `minHistory`. */
  cutoff: number | null;
  /** Jobs below this profile's own cutoff as of their first-seen time. */
  wouldSkip: number;
}

export interface GateReport {
  byKind: Record<'job' | 'post', KindCounts>;
  total: KindCounts;
  lostJobs: LostJob[];
  profiles: ProfileGate[];
  /** History verdicts whose job has no vector (never embedded, or swept): left out of every B. */
  historyWithoutVector: number;
}

const KEPT: ReadonlySet<Outcome> = new Set(['qualified', 'review']);

const counts = (): KindCounts => ({
  scored: 0,
  noCutoff: 0,
  wouldSkip: 0,
  callsSaved: 0,
  lost: 0,
});

/** The job's chunks, or its job vector once the chunks were swept. */
const chunksOf = (v: StoredVectors): Float32Array[] =>
  v.chunks.length > 0 ? v.chunks : [v.vector];

/** A profile's history (B) as of a time: indices into its verdicts, oldest first. */
interface HistoryAt {
  key: string;
  members: number[];
}

/**
 * One profile's verdicts, oldest first, and its history scores and cutoffs as of any
 * time. Pair cosines are cached in a band (each B spans at most `historyPerProfile + 1`
 * consecutive verdicts), so a sliding B costs no new dot products.
 */
class ProfileHistory {
  private readonly verdicts: {
    jobId: string;
    at: number;
    vectors?: StoredVectors;
  }[];
  private readonly indexOf = new Map<string, number>();
  private readonly cutoffs = new Map<string, number | null>();
  private readonly width: number;
  private band: Float32Array | null = null;

  constructor(
    private readonly profileId: string,
    verdicts: ReportVerdict[],
    vectorsOf: Map<string, StoredVectors>,
    private readonly textScore: (jobId: string, profileId: string) => number,
    private readonly opts: GateOptions,
  ) {
    this.verdicts = verdicts
      .filter((v) => KEPT.has(v.outcome))
      .map((v) => ({
        jobId: v.jobId,
        at: v.decidedAt.getTime(),
        vectors: vectorsOf.get(v.jobId),
      }))
      // Stable: equal times keep the input's order.
      .sort((a, b) => a.at - b.at);
    this.verdicts.forEach((v, i) => this.indexOf.set(v.jobId, i));
    this.width = opts.historyPerProfile + 1;
  }

  /**
   * B as of `at`: the latest `historyPerProfile` verdicts decided strictly before it,
   * never `selfId`'s. Only members with a vector.
   */
  asOf(at: number, selfId: string | null): HistoryAt {
    let lo = 0;
    let hi = this.verdicts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.verdicts[mid]!.at < at) lo = mid + 1;
      else hi = mid;
    }
    const before = lo;
    const own = selfId === null ? undefined : this.indexOf.get(selfId);
    const excluded = own !== undefined && own < before ? own : -1;
    const members: number[] = [];
    let taken = 0;
    for (
      let i = before - 1;
      i >= 0 && taken < this.opts.historyPerProfile;
      i--
    ) {
      if (i === excluded) continue;
      taken += 1;
      if (this.verdicts[i]!.vectors) members.push(i);
    }
    return { key: `${before}:${excluded}`, members };
  }

  /** The highest cosine between `vector` and B's job vectors; null with an empty B. */
  best(history: HistoryAt, vector: Float32Array): number | null {
    let best: number | null = null;
    for (const i of history.members) {
      const score = cosine(vector, this.verdicts[i]!.vectors!.vector);
      if (best === null || score > best) best = score;
    }
    return best;
  }

  /** Each B job's score, itself left out of its neighbours; the cutoff from them. */
  cutoff(history: HistoryAt): number | null {
    const cached = this.cutoffs.get(history.key);
    if (cached !== undefined) return cached;
    const scores = history.members.map((i) => {
      let score = this.textScore(this.verdicts[i]!.jobId, this.profileId);
      for (const j of history.members) {
        if (j !== i) score = Math.max(score, this.pair(i, j));
      }
      return score;
    });
    const cutoff = cutoffFor(scores, this.opts.margin, this.opts.minHistory);
    this.cutoffs.set(history.key, cutoff);
    return cutoff;
  }

  private pair(a: number, b: number): number {
    const [i, j] = a > b ? [a, b] : [b, a];
    const distance = i - j;
    const vector = (k: number) => this.verdicts[k]!.vectors!.vector;
    if (distance >= this.width) return cosine(vector(i), vector(j));
    this.band ??= new Float32Array(this.verdicts.length * this.width).fill(NaN);
    const slot = i * this.width + distance;
    if (Number.isNaN(this.band[slot]))
      this.band[slot] = cosine(vector(i), vector(j));
    return this.band[slot]!;
  }
}

/**
 * The shadow report: what a cutoff would have saved and lost, each job judged as of its
 * first-seen time T. A profile's B at T uses only verdicts decided before T and never the
 * job itself; its B jobs' scores leave each one out of its own neighbours. The text score
 * (A) uses the profile's current vector.
 */
export function buildGateReport(
  input: ReportInput,
  opts: GateOptions,
): GateReport {
  const { jobs, profiles } = input;
  const vectorsOf = new Map<string, StoredVectors>();
  for (const j of input.historyJobs) vectorsOf.set(j.jobId, j);
  for (const j of jobs) vectorsOf.set(j.jobId, j);

  const textScores = new Map<string, Map<string, number>>();
  const textScore = (jobId: string, profileId: string): number => {
    let scores = textScores.get(jobId);
    if (!scores) {
      scores = scoreJob(
        chunksOf(vectorsOf.get(jobId)!),
        profiles,
        new Map(),
      ).byProfile;
      textScores.set(jobId, scores);
    }
    return scores.get(profileId)!;
  };

  const verdictsOf = new Map<string, ReportVerdict[]>();
  for (const v of input.verdicts) {
    const list = verdictsOf.get(v.profileId) ?? [];
    list.push(v);
    verdictsOf.set(v.profileId, list);
  }

  // Profile by profile, so only one band of pair cosines is held at a time.
  const historyBest = profiles.map(() => new Float64Array(jobs.length));
  const cutoffs = profiles.map(() => new Float64Array(jobs.length));
  const gates: ProfileGate[] = profiles.map(({ profileId }, p) => {
    const history = new ProfileHistory(
      profileId,
      verdictsOf.get(profileId) ?? [],
      vectorsOf,
      textScore,
      opts,
    );
    jobs.forEach((job, n) => {
      const b = history.asOf(job.firstSeenAt.getTime(), job.jobId);
      historyBest[p]![n] = history.best(b, job.vector) ?? NaN;
      cutoffs[p]![n] = history.cutoff(b) ?? NaN;
    });
    const now = history.asOf(Infinity, null);
    return {
      profileId,
      historySize: now.members.length,
      cutoff: history.cutoff(now),
      wouldSkip: 0,
    };
  });

  const byKind = { job: counts(), post: counts() };
  const total = counts();
  const lostJobs: LostJob[] = [];

  jobs.forEach((job, n) => {
    const history = new Map<string, number>();
    const jobCutoffs = new Map<string, number | null>();
    profiles.forEach(({ profileId }, p) => {
      const best = historyBest[p]![n]!;
      if (!Number.isNaN(best)) history.set(profileId, best);
      const cutoff = cutoffs[p]![n]!;
      jobCutoffs.set(profileId, Number.isNaN(cutoff) ? null : cutoff);
    });
    const { byProfile, relevance } = scoreJob(chunksOf(job), profiles, history);

    profiles.forEach(({ profileId }, p) => {
      const cutoff = jobCutoffs.get(profileId);
      if (cutoff != null && byProfile.get(profileId)! < cutoff)
        gates[p]!.wouldSkip += 1;
    });

    const noCutoff =
      profiles.length === 0 || [...jobCutoffs.values()].some((c) => c === null);
    const skip = wouldSkip(byProfile, jobCutoffs);
    const lost = skip && job.outcomes.some((o) => KEPT.has(o));

    for (const c of [byKind[job.kind], total]) {
      c.scored += 1;
      if (noCutoff) c.noCutoff += 1;
      if (skip) c.wouldSkip += 1;
      if (skip && !job.prefilterSkipped) c.callsSaved += 1;
      if (lost) c.lost += 1;
    }
    if (lost) lostJobs.push({ jobId: job.jobId, kind: job.kind, ...relevance });
  });

  const historyWithoutVector = input.verdicts.filter(
    (v) => KEPT.has(v.outcome) && !vectorsOf.has(v.jobId),
  ).length;
  return { byKind, total, lostJobs, profiles: gates, historyWithoutVector };
}
