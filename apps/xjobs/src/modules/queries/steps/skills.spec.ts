import { BadRequestException } from '@nestjs/common';
import { Seniority } from 'src/common/enums';
import type { QuerySearchProfileInput, RankedSkill } from '../types';
import { assertHasSkills, hasRankedSkill, SKILLS_REQUIRED } from './skills';

const input: QuerySearchProfileInput = {
  position: 'backend_engineer',
  locations: { remote: ['EMEA'], hybrid: [], onsite: [] },
  seniorities: [Seniority.senior],
  skills: [],
  languages: ['en'],
};
const skill = (technology: string, isMain = false): RankedSkill => ({
  technology,
  isMain,
});

describe('hasRankedSkill', () => {
  it('is false for an empty tech stack', () => {
    expect(hasRankedSkill([])).toBe(false);
  });

  it('is false with searchable skills and none main', () => {
    expect(hasRankedSkill([skill('go'), skill('rust')])).toBe(false);
  });

  it('is true with one main skill among searchable ones', () => {
    expect(hasRankedSkill([skill('go', true), skill('rust')])).toBe(true);
  });

  it('is true when the main skill is a concept tag and another skill is searchable', () => {
    expect(hasRankedSkill([skill('saas', true), skill('go')])).toBe(true);
  });

  it('is false when no skill has search wording (saas, microservices), main or not', () => {
    expect(
      hasRankedSkill([skill('saas', true), skill('microservices', true)]),
    ).toBe(false);
  });
});

describe('assertHasSkills', () => {
  it('throws a 400 with the skills message', () => {
    expect(() => assertHasSkills(input)).toThrow(BadRequestException);
    expect(() => assertHasSkills(input)).toThrow(SKILLS_REQUIRED);
  });

  it('says a searchable technology and a main-stack skill are what publishing needs', () => {
    expect(SKILLS_REQUIRED).toBe(
      'at least one searchable technology and one main-stack skill are required to publish',
    );
  });

  it('throws SKILLS_REQUIRED for searchable skills with none main', () => {
    expect(() =>
      assertHasSkills({ ...input, skills: [skill('go'), skill('rust')] }),
    ).toThrow(new BadRequestException(SKILLS_REQUIRED));
  });

  it('throws a 400 when the only skills are concept tags (saas, microservices)', () => {
    const conceptsOnly = {
      ...input,
      skills: [skill('saas', true), skill('microservices', true)],
    };
    expect(() => assertHasSkills(conceptsOnly)).toThrow(
      new BadRequestException(SKILLS_REQUIRED),
    );
  });

  it('passes with one main skill', () => {
    expect(() =>
      assertHasSkills({ ...input, skills: [skill('go', true), skill('rust')] }),
    ).not.toThrow();
  });
});
