import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  FACTS_SCHEMA_VERSIONS,
  parseStoredDocument,
} from 'src/modules/processor/schema/extraction';
import { canonical } from 'src/modules/processor/rules/input';
import { FACTS_VERSION } from '../config/facts.config';
import type { PlaceVocabulary } from '../places/resolver';
import { PlaceVocabularyRepository } from '../places/place-vocabulary.repository';
import {
  FactsRepository,
  type SavedFacts,
} from '../repositories/facts.repository';
import { combineFacts } from '../rules/combine';
import { listingFacts } from '../rules/listing';
import type { JobFactsDocument } from '../schema/facts';

type Skipped = {
  status: 'skipped';
  /** `invalid_document`: a v3–v5 row whose stored document does not parse. */
  reason: 'no_extraction' | 'old_schema' | 'invalid_document';
};

export type ComputeResult = { status: 'computed'; row: SavedFacts } | Skipped;

export type BuildResult =
  | {
      status: 'built';
      /** Whether the facts hash differs from the stored one (the row is saved either way). */
      changed: boolean;
      facts: JobFactsDocument;
      factsHash: string;
      extractionId: string;
      /** The job's `factsInputVersion` the facts were built from. */
      inputVersion: number;
    }
  /** The job changed since its inputs were read, or is gone: nothing was saved. */
  | { status: 'outdated' }
  | Skipped;

/** Clock token; defaults to the current time. Tests provide their own. */
export const FACTS_CLOCK = Symbol('FACTS_CLOCK');

/** How long a changed country or region may go unseen. A changed city is seen at once. */
const VOCAB_TTL_MS = 10 * 60_000;

export function hashFacts(facts: JobFactsDocument): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(facts)))
    .digest('hex');
}

@Injectable()
export class FactsService {
  private readonly logger = new Logger(FactsService.name);
  private vocab: {
    value: PlaceVocabulary;
    cities: string;
    loadedAt: number;
  } | null = null;

  constructor(
    private readonly repo: FactsRepository,
    private readonly vocabulary: PlaceVocabularyRepository,
    @Optional()
    @Inject(FACTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Combines the job's description and listing facts and stores them, even when nothing changed. */
  async build(jobId: string): Promise<BuildResult> {
    const computed = await this.compute(jobId);
    if (computed.status === 'skipped') return computed;
    const { row } = computed;
    const before = await this.repo.current(jobId);
    // Saved even when unchanged: inputVersion, extractionId and factsVersion must
    // move or the stale sweep would pick the job again forever.
    if (!(await this.repo.save(row))) return { status: 'outdated' };
    return {
      status: 'built',
      changed: before?.factsHash !== row.factsHash,
      facts: row.facts,
      factsHash: row.factsHash,
      extractionId: row.extractionId,
      inputVersion: row.inputVersion,
    };
  }

  /** The row `build` would store; writes nothing. */
  async compute(jobId: string): Promise<ComputeResult> {
    const inputs = await this.repo.loadInputs(jobId);
    if (!inputs) return { status: 'skipped', reason: 'no_extraction' };
    if (!FACTS_SCHEMA_VERSIONS.includes(inputs.schemaVersion))
      return { status: 'skipped', reason: 'old_schema' };
    // v5 is read as is; v4 and v3 (the same openings) are translated by combineFacts.
    const stored = parseStoredDocument(inputs.extraction);
    if (
      stored?.version !== 5 &&
      stored?.version !== 4 &&
      stored?.version !== 3
    ) {
      this.logger.warn(
        `job ${jobId}: extraction ${inputs.extractionId} is schema v${inputs.schemaVersion} but its document is not a valid document of that version; no facts built`,
      );
      return { status: 'skipped', reason: 'invalid_document' };
    }
    const now = this.clock();
    const vocab = await this.loadVocabulary(now.getTime());
    const { facts, conflicts } = combineFacts({
      extraction: stored.document,
      listing: listingFacts(inputs.listing, vocab),
      vocab,
      now,
      descriptionText: inputs.descriptionText,
    });
    return {
      status: 'computed',
      row: {
        jobId,
        extractionId: inputs.extractionId,
        builtAt: inputs.jobUpdatedAt,
        // The version loaded, so the save refuses the facts after a change made since.
        inputVersion: inputs.inputVersion,
        factsVersion: FACTS_VERSION,
        factsHash: hashFacts(facts),
        facts,
        closed: facts.closed,
        conflicts,
      },
    };
  }

  /**
   * Facts built from an old city list would be saved with the current inputVersion and never be
   * built again. Called after the job's inputs are read: a city change commits with the
   * inputVersion it raises, and a proposed city before the extraction that names it, so
   * whoever read those sees the city here.
   */
  private async loadVocabulary(at: number): Promise<PlaceVocabulary> {
    const cities = await this.vocabulary.citiesSignature();
    if (
      this.vocab?.cities === cities &&
      at - this.vocab.loadedAt < VOCAB_TTL_MS
    )
      return this.vocab.value;
    const value = await this.vocabulary.load();
    this.vocab = { value, cities, loadedAt: at };
    return value;
  }
}
