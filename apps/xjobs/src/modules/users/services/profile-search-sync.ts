import { Injectable, Logger } from '@nestjs/common';
import { QuerySearchService, switchFlags } from 'src/modules/queries';
import { describeError } from 'src/utils';
import { ProfilesRepository } from '../repositories/profiles.repository';
import { searchInputFor } from './profiles.service';
import type { ProfileWithSkills } from '../types';

/** Profiles whose searches one tick swaps (calls to `replace`). */
export const SEARCH_SYNC_LIMIT = 20;
/**
 * How many profiles behind one tick reads per swap it may make: profiles that
 * fail before the swap do not use up the limit, so a run of broken ones at the
 * head cannot starve the rest, and this cap keeps one tick bounded.
 */
export const SEARCH_SYNC_READ_FACTOR = 10;

export type SearchSyncResult = {
  /** Profiles whose searches were swapped and whose searchesVersion moved. */
  applied: number;
  /** Profiles that threw; the next tick retries them. */
  failed: number;
  /** Profiles `replace` skipped: unpublished or a search switch moved since the read. Retried next tick. */
  skipped: number;
};

/**
 * Brings the searches of published profiles to their current version: those
 * with no `searchesVersion` yet or one behind `matchVersion`. Each swap is one
 * transaction, so a profile never loses searches it still needs.
 */
@Injectable()
export class ProfileSearchSync {
  private readonly logger = new Logger(ProfileSearchSync.name);

  constructor(
    private readonly profiles: ProfilesRepository,
    private readonly querySearch: QuerySearchService,
  ) {}

  async applyPending(limit = SEARCH_SYNC_LIMIT): Promise<SearchSyncResult> {
    const behind = await this.profiles.listSearchesBehind(
      limit * SEARCH_SYNC_READ_FACTOR,
    );
    const result: SearchSyncResult = { applied: 0, failed: 0, skipped: 0 };
    let swaps = 0;
    for (const profile of behind) {
      if (swaps >= limit) break;
      try {
        const { skipped } = await this.swap(profile, () => (swaps += 1));
        if (skipped) result.skipped += 1;
        else result.applied += 1;
      } catch (error) {
        result.failed += 1;
        // Ids and error codes only: an error message may quote profile content.
        this.logger.error(
          `Search sync failed profile=${profile.id}: ${describeError(error)}`,
        );
      }
    }
    return result;
  }

  /**
   * The same for one profile. Throws what the swap throws, so the caller can
   * retry; `skipped` is worth a retry too.
   */
  async applyOne(
    profileId: string,
  ): Promise<'applied' | 'current' | 'not_published' | 'skipped'> {
    const profile = await this.profiles.findPublished(profileId);
    if (!profile) return 'not_published';
    const { searchesVersion, matchVersion } = profile;
    if (searchesVersion !== null && searchesVersion >= matchVersion)
      return 'current';
    const { skipped } = await this.swap(profile);
    return skipped ? 'skipped' : 'applied';
  }

  /** `beforeReplace` runs once the recipes are built, so a tick counts only real swaps. */
  private async swap(profile: ProfileWithSkills, beforeReplace?: () => void) {
    const input = await searchInputFor(this.profiles, profile);
    // Every switch whose flag is on, available or not, keeps its searches.
    const switches = switchFlags(profile);
    const recipes = this.querySearch.recipesFor(input, switches);
    // No recipes (every switch off, or the ones on build nothing, like
    // Indeed with no market for the places) releases every builder, as
    // db:regenerate does; said aloud, since the profile then searches nothing.
    if (recipes.length === 0)
      this.logger.warn(
        `Search sync built no searches profile=${profile.id}; its builders are released`,
      );
    beforeReplace?.();
    return this.querySearch.replace(profile.id, recipes, {
      searchesVersion: profile.matchVersion,
      switches,
    });
  }
}
