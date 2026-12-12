import { Injectable } from '@nestjs/common';
import type { Channel } from 'src/common/enums';
import { DatabaseService } from 'src/database';
import {
  type GmailState,
  pausedBuildersCte,
  pausedScopesCte,
  SEARCH_SCOPES,
  type SearchScope,
} from './activity.sql';

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';
const TIMESTAMP = 'pg/timestamptz-date@1';
const INT = 'pg/int4@1';

/** Whether one scope of a user's searches is paused, and their latest activity in it. */
export interface SearchesState {
  /** The scope is paused, and at least one of their builders of the scope is paused. */
  paused: boolean;
  /** The latest of the scope's pause signals over all time; null when none. */
  lastActiveAt: Date | null;
  /** New matches (distinct jobs) since the scope's last signal; 0 when none. */
  newMatches: number;
  /** The oldest new match's `decidedAt`, where the pause clock starts; null when none. */
  newMatchesSince: Date | null;
  /**
   * Clean ticks counted since `newMatchesSince`, at most the scope's pause ticks (counting
   * stops there); 0 when there is no new match.
   */
  ticks: number;
}

/** The posts scope also carries the user's Gmail state. */
export interface SearchesStates {
  board: SearchesState;
  indeed: SearchesState;
  posts: SearchesState & { gmail: GmailState };
}

/**
 * Who is inactive and which searches only they need, per scope. `ticks` is the clean ticks
 * per scope a pause waits for (`pauseTicks()`); see `pausedScopesCte` for the definition.
 */
export abstract class ActivityRepository {
  /**
   * The active, non-deleted builders of `channel` whose every published-profile owner is
   * paused at `at` in the channel's scope; a builder with no such owner, or of a channel in
   * no scope, is never in it.
   */
  abstract pausedBuilderIds(
    channel: Channel,
    at: Date,
    ticks: Record<SearchScope, number>,
  ): Promise<Set<string>>;
  /** The user's state per scope at `at`; an unknown user is not paused and never active. */
  abstract userStates(
    userId: string,
    at: Date,
    ticks: Record<SearchScope, number>,
  ): Promise<SearchesStates>;
  /** Records a resume of `scope` at `at`; never moves its row back. */
  abstract resume(userId: string, scope: SearchScope, at: Date): Promise<void>;
}

@Injectable()
export class PrismaActivityRepository extends ActivityRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  async pausedBuilderIds(
    channel: Channel,
    at: Date,
    ticks: Record<SearchScope, number>,
  ): Promise<Set<string>> {
    const { db } = this.database;
    const { raw } = db;
    const rows = await db.query(
      raw.sql`WITH ${pausedScopesCte(raw, at, ticks)}, ${pausedBuildersCte(raw)}
        SELECT id FROM paused_builders WHERE channel = ${channel}::text`
        .returnsRow({ id: UUID })
        .build(),
    );
    return new Set(rows.map((row) => row.id as string));
  }

  async userStates(
    userId: string,
    at: Date,
    ticks: Record<SearchScope, number>,
  ): Promise<SearchesStates> {
    const { db } = this.database;
    const { raw } = db;
    const rows = await db.query(
      raw.sql`WITH ${pausedScopesCte(raw, at, ticks)}, ${pausedBuildersCte(raw)}
        SELECT s.scope,
          (EXISTS (SELECT 1 FROM paused_scopes ps
                    WHERE ps."userId" = u.id AND ps.scope = s.scope)
           AND EXISTS (
             SELECT 1 FROM paused_builders b
               JOIN scoped_builders sb ON sb.id = b.id AND sb.scope = s.scope
               JOIN public.profile_query_search_builders l ON l."queryId" = b.id
               JOIN public.profiles p ON p.id = l."profileId" AND p.state = 'published'
              WHERE p."userId" = u.id)) AS paused,
          (SELECT max(sg."at") FROM scope_signals sg
            WHERE sg."userId" = u.id AND sg.scope = s.scope) AS "lastActiveAt",
          COALESCE(nm.count, 0) AS "newMatches",
          nm."clockStart" AS "newMatchesSince",
          COALESCE(ut.n, 0) AS ticks,
          COALESCE((SELECT g.gmail FROM gmail_states g WHERE g."userId" = u.id), 'none') AS gmail
        FROM public.users u
        CROSS JOIN search_scopes s
        LEFT JOIN new_matches nm ON nm."userId" = u.id AND nm.scope = s.scope
        LEFT JOIN user_ticks ut ON ut."userId" = u.id AND ut.scope = s.scope
        WHERE u.id = ${userId}::uuid`
        .returnsRow({
          scope: TEXT,
          paused: BOOL,
          lastActiveAt: TIMESTAMP,
          newMatches: INT,
          newMatchesSince: TIMESTAMP,
          ticks: INT,
          gmail: TEXT,
        })
        .build(),
    );
    const states = {} as Record<SearchScope, SearchesState>;
    for (const scope of SEARCH_SCOPES) {
      const row = rows.find((r) => r.scope === scope);
      states[scope] = {
        paused: (row?.paused as boolean | undefined) ?? false,
        lastActiveAt: (row?.lastActiveAt as Date | null | undefined) ?? null,
        newMatches: (row?.newMatches as number | undefined) ?? 0,
        newMatchesSince:
          (row?.newMatchesSince as Date | null | undefined) ?? null,
        ticks: (row?.ticks as number | undefined) ?? 0,
      };
    }
    const gmail =
      (rows.find((r) => r.scope === 'posts')?.gmail as
        | GmailState
        | undefined) ?? 'none';
    return { ...states, posts: { ...states.posts, gmail } };
  }

  async resume(userId: string, scope: SearchScope, at: Date): Promise<void> {
    const { db } = this.database;
    await db.execute(
      db.raw
        .sql`INSERT INTO public.search_resumes ("userId", scope, "resumedAt")
        SELECT u.id, ${scope}::text, ${at.toISOString()}::timestamptz
          FROM public.users u
         WHERE u.id = ${userId}::uuid
        ON CONFLICT ("userId", scope) DO UPDATE
          SET "resumedAt" = GREATEST(public.search_resumes."resumedAt", EXCLUDED."resumedAt")`
        .affectedCount()
        .build(),
    );
  }
}
