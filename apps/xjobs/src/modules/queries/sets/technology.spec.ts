import { Channel, SkillDomain } from 'src/common/enums';
import type { RankedSkill } from '../types';
import { linkedinKeywordFits } from '../channels/linkedin_keyword';
import { roleWords } from '../builders/role-words';
import { searchSpellings } from '../builders/search-spellings';
import { technologySets, topSkills, topTechnologies } from './technology';

const skill = (technology: string, isMain = false): RankedSkill => ({
  technology,
  isMain,
});
const BACKEND = 'backend_engineer';

describe('topSkills', () => {
  it('puts main skills before the others, each group in technology name order', () => {
    expect(
      topSkills(
        [skill('rust'), skill('nestjs', true), skill('go'), skill('aws', true)],
        BACKEND,
      ).map(({ technology, isMain }) => [technology, isMain]),
    ).toEqual([
      ['aws', true],
      ['nestjs', true],
      ['go', false],
      ['rust', false],
    ]);
  });

  it('gives every skill the domain of the position', () => {
    const top = topSkills(
      [skill('react', true), skill('nodejs'), skill('postgresql')],
      'fullstack_engineer',
    );
    expect(top).toHaveLength(3);
    for (const { domain } of top) expect(domain).toBe(SkillDomain.fullstack);
  });

  it('counts a technology listed twice once, main if either entry is', () => {
    expect(
      topSkills([skill('go'), skill('rust'), skill('go', true)], BACKEND).map(
        ({ technology, isMain }) => [technology, isMain],
      ),
    ).toEqual([
      ['go', true],
      ['rust', false],
    ]);
  });
});

describe('topTechnologies', () => {
  it('orders main first, then technology name', () => {
    expect(
      topTechnologies([skill('go'), skill('rust', true), skill('nestjs')]),
    ).toEqual(['rust', 'go', 'nestjs']);
  });

  it('searches skills that are not main too', () => {
    expect(topTechnologies([skill('rust'), skill('go')])).toEqual([
      'go',
      'rust',
    ]);
  });

  it('searches only techs with search wording, never a concept tag such as saas', () => {
    expect(
      topTechnologies([
        skill('saas', true),
        skill('go', true),
        skill('microservices'),
        skill('nodejs'),
      ]),
    ).toEqual(['go', 'nodejs']);
  });

  it('gives a profile whose techs all lack search wording the same top technologies as no skills', () => {
    expect(
      topTechnologies([skill('saas', true), skill('microservices')]),
    ).toEqual(topTechnologies([]));
  });
});

describe('technologySets', () => {
  const skills = [skill('go', true), skill('rust'), skill('nestjs')];

  it('returns one set per technology, each under the position domain', () => {
    expect(technologySets(skills, 'devops_engineer', Channel.ASHBY)).toEqual([
      { technologies: ['go'], domain: SkillDomain.devops },
      { technologies: ['nestjs'], domain: SkillDomain.devops },
      { technologies: ['rust'], domain: SkillDomain.devops },
    ]);
  });

  it('gives every set the domain fullstack for a fullstack engineer, on every channel', () => {
    for (const channel of [
      Channel.ASHBY,
      Channel.GREEN_HOUSE,
      Channel.LINKEDIN_JOB_BOARD,
    ])
      for (const set of technologySets(skills, 'fullstack_engineer', channel))
        expect(set.domain).toBe(SkillDomain.fullstack);
  });

  it('returns 1 set for 1 technology', () => {
    expect(technologySets([skill('go', true)], BACKEND, Channel.ASHBY)).toEqual(
      [{ technologies: ['go'], domain: SkillDomain.backend }],
    );
  });

  it('returns no sets without a searchable skill', () => {
    expect(technologySets([], BACKEND, Channel.ASHBY)).toEqual([]);
    expect(
      technologySets([skill('saas', true)], BACKEND, Channel.ASHBY),
    ).toEqual([]);
  });
});

