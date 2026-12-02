import { Arrangement, Channel, SkillDomain } from 'src/common/enums';
import { QUERY_SEARCH_RECIPE_VERSION, recipeHash } from '../builders';
import { QuerySearchService } from '../services/queries.service';
import { FakeQuerySearchRepository } from '../testing/fakes';
import type { QuerySearchProfileInput } from '../types';
import { POST_MAX_OPERATORS, postKeywordFits } from './keyword';
import { postRecipes } from './recipes';

const skill = (technology: string, mastery: number) => ({
  technology,
  domain: SkillDomain.fullstack,
  importance: 5,
  mastery,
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
    skill('typescript', 10),
    skill('nodejs', 10),
    skill('react', 10),
    skill('react_native', 10),
    skill('nextjs', 10),
    skill('nestjs', 10),
    skill('aws', 8),
    skill('postgresql', 8),
  ],
};

// Order follows topSkills: equal importance and mastery sort by name.
const keywords = (input: QuerySearchProfileInput) =>
  postRecipes(input).map((recipe) => recipe.keyword);

// Captured from expand(owner) at 28dee17, before post recipes existed; re-captured for recipe version 16.
const BASE_HASHES: string[] = [
  '0bc6aa239cc0adc320e2fb3b11694c6d3970b97f36f5bc21e722f8a91833987e',
  '0d28a91e0fbdf50344fc2bca8758077c4eb5015aeddce3a74c1db5ccc3c54231',
  '1bc60d5b2aebd7042938395721a35cc0a70ce0520d53c06e8b1d58c6bfe2d0dd',
  '2b3eeff5e1ea1ff29b1129c4c347f86fb623cac97ccb1b1acc417226d9d90364',
  '53dfa8b5fe2881e60057b30773e033a020ac563cc68fc34d6ae985dba6d70d32',
  '54c074a124e74b69ff9f5f81da9d8cb15064d54b6c8a9a56489dd2545f165df2',
  '6031deb1e719110b37439a4da6a3219d991aac282c30defcac97f723b9756fe1',
  '606345b8e2be0e29fbdf149f554daff9f25d2aab343db3b01a91b2495fc56945',
  '6f96bb1811a44b2da0f55960739d6fa00fd49fae29b909f66aedb245910fdfd8',
  '98a640b6e9654352edc4a49320efed2e6eb2d9770918f2e559bcc2d0a26f6ec5',
  'a2722ef0ab4bd789d31aeca4ba79c49b0f11228afa8536ef8c4f08431b39ce58',
  'c27ec1ef10037816523d365aaebb576a17f9f43ae7eff559fd8e14089ca3b9d6',
  'c6330007ff18506a8a2021a3bd9dc632bdb02f7cabd8340e5f4a53f828418e6e',
  'ca0a8f7ebd2809c6fc2161f8fc597347bc3fb9d7d974510ec84096bdc2f94c69',
  'd944a76b3b3053adca3ddfd4b54c8435f4825dbb50583113ef7103050e9cb641',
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
        skill('llm', 10),
        skill('typescript', 9),
        skill('nodejs', 8),
        skill('aws', 7),
        skill('postgresql', 6),
        skill('docker', 5),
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
        skill('bedrock', 10),
        skill('typescript', 9),
        skill('nodejs', 8),
        skill('aws', 7),
        skill('postgresql', 6),
        skill('docker', 5),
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
