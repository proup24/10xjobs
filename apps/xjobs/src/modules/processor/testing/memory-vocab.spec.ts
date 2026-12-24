import { MemoryVocabRepository } from './fakes';

describe('MemoryVocabRepository snapshot', () => {
  it('holds the 18 seeded engineering role kinds', async () => {
    const { engineeringRoleKinds } =
      await new MemoryVocabRepository().snapshot();
    expect(engineeringRoleKinds.size).toBe(18);
    expect(engineeringRoleKinds.has('backend_engineer')).toBe(true);
    expect(engineeringRoleKinds.has('support')).toBe(false);
  });
});

describe('MemoryVocabRepository approve and reject', () => {
  it('approve --implies records approved targets and refuses others', async () => {
    const vocab = new MemoryVocabRepository();
    await vocab.propose([{ list: 'techTags', text: 'Phoenix' }]);
    await expect(
      vocab.approve('techTags', 'phoenix', { implies: ['nope'] }),
    ).rejects.toThrow('techTags: nope is not an approved term');
    expect(vocab.implies.has('phoenix')).toBe(false);
    expect(await vocab.listProposed('techTags')).toHaveLength(1);
    expect(
      await vocab.approve('techTags', 'phoenix', { implies: ['react'] }),
    ).toBe(true);
    expect(vocab.implies.get('phoenix')).toEqual(['react']);
  });

  it('report whether anything changed', async () => {
    const vocab = new MemoryVocabRepository();
    await vocab.propose([{ list: 'techTags', text: 'Bun' }]);
    expect(await vocab.approve('techTags', 'bun')).toBe(true);
    expect(await vocab.approve('techTags', 'bun')).toBe(false);
    expect(await vocab.approve('techTags', 'nope')).toBe(false);
    expect(await vocab.reject('techTags', 'react')).toBe(false);
    await vocab.propose([{ list: 'techTags', text: 'Deno' }]);
    expect(await vocab.reject('techTags', 'deno')).toBe(true);
    expect(await vocab.reject('techTags', 'deno')).toBe(false);
  });

  it('city approve and reject report changes; a city in use is not rejected', async () => {
    const vocab = new MemoryVocabRepository();
    const ids = await vocab.upsertCities([
      { name: 'Berlin', countryCode: 'DE' },
      { name: 'Paris', countryCode: 'FR' },
    ]);
    const berlin = ids.get('Berlin|DE')!;
    const paris = ids.get('Paris|FR')!;
    vocab.citiesInUse.add(paris);
    expect((await vocab.rejectCity(paris)).changed).toBe(false);
    expect((await vocab.approveCity(berlin)).changed).toBe(true);
    expect((await vocab.approveCity(berlin)).changed).toBe(false);
    expect((await vocab.rejectCity(berlin)).changed).toBe(false);
    expect((await vocab.rejectCity('missing')).changed).toBe(false);
    vocab.citiesInUse.clear();
    expect((await vocab.rejectCity(paris)).changed).toBe(true);
  });
});

describe('MemoryVocabRepository aliasCity', () => {
  it('appends to an approved city, skips folded duplicates, refuses others', async () => {
    const vocab = new MemoryVocabRepository();
    const ids = await vocab.upsertCities([
      { name: 'Fès', countryCode: 'MA' },
      { name: 'Rabat', countryCode: 'MA' },
    ]);
    const fes = ids.get('Fès|MA')!;
    expect((await vocab.aliasCity(fes, 'Fez')).changed).toBe(false);
    await vocab.approveCity(fes);
    expect((await vocab.aliasCity(fes, 'Fez')).changed).toBe(true);
    expect((await vocab.aliasCity(fes, 'FEZ')).changed).toBe(true);
    expect((await vocab.aliasCity(fes, 'Fes')).changed).toBe(true);
    expect(vocab.cities.find((c) => c.id === fes)?.aliases).toEqual(['Fez']);
    expect((await vocab.aliasCity('missing', 'x')).changed).toBe(false);
    expect((await vocab.aliasCity(ids.get('Rabat|MA')!, 'x')).changed).toBe(
      false,
    );
  });
});
