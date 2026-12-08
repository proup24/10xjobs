import { Inject, Injectable } from '@nestjs/common';
import { EMBED_CONFIG } from '../config/embeddings.config';
import type { Embedder } from '../embedder';
import { EMBEDDING_MODELS } from '../models/models';
import {
  EmbeddingsRepository,
  type RetentionSweep,
} from '../repositories/embeddings.repository';
import { scoreJob } from '../scoring/score';
import { meanNormalized } from '../scoring/vectors';
import { chunkJob, textHash } from '../text/job-text';
import { profileText } from '../text/profile-text';

/** The `Embedder` the service runs (one model per process). */
export const EMBEDDER = Symbol('EMBEDDER');

export type EmbedOutcome = 'out_of_scope' | 'unchanged' | 'embedded';

/** Embeds jobs and profiles with one model, scores jobs, and applies retention. */
@Injectable()
export class EmbedService {
  constructor(
    private readonly repo: EmbeddingsRepository,
    @Inject(EMBEDDER) private readonly embedder: Embedder,
  ) {}

  /**
   * Embeds the job when its text changed since its rows were built, then scores it
   * against every published profile. Same text: the rows are only marked current.
   */
  async embedJob(jobId: string): Promise<EmbedOutcome> {
    const model = this.embedder.model;
    const job = await this.repo.loadJob(jobId);
    if (!job) return 'out_of_scope';

    const texts = chunkJob(job, (t) => this.embedder.countTokens(t), {
      mode: EMBEDDING_MODELS[model].mode,
      chunkTokens: EMBED_CONFIG.chunkTokens,
      overlapTokens: EMBED_CONFIG.overlapTokens,
    });
    const hash = textHash(texts);
    if ((await this.repo.storedHash(jobId, model)) === hash) {
      await this.repo.touchJob(jobId, model, job.updatedAt);
      return 'unchanged';
    }

    const chunks = await this.embedder.embedPassages(texts);
    const vector = meanNormalized(chunks);
    await this.repo.saveJob(jobId, model, job.updatedAt, hash, chunks, vector);

    const [history, profiles] = await Promise.all([
      this.repo.historyBest(model, vector, jobId),
      this.repo.loadProfileVectors(model),
    ]);
    const { relevance } = scoreJob(chunks, profiles, history);
    await this.repo.saveRelevance(jobId, model, relevance, new Date());
    return 'embedded';
  }

  /** Embeds each published profile with no vector at its current `matchVersion`; returns how many. */
  async refreshProfiles(): Promise<number> {
    const model = this.embedder.model;
    const profiles = await this.repo.listProfilesToEmbed(model);
    for (const p of profiles) {
      const text = profileText(p);
      const [vector] = await this.embedder.embedQueries([text]);
      if (!vector) throw new Error('embedQueries returned no vector');
      await this.repo.saveProfile(
        p.profileId,
        model,
        p.matchVersion,
        textHash([text]),
        vector,
      );
    }
    return profiles.length;
  }

  sweepRetention(now: Date): Promise<RetentionSweep> {
    return this.repo.sweepRetention(now);
  }
}
