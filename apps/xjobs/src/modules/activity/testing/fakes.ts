/** In-memory activity repository for unit tests; not part of the application build. */
import type { Channel } from 'src/common/enums';
import { ActivityRepository, type SearchesState } from '../activity.repository';
import { SEARCH_SCOPES, type SearchScope } from '../activity.sql';

type States = Record<SearchScope, SearchesState>;

function idle(): States {
  return {
    board: { paused: false, lastActiveAt: null },
    indeed: { paused: false, lastActiveAt: null },
    posts: { paused: false, lastActiveAt: null },
  };
}

export class FakeActivityRepository extends ActivityRepository {
  /** Paused builder ids per channel; ignores `at` and `hours`. */
  pausedBuilders = new Map<Channel, Set<string>>();
  states = new Map<string, States>();
  resumed: { userId: string; scope: SearchScope; at: Date }[] = [];

  async pausedBuilderIds(channel: Channel): Promise<Set<string>> {
    return new Set(this.pausedBuilders.get(channel) ?? []);
  }

  async userStates(userId: string): Promise<States> {
    const states = this.states.get(userId) ?? idle();
    const copy = {} as States;
    for (const scope of SEARCH_SCOPES) copy[scope] = { ...states[scope] };
    return copy;
  }

  /** Records the call; the scope is no longer paused and was last active at `at` at the latest. */
  async resume(userId: string, scope: SearchScope, at: Date): Promise<void> {
    this.resumed.push({ userId, scope, at });
    const states = await this.userStates(userId);
    const last = states[scope].lastActiveAt;
    states[scope] = {
      paused: false,
      lastActiveAt: last && last > at ? last : at,
    };
    this.states.set(userId, states);
  }
}
