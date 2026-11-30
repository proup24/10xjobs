import { Channel } from 'src/common/enums';
import type { ProfileRow } from 'src/database';
import { boardRecipes } from './board';
import { indeedRecipes } from './indeed';
import { postRecipes } from './posts';
import type { QuerySearchProfileInput, QuerySearchRecipe } from './types';

/** A switch's name in URLs and views. */
export type SearchSwitchKey = 'board' | 'posts' | 'indeed';
/** The profile column that stores a switch. */
export type SwitchColumn = 'boardSearch' | 'postSearch' | 'indeedSearch';
/** Every switch column of a profile, as read. */
export type SwitchFlags = Record<SwitchColumn, boolean>;

/** A per-profile search switch: turning it on adds its channel's searches. */
export type SearchSwitch = {
  key: SearchSwitchKey;
  column: SwitchColumn;
  /** The channels of the switch's builders: turning it off detaches them all. */
  channels: readonly Channel[];
  /** Shown and changeable, for every user; a hidden switch already on keeps its searches. */
  available: boolean;
  /** The recipes the switch adds, after those of the switches before it. */
  recipes(input: QuerySearchProfileInput): QuerySearchRecipe[];
};

/**
 * Every per-profile search switch, in the order their recipes are added; every
 * recipe of a profile comes from a switch in effect. A new switch needs:
 * - its flag column and an engine-written `…OnAt` column on `profiles` (no user
 *   column grant), stamped by the `profiles_switch_on_at` trigger whenever the
 *   flag turns on and at publish for each switch on;
 * - both columns in both exclusion arrays of `bump_profile_match_version`
 *   (latest in `20261130T0858_channel_switches`), or flipping it rematches the
 *   profile and resumes paused searches;
 * - the hand-written checks in `queries.repository.ts` (the swap's early check
 *   and final `UPDATE … WHERE`) and the publish `CASE` in
 *   `profiles.repository.ts`;
 * - `switchFlags` below, `SearchSwitchKey` in `libs/engine-client`, and the
 *   fakes in `queries/testing/fakes.ts` and `users/testing/fakes.ts`.
 */
export const SEARCH_SWITCHES: readonly SearchSwitch[] = [
  {
    key: 'board',
    column: 'boardSearch',
    channels: [
      Channel.LINKEDIN_JOB_BOARD,
      Channel.LINKEDIN_JOB_BOARD_CHEAP,
      Channel.LINKEDIN_JOB_BOARD_BEBITY,
    ],
    available: true,
    recipes: boardRecipes,
  },
  {
    key: 'posts',
    column: 'postSearch',
    channels: [Channel.LINKEDIN_POSTS],
    available: true,
    recipes: postRecipes,
  },
  {
    key: 'indeed',
    column: 'indeedSearch',
    channels: [Channel.INDEED],
    available: true,
    recipes: indeedRecipes,
  },
];

/** Nest provider token for the registry, so tests can inject one with an available switch. */
export const SEARCH_SWITCHES_TOKEN: unique symbol = Symbol('SEARCH_SWITCHES');

/** The switch columns of a profile row. */
export function switchFlags(row: Pick<ProfileRow, SwitchColumn>): SwitchFlags {
  return {
    boardSearch: row.boardSearch,
    postSearch: row.postSearch,
    indeedSearch: row.indeedSearch,
  };
}

/**
 * The switches whose flag is on, whatever `available` says: availability gates
 * only showing and changing a switch, so a hidden switch already on keeps its
 * searches.
 */
export function switchesInEffect(
  flags: SwitchFlags,
  registry: readonly SearchSwitch[] = SEARCH_SWITCHES,
): SearchSwitch[] {
  return registry.filter((sw) => flags[sw.column]);
}
