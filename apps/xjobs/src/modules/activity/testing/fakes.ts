/** In-memory activity repository for unit tests; not part of the application build. */
import type { Channel } from 'src/common/enums';
import {
  ActivityRepository,
  type SearchesStates,
} from '../activity.repository';
import type { SearchScope } from '../activity.sql';

type States = SearchesStates;

function idle(): States {
  const quiet = {
    paused: false,
    lastActiveAt: null,
    newMatches: 0,
    newMatchesSince: null,
    ticks: 0,
  };
  return {
    board: { ...quiet },
    indeed: { ...quiet },
    posts: { ...quiet, gmail: 'none' },
  };
}

export class FakeActivityRepository extends ActivityRepository {
  /** Paused builder ids per channel; ignores `at` and `ticks`. */
  pausedBuilders = new Map<Channel, Set<string>>();
  states = new Map<string, States>();
  resumed: { userId: string; scope: SearchScope; at: Date }[] = [];

  async pausedBuilderIds(channel: Channel): Promise<Set<string>> {
    return new Set(this.pausedBuilders.get(channel) ?? []);
  }

  async userStates(userId: string): Promise<States> {
    const states = this.states.get(userId) ?? idle();
    return {
      board: { ...states.board },
      indeed: { ...states.indeed },
      posts: { ...states.posts },
    };
  }

  /** Records the call; the scope is no longer paused and was last active at `at` at the latest. */
  async resume(userId: string, scope: SearchScope, at: Date): Promise<void> {
    this.resumed.push({ userId, scope, at });
    const states = await this.userStates(userId);
    const last = states[scope].lastActiveAt;
    Object.assign(states[scope], {
      paused: false,
      lastActiveAt: last && last > at ? last : at,
    });
    this.states.set(userId, states);
  }
}
