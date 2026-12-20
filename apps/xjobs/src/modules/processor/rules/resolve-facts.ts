import type {
  ExtractionDocument,
  Fact,
  ModelOutput,
  NamedPlace,
} from '../schema';

import { deriveArrangement } from './arrangement';

type ModelPlace = ModelOutput['openings'][number]['places'][number];

/** A model place as a document place: a city's id is looked up when the document is saved. */
const withCityId = (p: ModelPlace): NamedPlace =>
  p.kind === 'city' ? { ...p, cityId: null } : p;

/**
 * A scope that names the region GLOBAL ("Remote (Worldwide)", "Remote - Global")
 * is open to anyone: `anywhere`, with no places and its quote kept. Anywhere wins
 * over any other place listed beside GLOBAL. Every v5 scope passes through here
 * first, so the matcher and the typed `worldwide` column never see a GLOBAL region.
 */
function normalizeScope(scope: ModelOutput['openings'][number]['scope']) {
  const global =
    scope.kind !== 'anywhere' &&
    scope.places.some((p) => p.kind === 'region' && p.code === 'GLOBAL');
  return global
    ? { kind: 'anywhere' as const, places: [], quote: scope.quote }
    : { ...scope, places: scope.places.map(withCityId) };
}

interface ModelFact<T> {
  value: T | null;
  quote: string;
  confidence: 'sure' | 'unsure';
}

/**
 * The generator's output as an extraction document, as the generator wrote it:
 * every fact is the generator's. The posting text is the only
 * source, so a fact it leaves unstated stays unstated.
 */
export function resolveFacts(args: {
  output: ModelOutput;
  generatorModel: string;
}): ExtractionDocument {
  const { output, generatorModel } = args;

  const generated = <T>(f: ModelFact<T>): Fact<T> => ({
    value: f.value,
    confidence: f.confidence,
    decidedBy: 'generator',
    score: null,
    quote: f.quote,
    model: generatorModel,
  });

  const openings = output.openings.map((o) => ({
    ...o,
    places: o.places.map(withCityId),
    scope: normalizeScope(o.scope),
    decidedBy: 'generator' as const,
  }));

  return {
    position: generated(output.position),
    isSoftwareEngineeringRole: generated(output.isSoftwareEngineeringRole),
    seniority: generated(output.seniority),
    yearsRequired: generated(output.yearsRequired),
    // Provisional: FactAssembler recomputes the arrangement after the quote check.
    arrangement: deriveArrangement(openings, generatorModel),
    openings,
    companyLocation: {
      ...output.companyLocation,
      places: output.companyLocation.places.map(withCityId),
    },
    contractType: generated(output.contractType),
    engagement: generated(output.engagement),
    contractMonths: generated(output.contractMonths),
    salary: generated(output.salary),
    // The stack is quoted per requirement; its envelope quote is unused.
    techStack: { ...generated(output.techStack), quote: '' },
    requiredLanguages: generated(output.requiredLanguages),
    workAuthorization: resolveSponsorship(
      generated(output.workAuthorization),
      null,
    ),
    junkFlags: resolveJunk(output, generatorModel),
    unmatched: [],
    // The posting's truncation is the caller's to record: it knows the input.
    truncated: false,
    models: { generator: generatorModel },
  };
}

/**
 * The posting's work authorization, with a separately decided sponsorship
 * answer merged in when there is one. The generator states sponsorship inside
 * `workAuthorization`, so until a separate sponsorship answer exists the
 * generator's stands.
 */
function resolveSponsorship(
  open: Fact<ExtractionDocument['workAuthorization']['value'] & object>,
  sponsorship: Fact<string | null> | null,
): ExtractionDocument['workAuthorization'] {
  const wanted = sponsorship?.value;
  if (
    !sponsorship ||
    (wanted !== 'yes' && wanted !== 'no' && wanted !== 'unstated')
  )
    return open;
  return {
    ...open,
    value: {
      requirements: open.value?.requirements ?? [],
      sponsorship: wanted,
    },
    confidence:
      open.confidence === 'unsure' || sponsorship.confidence === 'unsure'
        ? 'unsure'
        : 'sure',
    decidedBy: sponsorship.decidedBy,
    score: sponsorship.score,
    model: sponsorship.model,
  };
}

/** The junk flags the generator raised, each with its quote. */
function resolveJunk(
  output: ModelOutput,
  model: string,
): ExtractionDocument['junkFlags'] {
  return {
    value: output.junkFlags.value,
    confidence: output.junkFlags.confidence,
    decidedBy: 'generator',
    score: null,
    quote: output.junkFlags.quote,
    model,
  };
}