describe('technologySets for the LinkedIn job board', () => {
  it('returns one set holding every top technology, under the position domain', () => {
    const names = [
      'go',
      'rust',
      'nestjs',
      'react',
      'java',
      'python',
      'sql',
      'aws',
    ];
    const skills = names.map((name, i) => skill(name, i === 0));
    const sets = technologySets(
      skills,
      'devops_engineer',
      Channel.LINKEDIN_JOB_BOARD,
    );
    expect(sets).toHaveLength(1);
    expect(sets[0].technologies).toEqual(topTechnologies(skills));
    expect(sets[0].technologies).toHaveLength(8);
    expect(sets[0].domain).toBe(SkillDomain.devops);
  });

  it('returns no set without a searchable skill', () => {
    expect(technologySets([], BACKEND, Channel.LINKEDIN_JOB_BOARD)).toEqual([]);
  });

  it('keeps one set per technology on other channels', () => {
    const skills = [skill('go'), skill('rust')];
    expect(technologySets(skills, BACKEND, Channel.ASHBY)).toHaveLength(2);
  });
});

describe('technologySets for the LinkedIn job board, by keyword length', () => {
  const fits = (roles: string[], technologies: string[]) =>
    linkedinKeywordFits(roles, technologies.flatMap(searchSpellings));
  /** The 8 technologies of the dev-profile fixture above, best first. */
  const eight = [
    'go',
    'rust',
    'nestjs',
    'react',
    'java',
    'python',
    'sql',
    'aws',
  ];
  const ranked = (names: string[]) =>
    names.map((name, i) => skill(name, i % 3 === 0));
  const twelve = [
    'typescript',
    'javascript',
    'react_native',
    'kubernetes',
    'postgresql',
    'nodejs',
    'nextjs',
    'nestjs',
    'elasticsearch',
    'terraform',
    'graphql',
    'rabbitmq',
  ];

  it('keeps the dev profile (8 technologies, en and fr) in one set', () => {
    const roles = roleWords('backend_engineer', ['en', 'fr']);
    const sets = technologySets(
      ranked(eight),
      BACKEND,
      Channel.LINKEDIN_JOB_BOARD,
      roles,
    );
    expect(sets).toHaveLength(1);
    expect(sets[0].technologies).toHaveLength(8);
  });

  it('packs 12 technologies with en and es into several sets that each fit', () => {
    const roles = roleWords('backend_engineer', ['en', 'es']);
    const skills = ranked(twelve);
    expect(fits(roles, twelve)).toBe(false);
    const sets = technologySets(
      skills,
      BACKEND,
      Channel.LINKEDIN_JOB_BOARD,
      roles,
    );
    expect(sets.length).toBeGreaterThan(1);
    for (const set of sets) expect(fits(roles, set.technologies)).toBe(true);
    // Every technology once, in rank order, and the fewest sets greedy packing allows.
    expect(sets.flatMap((set) => set.technologies)).toEqual(
      topTechnologies(skills),
    );
    for (let i = 0; i + 1 < sets.length; i++)
      expect(
        fits(roles, [...sets[i].technologies, sets[i + 1].technologies[0]]),
      ).toBe(false);
  });

  it('gives each set the domain of the position', () => {
    const roles = roleWords('fullstack_engineer', ['en', 'es']);
    const sets = technologySets(
      ranked(twelve),
      'fullstack_engineer',
      Channel.LINKEDIN_JOB_BOARD,
      roles,
    );
    expect(sets.length).toBeGreaterThan(1);
    for (const set of sets) expect(set.domain).toBe(SkillDomain.fullstack);
  });

  it('packs the same whatever the input order', () => {
    const roles = roleWords('backend_engineer', ['en', 'es']);
    const skills = ranked(twelve);
    const expected = technologySets(
      skills,
      BACKEND,
      Channel.LINKEDIN_JOB_BOARD,
      roles,
    );
    for (const order of [
      [...skills].reverse(),
      [...skills.slice(5), ...skills.slice(0, 5)],
    ])
      expect(
        technologySets(order, BACKEND, Channel.LINKEDIN_JOB_BOARD, roles),
      ).toEqual(expected);
    expect(
      technologySets(
        skills,
        BACKEND,
        Channel.LINKEDIN_JOB_BOARD,
        [...roles].reverse(),
      ),
    ).toEqual(expected);
  });

  it('still gives a technology that cannot fit alone its own set', () => {
    // 24 role words leave no room for a technology with two spellings.
    const roles = Array.from({ length: 24 }, (_, i) => `role${i}`);
    expect(fits(roles, ['nodejs'])).toBe(false);
    const sets = technologySets(
      [skill('go', true), skill('nodejs'), skill('rust')],
      BACKEND,
      Channel.LINKEDIN_JOB_BOARD,
      roles,
    );
    expect(sets.map((set) => set.technologies)).toEqual([
      ['go'],
      ['nodejs'],
      ['rust'],
    ]);
  });
});
