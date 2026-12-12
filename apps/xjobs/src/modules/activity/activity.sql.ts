import type { DatabaseClient } from '@xjobs/database';
import { Channel } from 'src/common/enums';

type Raw = DatabaseClient['raw'];
/** A CTE fragment, spliced after `WITH`. */
type Cte = ReturnType<ReturnType<Raw['sql']>['returnsRow']>;

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';

/** A list of searches that pauses on its own: the switch names `job_switch_first_seen` takes. */
export type SearchScope = 'board' | 'indeed' | 'posts';
export const SEARCH_SCOPES: readonly SearchScope[] = [
  'board',
  'indeed',
  'posts',
];

const CHANNEL_SCOPES: Record<Channel, SearchScope | null> = {
  [Channel.LINKEDIN_JOB_BOARD]: 'board',
  [Channel.LINKEDIN_JOB_BOARD_CHEAP]: 'board',
  [Channel.LINKEDIN_JOB_BOARD_BEBITY]: 'board',
  [Channel.INDEED]: 'indeed',
  [Channel.LINKEDIN_POSTS]: 'posts',
  [Channel.GREEN_HOUSE]: null,
  [Channel.ASHBY]: null,
};

/**
 * The scope a builder of `channel` belongs to; null (Greenhouse, Ashby) never pauses.
 * `pausedBuildersCte`'s SQL `CASE` mirrors it.
 */
export function scopeOfChannel(channel: Channel): SearchScope | null {
  return CHANNEL_SCOPES[channel] ?? null;
}

/**
 * The channel whose ticks a scope's pause counts, and whose schedule sets how many it waits
 * for (`pauseTicks()`). The job board's trials never count.
 */
export const COUNTED_CHANNEL: Record<SearchScope, Channel> = {
  board: Channel.LINKEDIN_JOB_BOARD,
  indeed: Channel.INDEED,
  posts: Channel.LINKEDIN_POSTS,
};

/** The user's Gmail sending, as `posts` pauses see it. */
export type GmailState = 'none' | 'sending' | 'expired' | 'paused';

/**
 * The CTE `gmail_states ("userId", gmail)`: one row per user with a Gmail connection (no row
 * means `none`). `expired`: revoked, or its token expired at or before `at`; else `paused`
 * when the user's sending settings are paused (any reason; no settings row is not paused);
 * else `sending`. `sendingSince` and the kill switch are not read.
 */
export function gmailStatesCte(raw: Raw, at: Date): Cte {
  const t = at.toISOString();
  return raw.sql`gmail_states AS (
    SELECT c."userId",
           CASE WHEN c.status = 'revoked'
                  OR (c."expiresAt" IS NOT NULL AND c."expiresAt" <= ${t}::timestamptz)
                  THEN 'expired'
                WHEN COALESCE(es.paused, false) THEN 'paused'
                ELSE 'sending' END AS gmail
      FROM public.gmail_connections c
      LEFT JOIN public.email_settings es ON es."userId" = c."userId")`.returnsRow(
    { userId: UUID, gmail: TEXT },
  );
}

/**
 * The users' searches that pause at `at`, as the CTE `paused_scopes ("userId", scope)`, one
 * row per paused (user, scope): the only definition of a paused scope. Spliced in as
 * `WITH ${…}`; it also defines `search_scopes (scope)`, `scope_signals ("userId", scope, at)`
 * (every activity signal, over all time, per scope it counts for), `gmail_states`,
 * `last_signals ("userId", scope, at)`, `match_candidates`, `new_matches ("userId", scope,
 * "clockStart", count)`, `user_builders ("userId", ids)` and `user_ticks ("userId", scope, n)`
 * (one row per `new_matches` row, `n` possibly 0 and at most `ticks[scope]`: counting stops
 * once the pause is reached).
 *
 * A job belongs to scope `s` when `job_switch_first_seen(job, s)` is not null (a job seen by
 * the job board and Indeed belongs to both).
 *
 * The activity signals of a scope:
 * - a decision of any status (from the app, email or a webhook's feedback) or a review
 *   choice, for every scope its job belongs to (a Junk post, `kind = 'post'`, belongs to
 *   `posts` here);
 * - a published profile's switch turn-on, for that switch's scope;
 * - a published profile's `publishedAt`, for all three;
 * - a resume of the scope (`search_resumes`; the profile trigger writes all three on an edit).
 * Job views and bare webhook callbacks are not signals (2026-12-01).
 *
 * A user's scope is paused at `at` when (2026-12-12, pause after ticks):
 * 1. it delivered a new match since `lastSignal`, the latest of the scope's signals at or
 *    before `at`. A new match is a qualified match of a published profile whose switch for
 *    the scope is on, that the profile sees (`profile_sees_job`), in the scope, of a listing
 *    or a post role, with no decision, decided after `lastSignal` (any, with no signal) and
 *    at or before `at`. A post role counts only when Matches shows it
 *    (`post_list_place(…, false) = 'matches'`: not Held, not Disqualified) and neither it nor
 *    its post has a live rescue (the user's own act). The job need not be active, open or
 *    recently seen: the match was delivered. `clockStart` is the oldest new match's
 *    `decidedAt`; `count` counts distinct jobs.
 * 2. at least `ticks[scope]` clean ticks of the scope's counted channel (`COUNTED_CHANNEL`:
 *    the job board's trials never count) have a `tickAt` in `(clockStart, at]` on a weekday
 *    (Monday to Friday, Africa/Casablanca). A tick is clean for the user when it planned at
 *    least one of their builders (linked to their published profiles, read at `at`) and every
 *    one of those it planned is in `doneQueryIds`. Ticks are counted per user.
 * 3. for posts: the user's Gmail is not `sending` (`gmailStatesCte`, defined here too).
 * No signal falls in `(clockStart, at]`, by 1.
 */
