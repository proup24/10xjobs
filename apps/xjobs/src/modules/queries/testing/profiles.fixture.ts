import type {
  LocationsByArrangement,
  QuerySearchProfileInput,
  QuerySearchRecipe,
  RankedSkill,
} from '../types';
import { sortKeys } from '../utils';

/** A profile skill; main-stack skills are searched first. */
const skill = (technology: string, isMain = false): RankedSkill => ({
  technology,
  isMain,
});
const locations = (
  partial: Partial<LocationsByArrangement>,
): LocationsByArrangement => ({
  remote: [],
  hybrid: [],
  onsite: [],
  ...partial,
});

const remoteBackendMa: QuerySearchProfileInput = {
  position: 'backend_engineer',
  seniorities: ['senior'],
  languages: ['en'],
  locations: locations({ remote: ['EMEA', 'European Union'] }),
  skills: [
    skill('nestjs', true),
    skill('typescript', true),
    skill('postgresql'),
  ],
};

const onsiteFrontendParis: QuerySearchProfileInput = {
  position: 'frontend_engineer',
  seniorities: ['mid'],
  languages: ['en'],
  locations: locations({ onsite: ['Paris, France'] }),
  skills: [skill('react', true), skill('nextjs')],
};

/** Realistic mock profiles for the generation scenarios. */
export const MOCK_PROFILES = {
  remoteBackendMa,
  onsiteFrontendParis,
  hybridAndRemoteDevops: {
    position: 'devops_engineer',
    seniorities: ['staff'],
    languages: ['en'],
    locations: locations({
      hybrid: ['Austin, United States'],
      remote: ['North America'],
    }),
    skills: [skill('kubernetes', true), skill('terraform', true), skill('aws')],
  },
  unstatedSeniority: {
    position: 'data_engineer',
    seniorities: ['unstated'],
    languages: ['en'],
    locations: locations({ remote: ['Asia Pacific'] }),
    skills: [skill('python', true)],
  },
  onsiteOnlyCasablanca: {
    position: 'backend_engineer',
    seniorities: ['junior'],
    languages: ['en'],
    locations: locations({ onsite: ['Casablanca, Morocco'] }),
    skills: [skill('go', true), skill('nodejs')],
  },
  remoteWorldwide: {
    position: 'ml_engineer',
    seniorities: ['principal'],
    languages: ['en'],
    locations: locations({ remote: ['Worldwide'] }),
    skills: [skill('pytorch', true), skill('python')],
  },
  /** No main-stack skill: publish is refused. */
  noRankedSkills: {
    position: 'qa_engineer',
    seniorities: ['senior'],
    languages: ['en'],
    locations: locations({ remote: ['Spain'], onsite: ['Madrid, Spain'] }),
    skills: [skill('python')],
  },
  /** Concept tags only: no tech with search wording, so nothing is searched. */
  conceptTagsOnly: {
    position: 'backend_engineer',
    seniorities: ['senior'],
    languages: ['en'],
    locations: locations({ remote: ['EMEA'] }),
    skills: [skill('saas', true), skill('microservices', true)],
  },
  leadTechLead: {
    position: 'tech_lead',
    seniorities: ['lead'],
    languages: ['en'],
    locations: locations({ onsite: ['London, United Kingdom'] }),
    skills: [skill('typescript', true)],
  },
  tiesAndDuplicates: {
    position: 'backend_engineer',
    seniorities: ['senior'],
    languages: ['en'],
    locations: locations({ remote: ['European Union', 'european union '] }),
    skills: [
      skill('rust'),
      skill('go'),
      // The same technology listed twice: kept once, main.
      skill('go', true),
      // A main concept tag: never searched.
      skill('saas', true),
    ],
  },
  messyLocation: {
    ...remoteBackendMa,
    locations: locations({ onsite: ['  Casablanca,   MOROCCO '] }),
  },
  sameLocationTwoArrangements: {
    ...remoteBackendMa,
    locations: locations({ hybrid: ['France'], onsite: ['france'] }),
  },
  /** Nothing to search: every list is empty. */
  noLocations: { ...remoteBackendMa, locations: locations({}) },
} satisfies Record<string, QuerySearchProfileInput>;

/** One sorted, readable line per recipe, for exact comparisons and snapshots. */
export function summarize(recipes: QuerySearchRecipe[]): string[] {
  return recipes
    .map(
      (recipe) =>
        `${recipe.channel} | ${recipe.domain} | ${recipe.type} | ${recipe.location} | ${recipe.keyword} | ${JSON.stringify(sortKeys(recipe.params))}`,
    )
    .sort();
}
