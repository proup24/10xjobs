/** A place a profile names: a region or a country, by code. */
export type CodePlace = { kind: 'region' | 'country'; code: string };

/**
 * The places the user can work: the country they live in, then every place
 * of their work permits, residencies and citizenships. Clearances are not a
 * right to work. Codes are upper-cased and listed once, residence first.
 */
export function workPlaceCodes(
  residenceCountry: string | null,
  authorizations: readonly { kind: string; place: string }[],
): string[] {
  const codes = new Set<string>();
  if (residenceCountry) codes.add(residenceCountry.toUpperCase());
  for (const { kind, place } of authorizations)
    if (kind !== 'clearance') codes.add(place.toUpperCase());
  return [...codes];
}

/**
 * The places remote jobs are searched in: the work places, then the places
 * the user also accepts, each once by kind and code.
 */
export function remoteSearchPlaces(
  codes: readonly string[],
  alsoOk: readonly CodePlace[],
  isRegion: (code: string) => boolean,
): CodePlace[] {
  const out: CodePlace[] = [];
  const seen = new Set<string>();
  const add = (place: CodePlace) => {
    const key = `${place.kind}:${place.code}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(place);
  };
  for (const code of codes)
    add({ kind: isRegion(code) ? 'region' : 'country', code });
  for (const place of alsoOk) add({ kind: place.kind, code: place.code });
  return out;
}