export function pausedScopesCte(
  raw: Raw,
  at: Date,
  ticks: Record<SearchScope, number>,
): Cte {
  const t = at.toISOString();
  return raw.sql`search_scopes AS (
    -- SEARCH_SCOPES.
    SELECT unnest(ARRAY['board','indeed','posts']::text[]) AS scope
  ), scope_signals AS NOT MATERIALIZED (
    SELECT d."userId", s.scope, d."decidedAt" AS "at"
      FROM public.job_decisions d
      JOIN public.normalized_jobs j ON j.id = d."jobId"
      CROSS JOIN search_scopes s
     WHERE public.job_switch_first_seen(d."jobId", s.scope) IS NOT NULL
        OR (s.scope = 'posts' AND j.kind = 'post')
    UNION ALL
    SELECT r."userId", s.scope, r."createdAt"
      FROM public.match_reviews r
      JOIN public.normalized_jobs j ON j.id = r."jobId"
      CROSS JOIN search_scopes s
     WHERE public.job_switch_first_seen(r."jobId", s.scope) IS NOT NULL
        OR (s.scope = 'posts' AND j.kind = 'post')
    UNION ALL
    SELECT sr."userId", sr.scope, sr."resumedAt" FROM public.search_resumes sr
    UNION ALL
    SELECT p."userId", s.scope,
           CASE s.scope WHEN 'board' THEN p."boardSearchOnAt"
                        WHEN 'indeed' THEN p."indeedSearchOnAt"
                        ELSE p."postSearchOnAt" END
      FROM public.profiles p CROSS JOIN search_scopes s
     WHERE p.state = 'published'
    UNION ALL
    SELECT p."userId", s.scope, p."publishedAt"
      FROM public.profiles p CROSS JOIN search_scopes s
     WHERE p.state = 'published'
  ), ${gmailStatesCte(raw, at)}, last_signals AS (
    SELECT sg."userId", sg.scope, max(sg."at") AS "at"
      FROM scope_signals sg
     WHERE sg."at" <= ${t}::timestamptz
     GROUP BY sg."userId", sg.scope
  ), match_candidates AS MATERIALIZED (
    -- The cheap tests first: undecided qualified matches since the last signal, of a published
    -- profile whose switch for the scope is on. new_matches runs the costly ones on these only.
    SELECT m."userId", m."profileId", m."jobId", m."decidedAt", s.scope, j.kind,
           j."parentJobId"
      FROM public.job_matches m
      JOIN public.profiles p ON p.id = m."profileId" AND p.state = 'published'
      JOIN public.normalized_jobs j ON j.id = m."jobId"
      CROSS JOIN search_scopes s
      LEFT JOIN last_signals ls ON ls."userId" = m."userId" AND ls.scope = s.scope
     WHERE m.outcome = 'qualified'
       AND m."decidedAt" <= ${t}::timestamptz
       AND (ls."at" IS NULL OR m."decidedAt" > ls."at")
       AND j.kind IN ('job', 'post_role')
       AND (CASE s.scope WHEN 'board' THEN p."boardSearch"
                         WHEN 'indeed' THEN p."indeedSearch"
                         ELSE p."postSearch" END)
       AND NOT EXISTS (
             SELECT 1 FROM public.job_decisions d
              WHERE d."userId" = m."userId" AND d."jobId" = m."jobId")
  ), new_matches AS (
    SELECT c."userId", c.scope, min(c."decidedAt") AS "clockStart",
           count(DISTINCT c."jobId")::int AS count
      FROM match_candidates c
     WHERE public.job_switch_first_seen(c."jobId", c.scope) IS NOT NULL
       -- match_details' seen filter: a match the profile doesn't see (its channels' switches
       -- are off, e.g. a posts-off profile's post roles) was not delivered to the list.
       AND public.profile_sees_job(c."profileId", c."jobId")
       -- A post role counts only on Matches (not Held, not Disqualified), and not when a live
       -- rescue (of the role, or of its post from Junk), the user's own act, puts it there.
       AND (c.kind = 'job'
            OR (public.post_list_place(c."userId", c."jobId", false) = 'matches'
                AND NOT EXISTS (SELECT 1 FROM public.post_rescues r
                                 WHERE r."userId" = c."userId"
                                   AND r."jobId" IN (c."jobId", c."parentJobId")
                                   AND r."undoneAt" IS NULL)))
     GROUP BY c."userId", c.scope
  ), user_builders AS (
    -- Each user's builders, linked to their published profiles at the time of reading.
    SELECT p."userId", array_agg(DISTINCT l."queryId") AS ids
      FROM public.profile_query_search_builders l
      JOIN public.profiles p ON p.id = l."profileId" AND p.state = 'published'
     GROUP BY p."userId"
  ), user_ticks AS (
    -- Counting stops at the ticks the scope needs: n is capped at ticks[scope], so the scan
    -- reads at most that many rows of the (never trimmed) table per user and scope.
    SELECT nm."userId", nm.scope, (
      SELECT count(*)::int FROM (
        SELECT 1
          FROM public.collection_ticks ct
          -- COUNTED_CHANNEL.
         WHERE ct.channel = CASE nm.scope WHEN 'board' THEN ${COUNTED_CHANNEL.board}::text
                                          WHEN 'indeed' THEN ${COUNTED_CHANNEL.indeed}::text
                                          ELSE ${COUNTED_CHANNEL.posts}::text END
           AND ct."tickAt" > nm."clockStart"
           AND ct."tickAt" <= ${t}::timestamptz
           AND extract(isodow FROM ct."tickAt" AT TIME ZONE 'Africa/Casablanca') < 6
           -- It planned at least one of the user's builders, and every one it planned finished.
           AND ct."plannedQueryIds" && ub.ids
           AND NOT EXISTS (SELECT 1 FROM unnest(ub.ids) b(id)
                            WHERE b.id = ANY (ct."plannedQueryIds")
                              AND b.id <> ALL (ct."doneQueryIds"))
         ORDER BY ct."tickAt"
         LIMIT CASE nm.scope WHEN 'board' THEN ${ticks.board}::int
                             WHEN 'indeed' THEN ${ticks.indeed}::int
                             ELSE ${ticks.posts}::int END) counted) AS n
      FROM new_matches nm
      LEFT JOIN user_builders ub ON ub."userId" = nm."userId"
  ), paused_scopes AS (
    SELECT ut."userId", ut.scope
      FROM user_ticks ut
     WHERE ut.n >= CASE ut.scope WHEN 'board' THEN ${ticks.board}::int
                                 WHEN 'indeed' THEN ${ticks.indeed}::int
                                 ELSE ${ticks.posts}::int END
       -- Posts while Gmail is sending never pause.
       AND NOT (ut.scope = 'posts' AND EXISTS (
             SELECT 1 FROM gmail_states g WHERE g."userId" = ut."userId" AND g.gmail = 'sending')))`.returnsRow(
    { userId: UUID, scope: TEXT },
  );
}

