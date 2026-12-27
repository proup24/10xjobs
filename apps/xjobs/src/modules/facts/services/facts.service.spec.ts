import { Logger } from '@nestjs/common';
import { fixtureDocument } from '../../processor/schema/fixture.testing';
import { FACTS_VERSION } from '../config/facts.config';
import { PlaceVocabularyRepository } from '../places/place-vocabulary.repository';
import type { PlaceVocabulary } from '../places/resolver';
import type { ListingRow } from '../rules/listing';
import { MemoryFactsRepository } from '../testing/memory-facts.repository';
import { FactsService } from './facts.service';

const vocab: PlaceVocabulary = {
  regions: new Set(['EMEA']),
  countries: new Set(['FR']),
  cities: new Map(),
  countryNames: new Map(),
  cityCountries: new Map(),
  cityNames: new Map(),
  regionCountries: new Map([['EMEA', new Set(['FR'])]]),
};

class StubVocabulary extends PlaceVocabularyRepository {
  loads = 0;
  signature = 's1';
  citiesSignature(): Promise<string> {
    return Promise.resolve(this.signature);
  }
  load(): Promise<PlaceVocabulary> {
    this.loads += 1;
    return Promise.resolve(vocab);
  }
}

const listing = (p: Partial<ListingRow> = {}): ListingRow => ({
  workplaceType: null,
  countryCode: null,
  regionCode: null,
  city: null,
  geoId: null,
  location: null,
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  salaryPeriod: null,
  salaryProvidedByEmployer: null,
  experienceLevel: null,
  contractType: null,
  expiresAt: null,
  places: null,
  ...p,
});

const JOB = '00000000-0000-4000-8000-000000000001';
const UPDATED_AT = new Date('2026-11-12T11:00:00Z');

function setup(
  over: {
    schemaVersion?: number;
    listing?: ListingRow;
    extraction?: unknown;
    extractedAt?: Date;
  } = {},
) {
  const repo = new MemoryFactsRepository();
  const vocabulary = new StubVocabulary();
  let now = new Date('2026-11-12T12:00:00Z');
  const service = new FactsService(repo, vocabulary, () => now);
  repo.inputs.set(JOB, {
    extractionId: 'e1',
    extraction: over.extraction ?? fixtureDocument(),
    schemaVersion: over.schemaVersion ?? 3,
    extractedAt: over.extractedAt ?? new Date('2026-11-12T11:00:00Z'),
    jobUpdatedAt: UPDATED_AT,
    inputVersion: 3,
    descriptionText: null,
    listing: over.listing ?? listing({ workplaceType: 'onsite' }),
  });
  return {
    repo,
    vocabulary,
    service,
    advance: (ms: number) => (now = new Date(now.getTime() + ms)),
  };
}

