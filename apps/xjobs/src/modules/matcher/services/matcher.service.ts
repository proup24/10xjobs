import { Inject, Injectable, Optional } from '@nestjs/common';
import { PlaceVocabularyRepository } from 'src/modules/facts/places/place-vocabulary.repository';
import { FactsService } from 'src/modules/facts/services/facts.service';
import { decide, type MatchContext } from '../rules/decide';
import { fitArrangements, fitPlaces } from '../rules/fit-places';
import type { MatchJob, MatchProfile, PostContext } from '../rules/types';
import {
  type CandidatePost,
  type MatchCandidate,
  MatcherRepository,
  sortedAuthorKeys,
  type StoredMatch,
} from '../repositories/matcher.repository';

export type MatchOutcome =
  | { status: 'not_matchable' }
  /** A matchable job whose stored extraction does not parse: only a new extraction helps. */
  | { status: 'unreadable' }
  /** The job expired: it is not decided again, and its rows stay. */
  | { status: 'closed' }
  | {
      status: 'matched';
      profiles: number;
      qualified: number;
      /** Webhook deliveries created by this decision, to hand to the webhook queue. */
      deliveryIds: string[];
      /** Email rows created by this decision (qualified post roles), for the email queue. */
      emailIds: string[];
    };

/** Clock token; defaults to Date.now. Tests provide their own. */
export const MATCHER_CLOCK = Symbol('MATCHER_CLOCK');

/** How often `matchJob` starts again when an input changed during its run. */
export const MAX_RESTARTS = 3;

const DAY_MS = 86_400_000;

/** How long a changed region or rate may go unseen. A changed city or tag is seen at once. */
const CONTEXT_TTL_MS = 10 * 60_000;

@Injectable()
export class MatcherService {
  private context: {
    value: MatchContext;
    cities: string;
    tags: string;
    loadedAt: number;
  } | null = null;