/**
 * The CTE `paused_builders (id, channel)`, after `paused_scopes`: active, non-deleted
 * builders of a channel in a scope (`scopeOfChannel`; Greenhouse and Ashby never pause)
 * with at least one published-profile owner, every one of them paused in that scope. Also
 * defines `scoped_builders (id, channel, scope)`.
 */
export function pausedBuildersCte(raw: Raw): Cte {
  return raw.sql`builder_owners AS (
    SELECT l."queryId", p."userId"
      FROM public.profile_query_search_builders l
      JOIN public.profiles p ON p.id = l."profileId" AND p.state = 'published'
  ), scoped_builders AS (
    -- scopeOfChannel.
    SELECT q.id, q.channel,
           CASE q.channel::text
             WHEN 'LINKEDIN_JOB_BOARD' THEN 'board'
             WHEN 'LINKEDIN_JOB_BOARD_CHEAP' THEN 'board'
             WHEN 'LINKEDIN_JOB_BOARD_BEBITY' THEN 'board'
             WHEN 'INDEED' THEN 'indeed'
             WHEN 'LINKEDIN_POSTS' THEN 'posts'
           END AS scope
      FROM public.query_search_builder q
     WHERE q."isActive" AND NOT q."isDeleted"
  ), paused_builders AS (
    SELECT q.id, q.channel
      FROM scoped_builders q
     WHERE q.scope IS NOT NULL
       AND EXISTS (SELECT 1 FROM builder_owners o WHERE o."queryId" = q.id)
       AND NOT EXISTS (
             SELECT 1 FROM builder_owners o
              WHERE o."queryId" = q.id
                AND NOT EXISTS (SELECT 1 FROM paused_scopes ps
                                 WHERE ps."userId" = o."userId" AND ps.scope = q.scope)))`.returnsRow(
    { id: UUID, channel: TEXT },
  );
}
