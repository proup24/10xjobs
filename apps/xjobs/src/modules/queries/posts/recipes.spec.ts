import { Arrangement, Channel, SkillDomain } from 'src/common/enums';
import { QUERY_SEARCH_RECIPE_VERSION, recipeHash } from '../builders';
import { QuerySearchService } from '../services/queries.service';
import { FakeQuerySearchRepository } from '../testing/fakes';
import type { QuerySearchProfileInput } from '../types';
import { POST_MAX_OPERATORS, postKeywordFits } from './keyword';
import { postRecipes } from './recipes';

const skill = (technology: string, isMain = true) => ({
  technology,
  isMain,
});

/** The owner's profile: fullstack, English and French, remote plus Morocco. */
const owner: QuerySearchProfileInput = {
  position: 'fullstack_engineer',
  seniorities: ['senior'],
  languages: ['en', 'fr'],
  locations: {
    remote: ['EMEA', 'European Union'],
    hybrid: ['Morocco'],
    onsite: ['Morocco'],
  },
  skills: [
    skill('typescript'),
    skill('nodejs'),
    skill('react'),
    skill('react_native'),
    skill('nextjs'),
    skill('nestjs'),
    skill('aws', false),
    skill('postgresql', false),
  ],
};

// Order follows topSkills: main first, then technology name.
const keywords = (input: QuerySearchProfileInput) =>
  postRecipes(input).map((recipe) => recipe.keyword);

// Captured from expand(owner) at 28dee17, before post recipes existed; re-captured for recipe version 17.
const BASE_HASHES: string[] = [
  '00c3da6d3346f6d51a81af256e914742c99d8d0a6a220de116890126316eca8e',
  '06010741277e58184e7b2dad8f9ca2f41acb2240a73377d859a0dee54c699d7f',
  '06be1730512f6bac57777e406fd5bb1314752e86f122a9abd8e2a092e26caabf',
  '21832adba52c5c96dddcb27666e33930776beb7419b43db87154888deeb1facb',
  '439b4a0baa404fade44853f9a0ab9ba91bd4e7d3137087ea549a31acce825cb9',
  '43fce4baa442c29e1833bacbf261d40e081e257aa955ce52c45c3cc14a272112',
  '4d06981da3b0178a711f45d14243036e6118810f92a62fbec7ac0878e078f5df',
  '62f5b05dca72564978dabec55f27f986823fb056b39421c79583c64cb5cf3049',
  '66c531bd6b54f7d93d017e95f83a6fc7de8ca6a995095c844a970cdde24bf388',
  '66dbebd9c082b6ceca36c434ebe6c337904b2fa5315ceebd6fa064a2560053a4',
  '6d4105d91d4931af5a3283176a05978c31466abeed6e3e99e0c7b3426f408b5e',
  'b4f38ab358b963b9ee5ae37ef896aacd36289710da0ed4fccc8ee45751b458b5',
  'd83bf888859ac4964e43d65e885690fb66d22b028a997a75105c42105ede1f15',
  'e8da92e176021fea418a5d753c0acfd4ca61aaa1df1409e53cffaba76d62d154',
  'ea1babfc9368acf7fcceea4e95e872aec93bad5dc46134c958a4c8898c02d290',
];