  constructor(
    private readonly repo: MatcherRepository,
    private readonly facts: FactsService,
    private readonly vocabulary: PlaceVocabularyRepository,
    @Optional()
    @Inject(MATCHER_CLOCK)
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Builds the job's facts, then decides it for every published profile whose
   * row is stale (all of them when force). A role job too, whether a profile
   * has post search on or not. A closed job keeps its rows. Starts again when an
   * input changed since it was read, so an older run never overwrites a newer one.
   */
  async matchJob(
    jobId: string,
    opts: { force?: boolean } = {},
  ): Promise<MatchOutcome> {
    for (let restarts = 0; restarts <= MAX_RESTARTS; restarts++) {
      const outcome = await this.runOnce(jobId, opts);
      if (outcome.status !== 'outdated') return outcome;
    }
    throw new Error('inputs changed during every run');
  }

  /** One run, on inputs all read again. */
  private async runOnce(
    jobId: string,
    opts: { force?: boolean },
  ): Promise<MatchOutcome | { status: 'outdated' }> {
    const candidate = await this.repo.loadCandidate(jobId);
    if (!candidate) return { status: 'not_matchable' };
    const built = await this.facts.build(jobId);
    if (built.status === 'outdated') return built;
    if (built.status === 'skipped')
      return {
        status:
          built.reason === 'invalid_document' ? 'unreadable' : 'not_matchable',
      };
    // The save checks the version the facts read; the candidate's places must be of it too.
    if (
      candidate.inputVersion !== built.inputVersion ||
      candidate.extractionId !== built.extractionId
    )
      return { status: 'outdated' };
    if (built.facts.closed) return { status: 'closed' };
    const profiles = await this.repo.listPublishedProfiles(
      opts.force
        ? {}
        : {
            onlyStaleFor: {
              jobId,
              factsHash: built.factsHash,
              extractionId: built.extractionId,
            },
          },
    );
    if (profiles.length === 0)
      return {
        status: 'matched',
        profiles: 0,
        qualified: 0,
        deliveryIds: [],
        emailIds: [],
      };
    const rows = await this.decideRows(
      { ...built, jobId },
      candidate,
      profiles,
    );
    const saved = await this.repo.upsertMatches(jobId, rows, {
      inputVersion: built.inputVersion,
      extractionId: built.extractionId,
      factsHash: built.factsHash,
      post: candidate.post && {
        postId: candidate.post.postId,
        extractionId: candidate.post.extractionId,
        authorKeys: sortedAuthorKeys(candidate.post.authors),
      },
    });
    if (saved.status === 'outdated') return saved;
    return {
      status: 'matched',
      profiles: rows.length,
      qualified: rows.filter((r) => r.outcome === 'qualified').length,
      deliveryIds: saved.deliveryIds,
      emailIds: saved.emailIds,
    };
  }

  /**
   * What a forced `matchJob` would store, for every published profile; writes
   * nothing. Null when the job is not matchable or is closed.
   */
  async preview(
    jobId: string,
  ): Promise<{ factsHash: string; rows: StoredMatch[] } | null> {
    const candidate = await this.repo.loadCandidate(jobId);
    if (!candidate) return null;
    const computed = await this.facts.compute(jobId);
    if (computed.status === 'skipped' || computed.row.closed) return null;
    const profiles = await this.repo.listPublishedProfiles();
    return {
      factsHash: computed.row.factsHash,
      rows: await this.decideRows(computed.row, candidate, profiles),
    };
  }

  /** Decides the job for each profile: the rows as stored. */
  private async decideRows(
    input: Pick<MatchJob, 'jobId' | 'extractionId' | 'factsHash' | 'facts'>,
    candidate: MatchCandidate,
    profiles: MatchProfile[],
  ): Promise<StoredMatch[]> {
    const job: MatchJob = {
      jobId: input.jobId,
      extractionId: input.extractionId,
      factsHash: input.factsHash,
      facts: input.facts,
      post: candidate.post ? this.postContext(candidate.post) : null,
    };
    const ctx = await this.loadContext();
    return profiles.map((profile) => {
      const decision = decide(job, profile, ctx);
      // A job posted in several places reads, per profile, the times of the places that
      // fit it; only a row the user may see (qualified or review) needs them.
      const times =
        decision.outcome === 'rejected' || !candidate.places
          ? null
          : fitPlaces(
              job.facts.listingPlaces,
              candidate.places,
              profile,
              ctx.places,
              fitArrangements(decision.checks, job.facts.openings),
            );
      return {
        ...decision,
        profileId: profile.id,
        userId: profile.userId,
        jobId: job.jobId,
        extractionId: job.extractionId,
        factsHash: job.factsHash,
        profileVersion: profile.matchVersion,
        eligibilityVersion: profile.eligibilityVersion,
        fitSources: times?.fitSources ?? null,
        placePostedAt: times?.placePostedAt ?? null,
        placeFirstSeenAt: times?.placeFirstSeenAt ?? null,
      };
    });
  }

  /** The post's age is read on the matcher clock, at decision time. */
  private postContext(post: CandidatePost): PostContext {
    return {
      verdictConfidence: post.verdictConfidence,
      authors: post.authors,
      ageDays:
        post.postedAt === null
          ? null
          : (this.now() - post.postedAt.getTime()) / DAY_MS,
    };
  }

  private async loadContext(): Promise<MatchContext> {
    const at = this.now();
    // The facts may name a city added since the context was read.
    const cities = await this.vocabulary.citiesSignature();
    // One after the other: a caller may run both on one transaction.
    const tags = await this.repo.tagsSignature();
    if (
      this.context?.cities === cities &&
      this.context.tags === tags &&
      at - this.context.loadedAt < CONTEXT_TTL_MS
    )
      return this.context.value;
    const value = await this.repo.loadContext();
    // An empty rates map (a fresh table before the first refresh) is not cached, so the
    // rates are read again as soon as they land rather than ten minutes later.
    this.context =
      value.rates.size > 0 ? { value, cities, tags, loadedAt: at } : null;
    return value;
  }
}
