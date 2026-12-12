import { toRecipe } from './builders';
import { roleWords } from './builders/role-words';
import { technologySets } from './sets/technology';
import {
  assertHasSeniorities,
  assertHasSkills,
  dedupeByHash,
  dedupeBySearch,
  locationCombinations,
  normalizeProfile,
} from './steps';
import type { QuerySearchProfileInput, QuerySearchRecipe } from './types';

/**
 * The profile, normalized, once it has a seniority and a ranked
 * skill; a BadRequestException otherwise. Publish checks it whatever the
 * switches, and the board's recipes need it.
 */
export function assertSearchable(
  input: QuerySearchProfileInput,
): QuerySearchProfileInput {
  const profile = normalizeProfile(input);
  assertHasSeniorities(profile);
  assertHasSkills(profile);
  return profile;
}

/**
 * The profile's job board searches: one recipe per `arrangement × channel ×
 * location × technology × seniority` over `ACTIVE_CHANNELS` (in production the
 * LinkedIn job board and its enabled trial actors). Each step is a pure
 * function in `./steps`; throws when the profile has no seniority or
 * skill.
 */
export function boardRecipes(
  input: QuerySearchProfileInput,
): QuerySearchRecipe[] {
  const profile = assertSearchable(input);
  const roles = roleWords(profile.position, profile.languages);
  const combinations = locationCombinations(profile, (channel) =>
    technologySets(profile.skills, profile.position, channel, roles),
  );
  return dedupeBySearch(dedupeByHash(combinations.map(toRecipe)));
}
