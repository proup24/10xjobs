import { BadRequestException } from '@nestjs/common';
import { hasSearchWording } from '../sets/technology';
import type { QuerySearchProfileInput, RankedSkill } from '../types';

export const SKILLS_REQUIRED =
  'at least one searchable technology and one main-stack skill are required to publish';

/**
 * True when the profile can be searched and matched: at least one skill with
 * search wording (concept tags such as `saas` count for qualify, not for
 * search) and at least one main-stack skill.
 */
export function hasRankedSkill(skills: readonly RankedSkill[]): boolean {
  return (
    skills.some((skill) => hasSearchWording(skill.technology)) &&
    skills.some((skill) => skill.isMain)
  );
}

/** Every builder takes its technology from a searchable skill, and the matcher needs a main stack, so a profile needs both to publish. */
export function assertHasSkills(profile: QuerySearchProfileInput): void {
  if (!hasRankedSkill(profile.skills))
    throw new BadRequestException(SKILLS_REQUIRED);
}
