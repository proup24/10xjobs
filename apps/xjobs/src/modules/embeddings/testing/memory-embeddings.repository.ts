import type { ModelName } from '../models/models';
import {
  type EmbeddableJob,
  EmbeddingsRepository,
  type RetentionSweep,
} from '../repositories/embeddings.repository';
import type { ProfileVector, Relevance } from '../scoring/score';
import { cosine } from '../scoring/vectors';
import type { ProfileTextInput } from '../text/profile-text';

interface StoredJob {
  jobUpdatedAt: Date;
  textHash: string;
  chunks: number[][];
  vector: number[];
}

interface StoredProfile {
  matchVersion: number;
  textHash: string;
  vector: number[];
}

const key = (id: string, model: ModelName) => `${id}|${model}`;

/** In-memory EmbeddingsRepository for unit tests. Rows are keyed `<id>|<model>`. */
export class MemoryEmbeddingsRepository extends EmbeddingsRepository {
  /** Embeddable jobs; a job not here is out of scope. */
  jobs = new Map<string, EmbeddableJob>();
  jobRows = new Map<string, StoredJob>();
  /** Published profiles. */
  profiles: ProfileTextInput[] = [];
  profileRows = new Map<string, StoredProfile>();
  /** Each profile's history (B) job ids. */
  history = new Map<string, string[]>();
  relevance = new Map<string, { relevance: Relevance; at: Date }>();
  touches: { jobId: string; model: ModelName; jobUpdatedAt: Date }[] = [];
  sweeps: Date[] = [];

  listStale(model: ModelName, limit: number): Promise<string[]> {
    const stale = [...this.jobs]
      .filter(([id, job]) => {
        const row = this.jobRows.get(key(id, model));
        return !row || job.updatedAt > row.jobUpdatedAt;
      })
      .map(([id]) => id);
    return Promise.resolve(stale.slice(0, limit));
  }

  loadJob(jobId: string): Promise<EmbeddableJob | null> {
    return Promise.resolve(this.jobs.get(jobId) ?? null);
  }

  storedHash(jobId: string, model: ModelName): Promise<string | null> {
    return Promise.resolve(
      this.jobRows.get(key(jobId, model))?.textHash ?? null,
    );
  }

  saveJob(
    jobId: string,
    model: ModelName,
    jobUpdatedAt: Date,
    textHash: string,
    chunks: number[][],
    vector: number[],
  ): Promise<void> {
    this.jobRows.set(key(jobId, model), {
      jobUpdatedAt,
      textHash,
      chunks,
      vector,
    });
    return Promise.resolve();
  }

  loadJobVectors(
    jobId: string,
    model: ModelName,
  ): Promise<{ chunks: number[][]; vector: number[] } | null> {
    const row = this.jobRows.get(key(jobId, model));
    return Promise.resolve(
      row ? { chunks: row.chunks, vector: row.vector } : null,
    );
  }

  hasRelevance(jobId: string, model: ModelName): Promise<boolean> {
    return Promise.resolve(this.relevance.has(key(jobId, model)));
  }

  touchJob(jobId: string, model: ModelName, jobUpdatedAt: Date): Promise<void> {
    this.touches.push({ jobId, model, jobUpdatedAt });
    const row = this.jobRows.get(key(jobId, model));
    if (row) row.jobUpdatedAt = jobUpdatedAt;
    return Promise.resolve();
  }

  listProfilesToEmbed(model: ModelName): Promise<ProfileTextInput[]> {
    return Promise.resolve(
      this.profiles.filter(
        (p) =>
          this.profileRows.get(key(p.profileId, model))?.matchVersion !==
          p.matchVersion,
      ),
    );
  }

  saveProfile(
    profileId: string,
    model: ModelName,
    matchVersion: number,
    textHash: string,
    vector: number[],
  ): Promise<void> {
    this.profileRows.set(key(profileId, model), {
      matchVersion,
      textHash,
      vector,
    });
    return Promise.resolve();
  }

  loadProfileVectors(model: ModelName): Promise<ProfileVector[]> {
    const out: ProfileVector[] = [];
    for (const p of this.profiles) {
      const row = this.profileRows.get(key(p.profileId, model));
      if (row) out.push({ profileId: p.profileId, vector: row.vector });
    }
    return Promise.resolve(out);
  }

  historyBest(
    model: ModelName,
    vector: number[],
    excludeJobId: string,
  ): Promise<Map<string, number>> {
    const best = new Map<string, number>();
    for (const [profileId, jobIds] of this.history) {
      for (const jobId of jobIds) {
        const row = this.jobRows.get(key(jobId, model));
        if (jobId === excludeJobId || !row) continue;
        const score = cosine(vector, row.vector);
        best.set(profileId, Math.max(best.get(profileId) ?? -Infinity, score));
      }
    }
    return Promise.resolve(best);
  }

  saveRelevance(
    jobId: string,
    model: ModelName,
    relevance: Relevance,
    at: Date,
  ): Promise<void> {
    this.relevance.set(key(jobId, model), { relevance, at });
    return Promise.resolve();
  }

  /** Records the call; the rules themselves are tested on PostgreSQL. */
  sweepRetention(now: Date): Promise<RetentionSweep> {
    this.sweeps.push(now);
    return Promise.resolve({ chunks: 0, jobs: 0, profiles: 0 });
  }
}
