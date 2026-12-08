import { EMBED_CONFIG } from '../config/embeddings.config';
import { EMBEDDING_MODELS } from '../models/models';
import { FakeEmbedder } from '../testing/fake.embedder';
import { MemoryEmbeddingsRepository } from '../testing/memory-embeddings.repository';
import { chunkJob } from '../text/job-text';
import type { ProfileTextInput } from '../text/profile-text';
import { EmbedService } from './embed.service';

const MODEL = 'bge-small-en-v1.5' as const;
const t0 = new Date('2026-12-01T08:00:00Z');
const t1 = new Date('2026-12-02T08:00:00Z');

/** An invented listing long enough to need several chunks. */
const LONG_JOB = {
  title: 'Platform Engineer',
  companyName: 'Northwind Robotics',
  location: 'Remote, Europe',
  descriptionText: Array.from(
    { length: 700 },
    (_, i) => `word${i % 97} kubernetes terraform`,
  ).join(' '),
  kind: 'job' as const,
  updatedAt: t0,
};

const PROFILE: ProfileTextInput = {
  profileId: 'p1',
  matchVersion: 1,
  position: 'platform_engineer',
  seniorities: ['senior'],
  skills: [
    { technology: 'kubernetes', importance: 9, mastery: 8 },
    { technology: 'terraform', importance: 7, mastery: 6 },
  ],
};

class CountingEmbedder extends FakeEmbedder {
  passageCalls = 0;
  queryCalls = 0;
  override embedPassages(texts: string[]) {
    this.passageCalls += 1;
    return super.embedPassages(texts);
  }
  override embedQueries(texts: string[]) {
    this.queryCalls += 1;
    return super.embedQueries(texts);
  }
}

describe('EmbedService', () => {
  let repo: MemoryEmbeddingsRepository;
  let embedder: CountingEmbedder;
  let service: EmbedService;

  beforeEach(() => {
    repo = new MemoryEmbeddingsRepository();
    embedder = new CountingEmbedder(MODEL);
    service = new EmbedService(repo, embedder);
  });

  it('leaves an unknown or out-of-scope job alone', async () => {
    expect(await service.embedJob('missing')).toBe('out_of_scope');
    expect(repo.jobRows.size).toBe(0);
    expect(repo.relevance.size).toBe(0);
    expect(embedder.passageCalls).toBe(0);
  });

  it('embeds a job once, then only touches it while its text is the same', async () => {
    repo.jobs.set('j1', { ...LONG_JOB });
    const n = chunkJob(LONG_JOB, embedder.countTokens.bind(embedder), {
      mode: EMBEDDING_MODELS[MODEL].mode,
      chunkTokens: EMBED_CONFIG.chunkTokens,
      overlapTokens: EMBED_CONFIG.overlapTokens,
    }).length;
    expect(n).toBeGreaterThan(1);

    expect(await service.embedJob('j1')).toBe('embedded');
    const stored = repo.jobRows.get(`j1|${MODEL}`)!;
    expect(stored.chunks).toHaveLength(n);
    expect(stored.vector).toHaveLength(384);
    expect(Math.hypot(...stored.vector)).toBeCloseTo(1, 6);
    expect(stored.jobUpdatedAt).toEqual(t0);
    expect(embedder.passageCalls).toBe(1);

    repo.jobs.set('j1', { ...LONG_JOB, updatedAt: t1 });
    expect(await service.embedJob('j1')).toBe('unchanged');
    expect(repo.touches).toEqual([
      { jobId: 'j1', model: MODEL, jobUpdatedAt: t1 },
    ]);
    expect(embedder.passageCalls).toBe(1);
    expect(repo.jobRows.get(`j1|${MODEL}`)!.jobUpdatedAt).toEqual(t1);
  });

  it('re-embeds a job whose text changed', async () => {
    repo.jobs.set('j1', { ...LONG_JOB });
    await service.embedJob('j1');
    repo.jobs.set('j1', {
      ...LONG_JOB,
      title: 'Staff Platform Engineer',
      updatedAt: t1,
    });
    expect(await service.embedJob('j1')).toBe('embedded');
    expect(embedder.passageCalls).toBe(2);
    expect(repo.touches).toEqual([]);
  });

  it('saves a null relevance when no profile is published', async () => {
    repo.jobs.set('j1', { ...LONG_JOB });
    await service.embedJob('j1');
    expect(repo.relevance.get(`j1|${MODEL}`)?.relevance).toEqual({
      bestScore: null,
      bestProfileId: null,
      textScore: null,
      historyScore: null,
    });
  });

  it('scores a job against the published profiles and their history', async () => {
    repo.profiles.push(PROFILE);
    await service.refreshProfiles();
    // A history job with the same text as the new one: its job vector is the same.
    repo.jobs.set('old', { ...LONG_JOB });
    await service.embedJob('old');
    repo.history.set('p1', ['old']);

    repo.jobs.set('j1', { ...LONG_JOB });
    await service.embedJob('j1');
    const saved = repo.relevance.get(`j1|${MODEL}`)!;
    expect(saved.relevance.bestProfileId).toBe('p1');
    expect(saved.relevance.historyScore).toBeCloseTo(1, 6);
    expect(saved.relevance.textScore).toBeGreaterThan(0);
    expect(saved.relevance.bestScore).toBeCloseTo(1, 6);
  });

  it('re-embeds a profile once after its matchVersion moves', async () => {
    repo.profiles.push(PROFILE);
    expect(await service.refreshProfiles()).toBe(1);
    expect(await service.refreshProfiles()).toBe(0);
    expect(embedder.queryCalls).toBe(1);
    expect(repo.profileRows.get(`p1|${MODEL}`)?.matchVersion).toBe(1);

    repo.profiles[0] = { ...PROFILE, matchVersion: 2 };
    expect(await service.refreshProfiles()).toBe(1);
    expect(await service.refreshProfiles()).toBe(0);
    expect(embedder.queryCalls).toBe(2);
    expect(repo.profileRows.get(`p1|${MODEL}`)?.matchVersion).toBe(2);
  });

  it('scores a job left unscored by a failed run, from its stored vectors', async () => {
    repo.profiles.push(PROFILE);
    await service.refreshProfiles();
    repo.jobs.set('j1', { ...LONG_JOB });
    const save = repo.saveRelevance.bind(repo);
    let fail = true;
    repo.saveRelevance = (...args) => {
      if (fail) {
        fail = false;
        return Promise.reject(new Error('connection reset'));
      }
      return save(...args);
    };
    await expect(service.embedJob('j1')).rejects.toThrow('connection reset');
    expect(repo.relevance.size).toBe(0);
    expect(embedder.passageCalls).toBe(1);

    expect(await service.embedJob('j1')).toBe('unchanged');
    expect(embedder.passageCalls).toBe(1);
    expect(repo.relevance.get(`j1|${MODEL}`)?.relevance.bestProfileId).toBe(
      'p1',
    );
    // Once scored, an unchanged job is only touched.
    expect(await service.embedJob('j1')).toBe('unchanged');
    expect(repo.touches).toHaveLength(2);
  });

  it('delegates the retention sweep', async () => {
    const now = new Date('2026-12-08T00:00:00Z');
    expect(await service.sweepRetention(now)).toEqual({
      chunks: 0,
      jobs: 0,
      profiles: 0,
    });
    expect(repo.sweeps).toEqual([now]);
  });
});
