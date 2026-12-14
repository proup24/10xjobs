import { documentPlaces, type ExtractionDocument } from '../schema';

export interface TypedColumns {
  arrangement: string | null;
  seniority: string | null;
  roleKind: string | null;
  contractType: string | null;
  engagement: string | null;
  isSoftwareEngineeringRole: boolean | null;
  worldwide: boolean;
  regionCodes: string[];
  countryCodes: string[];
  cityIds: string[];
  techTags: string[];
  mainStackTags: string[];
  /** `main` and `must` requirements. */
  requiredTags: string[];
  /** `nice` requirements. */
  niceTags: string[];
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
}

const uniqueSorted = (values: Iterable<string>): string[] =>
  [...new Set(values)].sort();

const codesOf = (terms: readonly { code: string | null }[]): string[] =>
  terms.flatMap((t) => (t.code === null ? [] : [t.code]));

/**
 * The filterable columns of a job_extractions row, derived from its document.
 * Places come from every opening's places and scope and the company location
 * (`cityIds` must name every city the document holds); `worldwide` is an
 * `anywhere` scope.
 */
export function deriveTypedColumns(doc: ExtractionDocument): TypedColumns {
  const regions: string[] = [];
  const countries: string[] = [];
  const cities: string[] = [];
  const worldwide = doc.openings.some((o) => o.scope.kind === 'anywhere');
  for (const { place } of documentPlaces(doc)) {
    if (place.kind === 'region') regions.push(place.code);
    else if (place.kind === 'country') countries.push(place.code);
    else {
      if (place.countryCode !== null) countries.push(place.countryCode);
      if (place.cityId !== null) cities.push(place.cityId);
    }
  }

  const requirements = doc.techStack.value?.requirements ?? [];
  const codesOfKind = (...kinds: string[]): string[] =>
    codesOf(
      requirements
        .filter((r) => kinds.includes(r.kind))
        .map((r) => r.technology),
    );
  const salary = doc.salary.value;

  return {
    arrangement: doc.arrangement.value,
    seniority: doc.seniority.value,
    roleKind: doc.position.value?.roleKind ?? null,
    contractType: doc.contractType.value,
    engagement: doc.engagement.value,
    isSoftwareEngineeringRole: doc.isSoftwareEngineeringRole.value,
    worldwide,
    regionCodes: uniqueSorted(regions),
    countryCodes: uniqueSorted(countries),
    cityIds: uniqueSorted(cities),
    techTags: uniqueSorted(codesOf(requirements.map((r) => r.technology))),
    mainStackTags: uniqueSorted(codesOfKind('main')),
    requiredTags: uniqueSorted(codesOfKind('main', 'must')),
    niceTags: uniqueSorted(codesOfKind('nice')),
    salaryMin: salary?.min ?? null,
    salaryMax: salary?.max ?? null,
    salaryCurrency: salary?.currency ?? null,
    salaryPeriod: salary?.period ?? null,
  };
}
