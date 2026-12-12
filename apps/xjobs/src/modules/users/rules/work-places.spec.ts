import { describe, expect, it } from 'vitest';
import { remoteSearchPlaces, workPlaceCodes } from './work-places';

describe('workPlaceCodes', () => {
  it('lists the residence first, then permits and residencies, never clearances', () => {
    expect(
      workPlaceCodes('ma', [
        { kind: 'clearance', place: 'US' },
        { kind: 'work-permit', place: 'eu' },
        { kind: 'residency', place: 'MA' },
      ]),
    ).toEqual(['MA', 'EU']);
  });

  it('is empty with no residence and no authorization', () => {
    expect(workPlaceCodes(null, [])).toEqual([]);
  });
});

describe('remoteSearchPlaces', () => {
  const isRegion = (code: string) => code === 'EU';

  it('lists work places by kind, then the also-OK places, without repeats', () => {
    expect(
      remoteSearchPlaces(
        ['MA', 'EU'],
        [
          { kind: 'region', code: 'EU' },
          { kind: 'country', code: 'US' },
          { kind: 'country', code: 'MA' },
        ],
        isRegion,
      ),
    ).toEqual([
      { kind: 'country', code: 'MA' },
      { kind: 'region', code: 'EU' },
      { kind: 'country', code: 'US' },
    ]);
  });
});