describe('postRecipes', () => {
  it("gives the owner's profile four searches", () => {
    expect(keywords(owner)).toEqual([
      'hiring (fullstack OR "full stack") (nestjs OR nextjs OR nodejs OR react OR reactjs) remote',
      'hiring (fullstack OR "full stack") (typescript OR aws OR postgresql) remote',
      'recrute (fullstack OR "full stack") (nestjs OR nextjs OR nodejs OR react OR reactjs)',
      'recrute (fullstack OR "full stack") (typescript OR aws OR postgresql)',
    ]);
  });

  it('fills the columns and params of a post recipe', () => {
    const [english, , french] = postRecipes(owner);
    expect(english).toMatchObject({
      channel: Channel.LINKEDIN_POSTS,
      location: 'any',
      experience: 'unstated',
      type: Arrangement.remote,
      technologies: ['nestjs', 'nextjs', 'nodejs', 'react'],
      domain: SkillDomain.fullstack,
      version: QUERY_SEARCH_RECIPE_VERSION,
      params: {
        language: 'en',
        position: 'fullstack_engineer',
        hiringWord: 'hiring',
        positionWords: ['fullstack', 'full stack'],
        spellings: ['nestjs', 'nextjs', 'nodejs', 'react', 'reactjs'],
        remote: true,
      },
    });
    expect(french).toMatchObject({
      type: Arrangement.unstated,
      params: { language: 'fr', hiringWord: 'recrute', remote: false },
    });
    for (const recipe of postRecipes(owner))
      expect(recipe.hash).toBe(recipeHash(recipe));
    expect(new Set(postRecipes(owner).map((r) => r.hash)).size).toBe(4);
  });

  it('searches English only for remote', () => {
    const onsite = {
      ...owner,
      locations: { remote: [], hybrid: ['Morocco'], onsite: ['Morocco'] },
    };
    expect(keywords(onsite)).toEqual([
      'recrute (fullstack OR "full stack") (nestjs OR nextjs OR nodejs OR react OR reactjs)',
      'recrute (fullstack OR "full stack") (typescript OR aws OR postgresql)',
    ]);
    expect(keywords({ ...onsite, languages: ['en'] })).toEqual([]);
  });

  it('ignores languages without hiring words', () => {
    const recipes = postRecipes({ ...owner, languages: ['en', 'es'] });
    expect(recipes).toHaveLength(2);
    expect(recipes.every((r) => r.params.language === 'en')).toBe(true);
  });

  it("llm's two spellings count toward the operator limit", () => {
    const profile = {
      ...owner,
      languages: ['en'],
      skills: [
        skill('llm'),
        skill('typescript', false),
        skill('nodejs', false),
        skill('aws', false),
        skill('postgresql', false),
        skill('docker', false),
      ],
    };
    const recipes = postRecipes(profile);
    expect(recipes.length).toBeGreaterThan(1);
    for (const recipe of recipes) {
      expect(
        postKeywordFits({
          hiringWord: 'hiring',
          positionWords: ['fullstack', 'full stack'],
          spellings: recipe.keyword
            .match(/\b[a-z.]+\b/g)!
            .filter((w) =>
              [
                'llm',
                'llms',
                'typescript',
                'nodejs',
                'node.js',
                'aws',
                'postgresql',
                'docker',
              ].includes(w),
            ),
          remote: true,
        }),
      ).toBe(true);
    }
    const withLlm = recipes.filter((r) => /\bllm\b/.test(r.keyword));
    expect(withLlm).toHaveLength(1);
    expect(withLlm[0].keyword).toMatch(/\bllms\b/);
  });

  it("bedrock's two spellings stay in one group", () => {
    const profile = {
      ...owner,
      languages: ['en'],
      skills: [
        skill('bedrock'),
        skill('typescript', false),
        skill('nodejs', false),
        skill('aws', false),
        skill('postgresql', false),
        skill('docker', false),
      ],
    };
    const recipes = postRecipes(profile);
    expect(recipes.length).toBeGreaterThan(1);
    for (const recipe of recipes)
      expect(recipe.keyword.match(/ OR /g)?.length ?? 0).toBeLessThanOrEqual(
        POST_MAX_OPERATORS,
      );
    const withBedrock = recipes.filter((r) => /bedrock/.test(r.keyword));
    expect(withBedrock).toHaveLength(1);
    expect(withBedrock[0].keyword).toContain('"aws bedrock"');
    expect(withBedrock[0].keyword).toContain('"amazon bedrock"');
    expect(withBedrock[0].keyword).not.toMatch(/(?<!aws |amazon )\bbedrock\b/);
  });

  it('keeps job-board hashes', () => {
    const service = new QuerySearchService(new FakeQuerySearchRepository());
    expect(
      service
        .expand(owner)
        .map((recipe) => recipe.hash)
        .sort(),
    ).toEqual(BASE_HASHES);
  });
});
