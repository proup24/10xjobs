import { MATCHER_VERSION } from '../config/matcher.config';
import type { MatchContext } from '../rules/decide';
import type { MatchProfile } from '../rules/types';
import {
  type DecisionInputs,
  type MatchCandidate,
  MatcherRepository,
  sortedAuthorKeys,
  type StaleFor,
  type StoredMatch,
  type UpsertResult,
} from '../repositories/matcher.repository';

type Stored = StoredMatch & { matcherVersion: number };

/** In-memory MatcherRepository for unit tests. */
export class MemoryMatcherRepository extends MatcherRepository {
  /** Matchable jobs and their current extraction. */
  candidates = new Map<string, MatchCandidate>();
  /** The stored facts hash per job; a candidate without one has stale facts. */
  factsHashes = new Map<string, string>();
  /** Jobs whose stored facts are closed. */
  closedJobs = new Set<string>();
  /** Jobs whose status is not `active` or that are archived (mirrors `deleteInactive` and `upsertMatches`). */
  inactiveJobs = new Set<string>();
  profiles: MatchProfile[] = [];
  rows: Stored[] = [];
  context: MatchContext = {
    places: {
      countriesOfRegion: new Map(),
      countryOfCity: new Map(),
      countries: new Set(),
    },
    tech: { implies: new Map(), languages: new Set() },
    rates: new Map(),
  };
  contextLoads = 0;
  /** What `tagsSignature` answers; a test changes it. */
  tags = 't1';
  upserts: StoredMatch[][] = [];
  /** The delivery ids `upsertMatches` reports; a test seeds them. */
  deliveryIds: string[] = [];
  emailIds: string[] = [];
  /** How many of the next saves answer `outdated`, whatever they read; a test seeds it. */
  outdatedSaves = 0;

  loadCandidate(jobId: string): Promise<MatchCandidate | null> {
    return Promise.resolve(this.candidates.get(jobId) ?? null);
  }

  listPublishedProfiles(
    opts: { onlyStaleFor?: StaleFor } = {},
  ): Promise<MatchProfile[]> {
    const stale = opts.onlyStaleFor;
    return Promise.resolve(
      this.profiles.filter(
        (p) =>
          !stale ||
          !this.rows.some(
            (r) =>
              r.profileId === p.id &&
              r.jobId === stale.jobId &&
              r.factsHash === stale.factsHash &&
              r.extractionId === stale.extractionId &&
              r.matcherVersion >= MATCHER_VERSION &&
              // A null profileVersion is stale; a null eligibilityVersion is not.
              r.profileVersion !== null &&
              r.profileVersion >= p.matchVersion &&
              (r.eligibilityVersion === null ||
                r.eligibilityVersion >= p.eligibilityVersion),
          ),
      ),
    );
  }

  loadContext(): Promise<MatchContext> {
    this.contextLoads += 1;
    return Promise.resolve(this.context);
  }

  tagsSignature(): Promise<string> {
    return Promise.resolve(this.tags);
  }

  upsertMatches(
    jobId: string,
    rows: StoredMatch[],
    read: DecisionInputs,
  ): Promise<UpsertResult> {
    this.upserts.push(rows);
    if (this.inactiveJobs.has(jobId))
      return Promise.resolve({
        status: 'saved',
        deliveryIds: [],
        emailIds: [],
      });
    if (this.outdatedSaves > 0) {
      this.outdatedSaves -= 1;
      return Promise.resolve({ status: 'outdated' });
    }
    if (!this.isCurrent(jobId, read) || this.hasNewerRow(rows))
      return Promise.resolve({ status: 'outdated' });
    for (const r of rows) {
      this.rows = this.rows.filter(
        (x) => !(x.profileId === r.profileId && x.jobId === r.jobId),
      );
      this.rows.push({ ...r, matcherVersion: MATCHER_VERSION });
    }
    return Promise.resolve({
      status: 'saved',
      deliveryIds: this.deliveryIds,
      emailIds: this.emailIds,
    });
  }

  /** Whether `read` is what the job's candidate and stored facts hash say now; a job with no candidate is not checked. */
  private isCurrent(jobId: string, read: DecisionInputs): boolean {
    const now = this.candidates.get(jobId);
    if (!now) return true;
    return (
      now.inputVersion === read.inputVersion &&
      now.extractionId === read.extractionId &&
      this.factsHashes.get(jobId) === read.factsHash &&
      now.post?.extractionId === read.post?.extractionId &&
      sortedAuthorKeys(now.post?.authors ?? []).join() ===
        (read.post?.authorKeys ?? []).join()
    );
  }

  private hasNewerRow(rows: StoredMatch[]): boolean {
    const newer = (stored: number | null, version: number | null) =>
      stored !== null && version !== null && stored > version;
    return rows.some((r) =>
      this.rows.some(
        (s) =>
          s.profileId === r.profileId &&
          s.jobId === r.jobId &&
          (newer(s.profileVersion, r.profileVersion) ||
            newer(s.eligibilityVersion, r.eligibilityVersion)),
      ),
    );
  }

  async listStaleJobs(limit: number): Promise<string[]> {
    const out: string[] = [];
    for (const [jobId, candidate] of this.candidates) {
      const factsHash = this.factsHashes.get(jobId);
      if (factsHash === undefined) out.push(jobId);
      else if (this.closedJobs.has(jobId)) continue;
      else if (
        (
          await this.listPublishedProfiles({
            onlyStaleFor: {
              jobId,
              factsHash,
              extractionId: candidate.extractionId,
            },
          })
        ).length > 0
      )
        out.push(jobId);
    }
    return out.slice(0, limit);
  }

  listMatchableJobs(): Promise<string[]> {
    return Promise.resolve([...this.candidates.keys()].sort());
  }

  deleteInactive(): Promise<number> {
    const keep = this.rows.filter((r) => !this.inactiveJobs.has(r.jobId));
    const n = this.rows.length - keep.length;
    this.rows = keep;
    return Promise.resolve(n);
  }

  matchesForJob(jobId: string): Promise<StoredMatch[]> {
    return Promise.resolve(this.rows.filter((r) => r.jobId === jobId));
  }
}
