import { MemoryVocabRepository } from 'src/modules/processor/testing/fakes';
import { changeCity } from './vocab-cities';

async function setup() {
  const vocab = new MemoryVocabRepository();
  const ids = await vocab.upsertCities([
    { name: 'Lyon', countryCode: 'FR' },
    { name: 'Fes', countryCode: 'MA' },
  ]);
  vocab.jobsPerCountry.set('FR', 2);
  vocab.jobsPerCountry.set('MA', 5);
  const id = (key: string) => {
    const found = ids.get(key);
    if (!found) throw new Error(`no city ${key}`);
    return found;
  };
  return { deps: { vocab }, vocab, lyon: id('Lyon|FR'), fes: id('Fes|MA') };
}

const statusOf = (vocab: MemoryVocabRepository, id: string) =>
  vocab.cities.find((c) => c.id === id)?.status;

describe('changeCity', () => {
  it("approves the city and counts its country's jobs", async () => {
    const { deps, vocab, lyon } = await setup();
    expect(await changeCity({ action: 'approve', code: lyon }, deps)).toEqual({
      changed: true,
      affectedJobs: 2,
    });
    expect(statusOf(vocab, lyon)).toBe('approved');
  });

  it('rejects the city, reading its country before the delete', async () => {
    const { deps, vocab, lyon } = await setup();
    expect(await changeCity({ action: 'reject', code: lyon }, deps)).toEqual({
      changed: true,
      affectedJobs: 2,
    });
    expect(statusOf(vocab, lyon)).toBeUndefined();
  });

  it('aliases the city', async () => {
    const { deps, vocab, lyon } = await setup();
    await vocab.approveCity(lyon);
    expect(
      await changeCity({ action: 'alias', code: lyon, spelling: 'Lion' }, deps),
    ).toEqual({ changed: true, affectedJobs: 2 });
  });

  it('a change that leaves the city as it was touches no job', async () => {
    const { deps, vocab, lyon, fes } = await setup();
    // Not approved yet: an alias is refused.
    expect(
      await changeCity({ action: 'alias', code: fes, spelling: 'Fez' }, deps),
    ).toEqual({ changed: false, affectedJobs: 0 });
    expect(
      await changeCity({ action: 'approve', code: 'missing' }, deps),
    ).toEqual({ changed: false, affectedJobs: 0 });
    await vocab.approveCity(lyon);
    expect(
      await changeCity({ action: 'alias', code: lyon, spelling: 'LYON' }, deps),
    ).toEqual({ changed: true, affectedJobs: 0 });
  });
});
