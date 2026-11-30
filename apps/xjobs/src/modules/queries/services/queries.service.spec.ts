import {
  Arrangement,
  Channel,
  Seniority,
  SkillDomain,
  isLinkedinJobBoard,
} from 'src/common/enums';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { LOCATIONS_REQUIRED, SKILLS_REQUIRED } from '../steps';
import type { QuerySearchProfileInput, QuerySearchRecipe } from '../types';
import { FakeQuerySearchRepository } from '../testing/fakes';
import { MOCK_PROFILES } from '../testing/profiles.fixture';
import { QuerySearchService } from './queries.service';
import { SEARCH_SWITCHES } from '../switches';

const postsSwitch = SEARCH_SWITCHES.find((sw) => sw.key === 'posts')!;
const indeedSwitch = SEARCH_SWITCHES.find((sw) => sw.key === 'indeed')!;
/** The board alone: the default switches of a new profile. */
const BOARD = { boardSearch: true, postSearch: false, indeedSearch: false };

// These specs cover every channel's builder, inactive ones included.
vi.mock('src/common/enums', async (importOriginal) =>
  (await import('../testing/all-channels.js')).withAllChannelsActive(
    await importOriginal<typeof import('src/common/enums')>(),
  ),
);

const profile: QuerySearchProfileInput = {
  position: 'backend_engineer',
  locations: {
    remote: ['EMEA', 'MENA'],
    hybrid: [],
    onsite: ['Casablanca, Morocco'],
  },
  seniorities: [Seniority.senior],
  languages: ['en'],
  skills: [
    {
      technology: 'nestjs',
      domain: SkillDomain.backend,
      importance: 9,
      mastery: 5,
    },
    {
      technology: 'typescript',
      domain: SkillDomain.backend,
      importance: 8,
      mastery: 5,
    },
    {
      technology: 'postgresql',
      domain: SkillDomain.backend,
      importance: 7,
      mastery: 5,
    },
  ],
};

async function setup() {
  const repository = new FakeQuerySearchRepository();
  repository.owners.set('profile-1', 'user-1');
  repository.owners.set('profile-2', 'user-2');
  const service = new QuerySearchService(repository);
  return { service, repository, userId: 'user-1', profileId: 'profile-1' };
}

const counts = (repository: FakeQuerySearchRepository) =>
  repository.rows.map((row) => row.associatedProfiles);

const hashes = (recipes: QuerySearchRecipe[]) =>
  recipes.map((recipe) => recipe.hash);

