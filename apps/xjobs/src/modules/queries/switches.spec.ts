import { ACTIVE_CHANNELS, Channel, SkillDomain } from 'src/common/enums';
import type { QuerySearchProfileInput } from './types';
import { boardRecipes } from './board';
import { indeedRecipes } from './indeed';
import { SEARCH_SWITCHES, switchFlags, switchesInEffect } from './switches';

const input: QuerySearchProfileInput = {
  position: 'backend_engineer',
  seniorities: ['senior'],
  languages: ['en'],
  locations: { remote: ['EMEA'], hybrid: [], onsite: [] },
  skills: [
    {
      technology: 'nestjs',
      domain: SkillDomain.backend,
      importance: 9,
      mastery: 8,
    },
  ],
};

const byKey = (key: string) => SEARCH_SWITCHES.find((sw) => sw.key === key)!;

describe('search switches', () => {
  it('lists board, posts and indeed, all available', () => {
    expect(
      SEARCH_SWITCHES.map(({ key, column, channels, available }) => ({
        key,
        column,
        channels,
        available,
      })),
    ).toEqual([
      {
        key: 'board',
        column: 'boardSearch',
        channels: [
          Channel.LINKEDIN_JOB_BOARD,
          Channel.LINKEDIN_JOB_BOARD_CHEAP,
          Channel.LINKEDIN_JOB_BOARD_BEBITY,
        ],
        available: true,
      },
      {
        key: 'posts',
        column: 'postSearch',
        channels: [Channel.LINKEDIN_POSTS],
        available: true,
      },
      {
        key: 'indeed',
        column: 'indeedSearch',
        channels: [Channel.INDEED],
        available: true,
      },
    ]);
  });

  it('the board switch is first, available, and covers the three LinkedIn board channels', () => {
    const [first] = SEARCH_SWITCHES;
    expect(first.key).toBe('board');
    expect(first.available).toBe(true);
    expect([...first.channels].sort()).toEqual(
      [
        Channel.LINKEDIN_JOB_BOARD,
        Channel.LINKEDIN_JOB_BOARD_CHEAP,
        Channel.LINKEDIN_JOB_BOARD_BEBITY,
      ].sort(),
    );
    expect(first.recipes).toBe(boardRecipes);
    const recipes = first.recipes(input);
    expect(recipes.length).toBeGreaterThan(0);
    expect(recipes.every((r) => first.channels.includes(r.channel))).toBe(true);
  });

  it('in effect when the flag is on, available or not', () => {
    expect(
      switchesInEffect({
        boardSearch: false,
        postSearch: true,
        indeedSearch: false,
      }).map((sw) => sw.key),
    ).toEqual(['posts']);
    expect(
      switchesInEffect({
        boardSearch: true,
        postSearch: true,
        indeedSearch: true,
      }).map((sw) => sw.key),
    ).toEqual(['board', 'posts', 'indeed']);
    expect(
      switchesInEffect({
        boardSearch: false,
        postSearch: false,
        indeedSearch: false,
      }),
    ).toEqual([]);
  });

  it('reads in effect from the given registry', () => {
    const registry = [{ ...byKey('indeed'), available: true }];
    expect(
      switchesInEffect(
        { boardSearch: true, postSearch: true, indeedSearch: false },
        registry,
      ),
    ).toEqual([]);
  });

  it("the indeed switch is INDEED's and available", () => {
    const sw = byKey('indeed');
    expect(sw.channels).toEqual([Channel.INDEED]);
    expect(sw.available).toBe(true);
    expect(sw.recipes).toBe(indeedRecipes);
    // No market rows or places on this input: nothing to search.
    expect(sw.recipes(input)).toEqual([]);
  });

  it('posts adds the post recipes', () => {
    const recipes = byKey('posts').recipes(input);
    expect(recipes.length).toBeGreaterThan(0);
    expect(recipes.every((r) => r.channel === Channel.LINKEDIN_POSTS)).toBe(
      true,
    );
  });

  it('switchFlags reads every switch column of a row', () => {
    expect(
      switchFlags({ boardSearch: true, postSearch: true, indeedSearch: false }),
    ).toEqual({ boardSearch: true, postSearch: true, indeedSearch: false });
  });

  it('the board switch covers every active channel, so turning it off stops them all', () => {
    const board = byKey('board');
    for (const channel of ACTIVE_CHANNELS)
      expect(board.channels).toContain(channel);
  });

  it('switchFlags reads boardSearch', () => {
    expect(
      switchFlags({
        boardSearch: false,
        postSearch: false,
        indeedSearch: true,
      }),
    ).toEqual({ boardSearch: false, postSearch: false, indeedSearch: true });
  });
});