describe('FactsService', () => {
  it('builds from a v3 extraction and saves conflicts', async () => {
    const { service, repo } = setup();
    const result = await service.build(JOB);
    expect(result).toMatchObject({
      status: 'built',
      changed: true,
      extractionId: 'e1',
      inputVersion: 3,
    });
    const row = repo.rows.get(JOB);
    expect(row?.factsVersion).toBe(FACTS_VERSION);
    expect(row?.factsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(repo.conflictsByJob.get(JOB)?.map((c) => c.field)).toEqual([
      'arrangement',
    ]);
  });

  it('compute saves nothing', async () => {
    const { service, repo } = setup();
    expect(await service.compute(JOB)).toMatchObject({
      status: 'computed',
      row: { jobId: JOB, extractionId: 'e1', inputVersion: 3 },
    });
    expect(repo.saves).toBe(0);
    expect(repo.rows.size).toBe(0);
    expect(repo.conflictsByJob.size).toBe(0);
  });

  it('build is outdated when the job changed since its inputs were read', async () => {
    const { service, repo, vocabulary } = setup();
    vi.spyOn(vocabulary, 'load').mockImplementationOnce(() => {
      repo.inputs.set(JOB, { ...repo.inputs.get(JOB)!, inputVersion: 4 });
      return Promise.resolve(vocab);
    });
    expect(await service.build(JOB)).toEqual({ status: 'outdated' });
    expect(repo.saves).toBe(0);
    expect(repo.rows.size).toBe(0);
    expect(await service.build(JOB)).toMatchObject({
      status: 'built',
      inputVersion: 4,
    });
  });

  it('build saves exactly what compute returns', async () => {
    const { service, repo } = setup();
    const save = vi.spyOn(repo, 'save');
    const computed = await service.compute(JOB);
    if (computed.status !== 'computed') throw new Error(computed.reason);
    await service.build(JOB);
    expect(save.mock.calls).toEqual([[computed.row]]);
  });

  it('skips a job whose extraction is v2', async () => {
    const { service, repo } = setup({ schemaVersion: 2 });
    expect(await service.build(JOB)).toEqual({
      status: 'skipped',
      reason: 'old_schema',
    });
    expect(repo.saves).toBe(0);
  });

  it('skips a v3 row whose document is invalid, and says which job', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const { service, repo } = setup({ extraction: { version: 3, junk: true } });
    expect(await service.build(JOB)).toEqual({
      status: 'skipped',
      reason: 'invalid_document',
    });
    expect(repo.saves).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(JOB));
    warn.mockRestore();
  });

  it('skips a job without a current extraction', async () => {
    const { service } = setup();
    expect(await service.build('missing')).toEqual({
      status: 'skipped',
      reason: 'no_extraction',
    });
  });

  it('changed is false when the facts hash is unchanged', async () => {
    const { service } = setup();
    await service.build(JOB);
    const second = await service.build(JOB);
    expect(second).toMatchObject({ status: 'built', changed: false });
  });

  it('saves the input version it loaded, also on an unchanged rebuild', async () => {
    const { service, repo } = setup();
    await service.build(JOB);
    expect(repo.rows.get(JOB)!.inputVersion).toBe(3);
    repo.inputs.set(JOB, { ...repo.inputs.get(JOB)!, inputVersion: 4 });
    expect(await service.build(JOB)).toMatchObject({ changed: false });
    expect(repo.saves).toBe(2);
    expect(repo.rows.get(JOB)!.inputVersion).toBe(4);
  });

  it("rebuild replaces the job's conflicts", async () => {
    const { service, repo } = setup();
    await service.build(JOB);
    expect(repo.conflictsByJob.get(JOB)).toHaveLength(1);
    repo.inputs.set(JOB, {
      ...repo.inputs.get(JOB)!,
      listing: listing({ workplaceType: 'remote' }),
    });
    await service.build(JOB);
    expect(repo.conflictsByJob.get(JOB)).toEqual([]);
  });

  it('caches the vocabulary for 10 minutes', async () => {
    const { service, vocabulary, advance } = setup();
    await service.build(JOB);
    advance(9 * 60_000);
    await service.build(JOB);
    expect(vocabulary.loads).toBe(1);
    advance(2 * 60_000);
    await service.build(JOB);
    expect(vocabulary.loads).toBe(2);
  });

  it('reads the vocabulary again as soon as the cities changed', async () => {
    const { service, vocabulary } = setup();
    await service.build(JOB);
    vocabulary.signature = 's2';
    await service.build(JOB);
    expect(vocabulary.loads).toBe(2);
    await service.build(JOB);
    expect(vocabulary.loads).toBe(2);
  });

  it('a city changed while the vocabulary loads is read by the next build', async () => {
    const { service, vocabulary } = setup();
    vi.spyOn(vocabulary, 'load').mockImplementationOnce(() => {
      vocabulary.signature = 's2';
      return Promise.resolve(vocab);
    });
    await service.build(JOB);
    await service.build(JOB);
    expect(vocabulary.load).toHaveBeenCalledTimes(2);
  });

  it("reads the job's inputs, then the signature, then the vocabulary", async () => {
    const { service, repo, vocabulary } = setup();
    const inputs = vi.spyOn(repo, 'loadInputs');
    const signature = vi.spyOn(vocabulary, 'citiesSignature');
    const load = vi.spyOn(vocabulary, 'load');
    await service.compute(JOB);
    const [first, second, third] = [inputs, signature, load].map(
      (spy) => spy.mock.invocationCallOrder[0],
    );
    expect(first).toBeLessThan(second);
    expect(second).toBeLessThan(third);
  });
});