describe('QuerySearchService', () => {
  describe('expand', () => {
    it('expands each arrangement by its own locations', async () => {
      const { service } = await setup();
      const recipes = service.expand(profile);
      // Other channels: 2 channels x 3 technologies x 3 locations = 18.
      // Each LinkedIn job-board channel (main and trial), one level (senior = 4):
      // remote EMEA gives africa, europe and middle east, remote MENA gives
      // africa and middle east again (no new place), onsite Casablanca, Morocco
      // gives morocco, so 4 each, 12 in all.
      expect(recipes).toHaveLength(30);
      expect(new Set(hashes(recipes)).size).toBe(30);
      expect(recipes.filter((r) => r.type === Arrangement.onsite)).toHaveLength(
        9,
      );
    });

    it('searches a MENA-only profile as Africa and the Middle East', async () => {
      const { service } = await setup();
      const recipes = service.expand({
        ...profile,
        locations: { remote: ['MENA'], hybrid: [], onsite: [] },
      });
      const board = recipes.filter((r) => isLinkedinJobBoard(r.channel));
      expect(board.length).toBeGreaterThan(0);
      for (const channel of new Set(board.map((r) => r.channel))) {
        const locations = board
          .filter((r) => r.channel === channel)
          .map((r) => r.location)
          .sort();
        expect(locations).toEqual(['africa', 'middle east']);
      }
      expect(board.some((r) => r.location === 'mena')).toBe(false);
    });

    it('creates only onsite recipes for an onsite-only profile', async () => {
      const { service } = await setup();
      const recipes = service.expand(MOCK_PROFILES.onsiteOnlyCasablanca);
      expect(recipes.length).toBeGreaterThan(0);
      for (const recipe of recipes) {
        expect(recipe.type).toBe(Arrangement.onsite);
        // LinkedIn searches the country; the other channels the city.
        expect(recipe.location).toBe(
          isLinkedinJobBoard(recipe.channel)
            ? 'morocco'
            : 'casablanca, morocco',
        );
      }
    });

    it('searches an onsite region as given, with no city', async () => {
      const { service } = await setup();
      const recipes = service.expand({
        ...profile,
        locations: { remote: [], hybrid: [], onsite: ['Europe'] },
      });
      expect(recipes.every((r) => r.location === 'europe')).toBe(true);
    });

    it('rejects a profile with no location', async () => {
      const { service } = await setup();
      const expand = () =>
        service.expand({
          ...profile,
          locations: { remote: [], hybrid: [], onsite: [] },
        });
      expect(expand).toThrow(BadRequestException);
      expect(expand).toThrow(LOCATIONS_REQUIRED);
    });

    it('languages change the recipe hash', async () => {
      const { service } = await setup();
      const board = (languages: string[]) =>
        service
          .expand({ ...profile, languages })
          .filter((r) => r.channel === Channel.LINKEDIN_JOB_BOARD)
          .map((r) => r.hash);
      const en = board(['en']);
      const enEs = board(['en', 'es']);
      expect(en.length).toBeGreaterThan(0);
      expect(en.some((hash) => enEs.includes(hash))).toBe(false);
    });

    it('expands each trial channel like the LinkedIn job board, hash aside', async () => {
      const { service } = await setup();
      const as = (recipes: QuerySearchRecipe[], channel: Channel) =>
        recipes
          .filter((r) => r.channel === channel)
          .map((r) => ({
            ...r,
            channel: Channel.LINKEDIN_JOB_BOARD,
            hash: '',
          }));
      const recipes = service.expand(profile);
      const main = as(recipes, Channel.LINKEDIN_JOB_BOARD);
      expect(main.length).toBeGreaterThan(0);
      expect(as(recipes, Channel.LINKEDIN_JOB_BOARD_CHEAP)).toEqual(main);
      expect(as(recipes, Channel.LINKEDIN_JOB_BOARD_BEBITY)).toEqual(main);
    });

    it('rejects a profile with no skill above importance 0', async () => {
      const { service } = await setup();
      const expand = () =>
        service.expand({
          ...profile,
          skills: profile.skills.map((skill) => ({ ...skill, importance: 0 })),
        });
      expect(expand).toThrow(BadRequestException);
      expect(expand).toThrow(SKILLS_REQUIRED);
    });

    it('leaves remote hashes unchanged when only onsite locations change', async () => {
      const { service } = await setup();
      const remote = (input: QuerySearchProfileInput) =>
        hashes(
          service
            .expand(input)
            .filter((recipe) => recipe.type === Arrangement.remote),
        );
      expect(
        remote({
          ...profile,
          locations: { ...profile.locations, onsite: ['Rabat, Morocco'] },
        }),
      ).toEqual(remote(profile));
    });

    it('normalizes location formatting', async () => {
      const { service } = await setup();
      const messy = service.expand({
        ...profile,
        locations: {
          remote: [' emea ', 'Mena'],
          hybrid: [],
          onsite: ['  CASABLANCA,   morocco'],
        },
      });
      expect(hashes(messy)).toEqual(hashes(service.expand(profile)));
    });

    it('orders arrangements first, then channels in enum order', async () => {
      const { service } = await setup();
      const recipes = service.expand(profile);
      expect([...new Set(recipes.map((r) => r.type))]).toEqual([
        Arrangement.remote,
        Arrangement.onsite,
      ]);
      const channels = [
        ...new Set(
          recipes
            .filter((r) => r.type === Arrangement.remote)
            .map((r) => r.channel),
        ),
      ];
      expect(channels).toEqual(
        Object.values(Channel).filter(
          (c) => c !== Channel.LINKEDIN_POSTS && c !== Channel.INDEED,
        ),
      );
    });
  });

  describe('generate', () => {
    it('creates shared builders once, then reuses them', async () => {
      const { service, repository, profileId } = await setup();
      expect(await service.generate(profileId, profile, BOARD)).toEqual({
        created: 30,
        existing: 0,
      });
      expect(await service.generate(profileId, profile, BOARD)).toEqual({
        created: 0,
        existing: 30,
      });
      expect(repository.rows).toHaveLength(30);
      expect(repository.links).toHaveLength(30);
      expect(new Set(counts(repository))).toEqual(new Set([1]));
      expect(repository.rows.every((row) => row.isActive)).toBe(true);
    });

    it('builds every recipe from the one position', async () => {
      const { service } = await setup();
      const recipes = service.expand(profile);
      expect(recipes.every((r) => r.position === 'backend_engineer')).toBe(
        true,
      );
    });

    it('shares one builder between profiles with the same recipe and counts both', async () => {
      const { service, repository, profileId } = await setup();
      await service.generate(profileId, profile, BOARD);
      expect(await service.generate('profile-2', profile, BOARD)).toEqual({
        created: 0,
        existing: 30,
      });
      expect(repository.rows).toHaveLength(30);
      expect(repository.links).toHaveLength(60);
      expect(new Set(counts(repository))).toEqual(new Set([2]));
    });

    it('is idempotent: attaching twice adds no link and counts nothing twice', async () => {
      const { service, repository, profileId } = await setup();
      await service.generate(profileId, profile, BOARD);
      await service.generate(profileId, profile, BOARD);
      expect(repository.links).toHaveLength(30);
      expect(new Set(counts(repository))).toEqual(new Set([1]));
    });

    it('never links a soft-deleted builder again', async () => {
      const { service, repository, profileId } = await setup();
      await service.generate(profileId, profile, BOARD);
      const [retired] = repository.rows;
      await service.softDelete(retired.id);
      expect(retired).toMatchObject({
        isDeleted: true,
        isActive: false,
        associatedProfiles: 0,
      });
      await service.generate('profile-2', profile, BOARD);
      expect(repository.links.some((link) => link.queryId === retired.id)).toBe(
        false,
      );
      expect(retired.isActive).toBe(false);
    });

    it('404s retiring an unknown builder', async () => {
      const { service } = await setup();
      await expect(service.softDelete('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('detach', () => {
    it('takes one associated profile off each shared builder, inactive only at 0', async () => {
      const { service, repository, profileId } = await setup();
      await service.generate(profileId, profile, BOARD);
      await service.generate('profile-2', profile, BOARD);
      expect(await service.detach(profileId)).toBe(30);
      expect(new Set(counts(repository))).toEqual(new Set([1]));
      expect(repository.rows.every((row) => row.isActive)).toBe(true);
      await service.detach('profile-2');
      expect(new Set(counts(repository))).toEqual(new Set([0]));
      expect(repository.rows.some((row) => row.isActive)).toBe(false);
      expect(repository.rows).toHaveLength(30);
    });
  });

  describe('replace and releaseAndDelete', () => {
    it('recipesFor is what generate attaches', async () => {
      const { service, repository, profileId } = await setup();
      const recipes = service.recipesFor(profile, {
        boardSearch: true,
        postSearch: true,
        indeedSearch: false,
      });
      await service.generate(profileId, profile, {
        boardSearch: true,
        postSearch: true,
        indeedSearch: false,
      });
      expect(new Set(hashes(recipes))).toEqual(
        new Set(repository.rows.map((row) => row.hash)),
      );
    });

    it('replace swaps to the new recipes and records the version', async () => {
      const { service, repository, profileId } = await setup();
      repository.published.add(profileId);
      const all = service.recipesFor(profile, BOARD);
      await service.generate(profileId, profile, BOARD);
      const result = await service.replace(profileId, all.slice(0, 5), {
        searchesVersion: 4,
        switches: { boardSearch: true, postSearch: false, indeedSearch: false },
      });
      expect(result.released).toBe(all.length - 5);
      expect(repository.links).toHaveLength(5);
      expect(repository.searchesVersions.get(profileId)).toBe(4);
    });

    it('replace on a profile that is not published changes nothing', async () => {
      const { service, repository, profileId } = await setup();
      const result = await service.replace(
        profileId,
        service.recipesFor(profile, BOARD),
        {
          searchesVersion: 4,
          switches: {
            boardSearch: true,
            postSearch: false,
            indeedSearch: false,
          },
        },
      );
      expect(result).toEqual({
        created: 0,
        existing: 0,
        released: 0,
        skipped: 'not_published',
      });
      expect(repository.rows).toHaveLength(0);
      expect(repository.links).toHaveLength(0);
      expect(repository.searchesVersions.has(profileId)).toBe(false);
    });

    it('replace changes nothing when a switch moved since the read', async () => {
      const { service, repository, profileId } = await setup();
      repository.published.add(profileId);
      repository.switches.set(profileId, {
        boardSearch: true,
        postSearch: true,
        indeedSearch: false,
      });
      await service.generate(profileId, profile, BOARD);
      const links = repository.links.length;
      const result = await service.replace(profileId, [], {
        searchesVersion: 4,
        switches: { boardSearch: true, postSearch: false, indeedSearch: false },
      });
      expect(result.skipped).toBe('switch_changed');
      expect(repository.links).toHaveLength(links);
      expect(repository.searchesVersions.has(profileId)).toBe(false);
    });

    it('releaseAndDelete releases the builders of a published profile only', async () => {
      const { service, repository, profileId } = await setup();
      await service.generate(profileId, profile, BOARD);
      expect(await service.releaseAndDelete(profileId)).toBe(false);
      expect(repository.links.length).toBeGreaterThan(0);
      repository.published.add(profileId);
      expect(await service.releaseAndDelete(profileId)).toBe(true);
      expect(repository.links).toHaveLength(0);
    });
  });

  describe('switches', () => {
    it('recipesFor adds post recipes when postSearch is on', () => {
      const service = new QuerySearchService(new FakeQuerySearchRepository());
      const board = service.recipesFor(profile, {
        boardSearch: true,
        postSearch: false,
        indeedSearch: false,
      });
      const withPosts = service.recipesFor(profile, {
        boardSearch: true,
        postSearch: true,
        indeedSearch: false,
      });
      expect(withPosts.slice(0, board.length)).toEqual(board);
      const added = withPosts.slice(board.length);
      expect(added.length).toBeGreaterThan(0);
      expect(added.every((r) => r.channel === Channel.LINKEDIN_POSTS)).toBe(
        true,
      );
    });

    it('recipesFor with only the board on is board recipes only', () => {
      const service = new QuerySearchService(new FakeQuerySearchRepository());
      const recipes = service.recipesFor(profile, BOARD);
      expect(recipes).toEqual(service.expand(profile));
      expect(recipes.some((r) => r.channel === Channel.LINKEDIN_POSTS)).toBe(
        false,
      );
    });

    it('recipesFor with the board off has no board recipes', () => {
      const service = new QuerySearchService(new FakeQuerySearchRepository());
      const recipes = service.recipesFor(profile, {
        boardSearch: false,
        postSearch: true,
        indeedSearch: false,
      });
      expect(recipes.length).toBeGreaterThan(0);
      expect(recipes.every((r) => r.channel === Channel.LINKEDIN_POSTS)).toBe(
        true,
      );
    });

    it('recipesFor with every switch off is empty', () => {
      const service = new QuerySearchService(new FakeQuerySearchRepository());
      expect(
        service.recipesFor(profile, {
          boardSearch: false,
          postSearch: false,
          indeedSearch: false,
        }),
      ).toEqual([]);
    });

    it('detachChannels releases every listed channel in one call', async () => {
      const { service, repository, profileId } = await setup();
      await service.generate(profileId, profile, {
        boardSearch: true,
        postSearch: true,
        indeedSearch: false,
      });
      const channelOf = (queryId: string) =>
        repository.rows.find((row) => row.id === queryId)!.channel;
      const onBoard = repository.links.filter((link) =>
        isLinkedinJobBoard(channelOf(link.queryId)),
      ).length;
      expect(onBoard).toBeGreaterThan(0);
      const board = SEARCH_SWITCHES.find((sw) => sw.key === 'board')!;
      expect(await service.detachChannels(profileId, board.channels)).toBe(
        onBoard,
      );
      const left = repository.links.map((link) => channelOf(link.queryId));
      expect(left.some((channel) => isLinkedinJobBoard(channel))).toBe(false);
      expect(left).toContain(Channel.LINKEDIN_POSTS);
    });

    it('replace changes nothing when indeedSearch moved since the read', async () => {
      const { service, repository, profileId } = await setup();
      repository.published.add(profileId);
      repository.switches.set(profileId, {
        boardSearch: true,
        postSearch: false,
        indeedSearch: true,
      });
      const result = await service.replace(profileId, service.expand(profile), {
        searchesVersion: 4,
        switches: { boardSearch: true, postSearch: false, indeedSearch: false },
      });
      expect(result.skipped).toBe('switch_changed');
      expect(repository.links).toHaveLength(0);
    });
  });

  describe('posts', () => {
    it('generate attaches post recipes only with postSearch on', async () => {
      const { service, repository, profileId } = await setup();
      const board = await service.generate(profileId, profile, BOARD);
      const posts = () =>
        repository.rows.filter((row) => row.channel === Channel.LINKEDIN_POSTS);
      expect(board.created).toBe(30);
      expect(posts()).toHaveLength(0);
      const withPosts = await service.generate(profileId, profile, {
        boardSearch: true,
        postSearch: true,
        indeedSearch: false,
      });
      expect(withPosts).toEqual({ created: 1, existing: 30 });
      expect(posts()).toHaveLength(1);
      expect(posts()[0].associatedProfiles).toBe(1);
    });

    it("attachSwitch attaches only that switch's recipes", async () => {
      const { service, repository, profileId } = await setup();
      expect(
        await service.attachSwitch(profileId, postsSwitch, profile),
      ).toEqual({
        created: 1,
        existing: 0,
      });
      expect(repository.rows.map((row) => row.channel)).toEqual([
        Channel.LINKEDIN_POSTS,
      ]);
    });

    it('the indeed switch with no Indeed places attaches nothing and keeps the board recipes', async () => {
      const { service, repository, profileId } = await setup();
      // The fixture profile has no market rows, so Indeed builds no recipes.
      expect(
        await service.attachSwitch(profileId, indeedSwitch, profile),
      ).toEqual({ created: 0, existing: 0 });
      const flags = {
        boardSearch: true,
        postSearch: false,
        indeedSearch: true,
      };
      expect(service.recipesFor(profile, flags)).toHaveLength(30);
      expect(await service.generate(profileId, profile, flags)).toEqual({
        created: 30,
        existing: 0,
      });
      expect(
        repository.rows.some((row) => row.channel === Channel.INDEED),
      ).toBe(false);
    });

    it('detachChannels leaves other channels attached', async () => {
      const { service, repository, profileId } = await setup();
      await service.generate(profileId, profile, {
        boardSearch: true,
        postSearch: true,
        indeedSearch: false,
      });
      expect(
        await service.detachChannels(profileId, [Channel.LINKEDIN_POSTS]),
      ).toBe(1);
      const posts = repository.rows.find(
        (row) => row.channel === Channel.LINKEDIN_POSTS,
      );
      expect(posts).toMatchObject({ associatedProfiles: 0, isActive: false });
      expect(repository.links).toHaveLength(30);
      expect(
        repository.rows.filter((row) => row.channel !== Channel.LINKEDIN_POSTS),
      ).toSatisfy((rows: { isActive: boolean }[]) =>
        rows.every((row) => row.isActive),
      );
    });
  });

  describe('list', () => {
    it('lists the builders of a profile and filters by channel', async () => {
      const { service, userId, profileId } = await setup();
      await service.generate(profileId, profile, BOARD);
      expect(await service.list(userId, profileId)).toHaveLength(30);
      const posts = await service.list(userId, profileId, Channel.ASHBY);
      expect(posts).toHaveLength(9);
      expect(posts.every((row) => row.channel === Channel.ASHBY)).toBe(true);
    });

    it("404s another user's profile", async () => {
      const { service, profileId } = await setup();
      await service.generate(profileId, profile, BOARD);
      await expect(service.list('user-2', profileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('hides soft-deleted builders', async () => {
      const { service, repository, userId, profileId } = await setup();
      await service.generate(profileId, profile, BOARD);
      await service.softDelete(repository.rows[0].id);
      expect(await service.list(userId, profileId)).toHaveLength(29);
    });
  });
  describe('listActive', () => {
    it("returns a channel's active, non-deleted builders across profiles, oldest first", async () => {
      const { service, repository, profileId } = await setup();
      await service.generate(profileId, profile, BOARD);
      const ashby = repository.rows.filter(
        (row) => row.channel === Channel.ASHBY,
      );
      ashby.forEach((row, index) => {
        row.createdAt = new Date(Date.UTC(2026, 0, ashby.length - index));
      });
      await service.softDelete(ashby[0].id);
      Object.assign(ashby[1], { associatedProfiles: 0, isActive: false });

      const active = await service.listActive(Channel.ASHBY);

      expect(active.map((row) => row.id)).toEqual(
        ashby
          .slice(2)
          .map((row) => row.id)
          .reverse(),
      );
      expect(active.every((row) => row.channel === Channel.ASHBY)).toBe(true);
    });

    it('returns nothing for a channel without active builders', async () => {
      const { service } = await setup();
      expect(await service.listActive(Channel.GREEN_HOUSE)).toEqual([]);
    });
  });
});
