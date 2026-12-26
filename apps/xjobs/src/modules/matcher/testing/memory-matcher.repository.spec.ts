import type { StoredMatch } from '../repositories/matcher.repository';
import { exampleProfile } from '../rules/fixtures.testing';
import { MemoryMatcherRepository } from './memory-matcher.repository';

const row = (jobId: string): StoredMatch =>
  ({
    profileId: 'p',
    userId: 'u',
    jobId,
    extractionId: 'e',
    factsHash: 'h',
    profileVersion: null,
    eligibilityVersion: null,
    outcome: 'qualified',
    unverified: false,
    review: null,
    locationTier: null,
    locationRank: null,
    stackMissing: null,
    checks: [],
    fitSources: null,
    placePostedAt: null,
    placeFirstSeenAt: null,
  }) as StoredMatch;

const read = {
  inputVersion: 0,
  extractionId: 'e',
  factsHash: 'h',
  post: null,
};
const save = (repo: MemoryMatcherRepository, r: StoredMatch) =>
  repo.upsertMatches(r.jobId, [r], read);

describe('MemoryMatcherRepository.deleteInactive', () => {
  it('deletes only rows of jobs marked inactive', async () => {
    const repo = new MemoryMatcherRepository();
    for (const id of ['merged', 'active', 'unknown']) await save(repo, row(id));
    repo.inactiveJobs.add('merged');
    expect(await repo.deleteInactive()).toBe(1);
    expect((await repo.matchesForJob('merged')).length).toBe(0);
    expect((await repo.matchesForJob('active')).length).toBe(1);
    expect((await repo.matchesForJob('unknown')).length).toBe(1);
  });
});

describe('MemoryMatcherRepository.upsertMatches', () => {
  it('saves nothing for a job marked inactive', async () => {
    const repo = new MemoryMatcherRepository();
    repo.inactiveJobs.add('merged');
    for (const id of ['merged', 'active']) await save(repo, row(id));
    expect(repo.rows.map((r) => r.jobId)).toEqual(['active']);
  });

  it('is outdated on inputs that changed or a newer stored row', async () => {
    const repo = new MemoryMatcherRepository();
    const candidate = {
      extractionId: 'e',
      inputVersion: 0,
      kind: 'job' as const,
      post: null,
      places: null,
    };
    repo.candidates.set('j', candidate);
    repo.factsHashes.set('j', 'h');
    const versioned = { ...row('j'), profileVersion: 2, eligibilityVersion: 1 };
    expect((await save(repo, versioned)).status).toBe('saved');
    const outdated = { status: 'outdated' };
    expect(await save(repo, { ...versioned, profileVersion: 1 })).toEqual(
      outdated,
    );
    expect(await save(repo, { ...versioned, eligibilityVersion: 0 })).toEqual(
      outdated,
    );
    repo.factsHashes.set('j', 'h2');
    expect(await save(repo, versioned)).toEqual(outdated);
    repo.factsHashes.delete('j');
    expect(await save(repo, versioned)).toEqual(outdated);
    repo.factsHashes.set('j', 'h');
    repo.candidates.set('j', { ...candidate, inputVersion: 1 });
    expect(await save(repo, versioned)).toEqual(outdated);
    expect(repo.rows).toHaveLength(1);
  });
});

describe('MemoryMatcherRepository.listPublishedProfiles', () => {
  const stale = { jobId: 'j', factsHash: 'h', extractionId: 'e' };

  it('lists a profile whose row is on an older matchVersion, not one on the current version or a null one', async () => {
    const repo = new MemoryMatcherRepository();
    const p = { ...exampleProfile(), id: 'p', matchVersion: 3 };
    repo.profiles = [p];
    const decided = (profileVersion: number | null) => ({
      ...row('j'),
      profileId: 'p',
      matcherVersion: Number.MAX_SAFE_INTEGER,
      profileVersion,
    });
    const ids = async () =>
      (await repo.listPublishedProfiles({ onlyStaleFor: stale })).map(
        (x) => x.id,
      );
    await save(repo, decided(3));
    expect(await ids()).toEqual([]);
    p.matchVersion = 4;
    expect(await ids()).toEqual(['p']);
    await save(repo, decided(null));
    expect(await ids()).toEqual(['p']);
  });
});
