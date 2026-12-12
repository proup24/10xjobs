import { isSearchableTech } from '@xjobs/database/enums';
import {
  Channel,
  isLinkedinJobBoard,
  type SkillDomain,
} from 'src/common/enums';
import { searchSpellings } from '../builders/search-spellings';
import { linkedinKeywordFits } from '../channels/linkedin_keyword';
import type { RankedSkill, TechnologySet } from '../types';
import { domainFor } from './domain';

/** A searchable skill with the profile's search domain. */
export type TopSkill = RankedSkill & { domain: SkillDomain };

/** Main skills first, then technology name. */
const compareSkills = (a: RankedSkill, b: RankedSkill): number =>
  Number(b.isMain) - Number(a.isMain) ||
  a.technology.localeCompare(b.technology);

/** True when the technology has search wording; a concept tag such as `saas` has none. */
export const hasSearchWording = (technology: string): boolean =>
  isSearchableTech(technology);

/** The searchable skills, main first, each technology once (main when any entry is). */
function rankSkills(skills: readonly RankedSkill[]): RankedSkill[] {
  const best = new Map<string, RankedSkill>();
  for (const skill of skills
    .filter((skill) => hasSearchWording(skill.technology))
    .sort(compareSkills))
    if (!best.has(skill.technology)) best.set(skill.technology, skill);
  return [...best.values()];
}

/**
 * The user's searchable skills, main first, then technology name: techs
 * without search wording dropped, each technology kept once, every one under
 * the position's domain (`domainFor`).
 */
export function topSkills(
  skills: readonly RankedSkill[],
  position: string,
): TopSkill[] {
  const domain = domainFor(position);
  return rankSkills(skills).map(({ technology, isMain }) => ({
    technology,
    isMain,
    domain,
  }));
}

/** The user's searchable technologies in rank order; see {@link topSkills}. */
export function topTechnologies(skills: readonly RankedSkill[]): string[] {
  return rankSkills(skills).map((skill) => skill.technology);
}

/**
 * The LinkedIn job board's technology sets: the fewest sets, packed greedily in
 * the given (rank) order, whose keyword with `roles` stays within LinkedIn's
 * limits (`linkedinKeywordFits`). Each set takes the domain of its first
 * technology. A technology that can't fit even alone still gets a set of its
 * own: this step is pure and has no logger, so the collection tick warns when
 * such a segment's keyword is over the limit. Without role words nothing can
 * be measured, and every technology goes in one set.
 */
export function packLinkedinTechnologies(
  ranked: readonly { technology: string; domain: TechnologySet['domain'] }[],
  roles: readonly string[],
): TechnologySet[] {
  if (ranked.length === 0) return [];
  if (roles.length === 0)
    return [
      {
        technologies: ranked.map(({ technology }) => technology),
        domain: ranked[0].domain,
      },
    ];
  const fits = (technologies: string[]) =>
    linkedinKeywordFits(roles, technologies.flatMap(searchSpellings));
  const sets: TechnologySet[] = [];
  for (const { technology, domain } of ranked) {
    const last = sets.at(-1);
    if (last && fits([...last.technologies, technology]))
      last.technologies.push(technology);
    else sets.push({ technologies: [technology], domain });
  }
  return sets;
}

/**
 * The technology sets a channel searches, each under the position's domain.
 * The LinkedIn job board packs every top technology into the fewest sets whose
 * keyword fits with the profile's role words (`packLinkedinTechnologies`; one
 * set for most profiles). Other channels get each technology alone.
 */
export function technologySets(
  skills: readonly RankedSkill[],
  position: string,
  channel: Channel,
  roles: readonly string[] = [],
): TechnologySet[] {
  const top = topSkills(skills, position);
  if (isLinkedinJobBoard(channel)) return packLinkedinTechnologies(top, roles);
  return top.map(({ technology, domain }) => ({
    technologies: [technology],
    domain,
  }));
}
