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
 * `WITH ${…}`; it also defines `search_scopes (scope)` and `scope_signals ("userId", scope,
 * at)` (every activity signal, over all time, per scope it counts for).
 *
 * A job belongs to scope `s` when `job_switch_first_seen(job, s)` is not null (a job seen by
 * the job board and Indeed belongs to both).
 *
 * A user's scope is paused when a match in the scope has waited in their Matches list at
 * least `hours` (a qualified match of a published profile, on an active, open job seen in
 * the last 7 days, belonging to the scope while the profile's switch for it is on, with no
 * decision, decided at or before `at − hours`; the list of `match_details` and the web page;
 * a post role counts unless it is Email pending or has a live rescue, of itself or of its
 * post; only a match the profile sees, as `match_details` hides the rest) and none of the
 * scope's activity signals falls in `(at − hours, at]`:
 * - a decision of any status (from the app, email or a webhook's feedback) or a review
 *   choice, for every scope its job belongs to (a Junk post, `kind = 'post'`, belongs to
 *   `posts` here);
 * - a published profile's switch turn-on, for that switch's scope;
 * - a published profile's `publishedAt`, for all three;
 * - a resume of the scope (`search_resumes`; the profile trigger writes all three on an edit).
 * Job views and bare webhook callbacks are not signals (2026-12-01). A waiting match implies
 * a published profile.
 *
 * `posts` follows Gmail (`gmailStatesCte`, defined here too): while Gmail is `sending` the
 * scope is never paused; with Gmail `expired` it pauses on the signals alone, with no waiting
 * match needed; otherwise (`paused`, `none`) the waiting rule applies, as for the others.
 */
export function pausedScopesCte(raw: Raw, at: Date, hours: number): Cte {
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
  ), ${gmailStatesCte(raw, at)}, paused_scopes AS (
    SELECT u.id AS "userId", s.scope
      FROM public.users u
      CROSS JOIN search_scopes s
      CROSS JOIN (SELECT ${t}::timestamptz AS "at",
                         ${t}::timestamptz - make_interval(hours => ${hours}::int) AS "since") w
     WHERE NOT EXISTS (
             SELECT 1 FROM scope_signals sg
              WHERE sg."userId" = u.id AND sg.scope = s.scope
                AND sg."at" > w."since" AND sg."at" <= w."at")
       -- Posts follow Gmail: sending never pauses, expired needs no waiting match.
       AND NOT (s.scope = 'posts' AND EXISTS (
             SELECT 1 FROM gmail_states g WHERE g."userId" = u.id AND g.gmail = 'sending'))
       AND ((s.scope = 'posts' AND EXISTS (
             SELECT 1 FROM gmail_states g WHERE g."userId" = u.id AND g.gmail = 'expired'))
        -- The waiting rule.
        OR EXISTS (
             SELECT 1 FROM public.job_matches m
               JOIN public.profiles p ON p.id = m."profileId" AND p.state = 'published'
               JOIN public.normalized_jobs j ON j.id = m."jobId"
               LEFT JOIN public.job_facts f ON f."jobId" = m."jobId"
              WHERE m."userId" = u.id
                AND m.outcome = 'qualified'
                -- Listings and post roles both wait in the user's lists. A post role
                -- that is Email pending waits on slice 05's sending, not on the user,
                -- and a live rescue (of the role, or of its post from Junk) is the user's
                -- own act, not a waiting match.
                AND j.kind IN ('job', 'post_role')
                AND NOT (j.kind = 'post_role'
                         AND (public.post_email_pending(m."userId", m."jobId")
                              OR EXISTS (SELECT 1 FROM public.post_rescues r
                                          WHERE r."userId" = m."userId"
                                            AND r."jobId" IN (j.id, j."parentJobId")
                                            AND r."undoneAt" IS NULL)))
                AND m."decidedAt" <= w."since"
                AND j.status = 'active'
                AND j."lastSeenAt" >= w."at" - interval '7 days'
                -- match_details' "closed", with the expiry judged at the tick.
                AND NOT (j.closed OR COALESCE(f.closed, false)
                         OR (j."expiresAt" IS NOT NULL AND j."expiresAt" <= w."at"))
                AND NOT EXISTS (
                  SELECT 1 FROM public.job_decisions d
                   WHERE d."userId" = m."userId" AND d."jobId" = m."jobId")
                -- match_details' seen filter: a match the profile doesn't see (its channels'
                -- switches are off, e.g. a posts-off profile's post roles) is not in the list.
                AND public.profile_sees_job(m."profileId", m."jobId")
                -- The match is in this scope, and the profile's switch for it is on.
                AND (CASE s.scope WHEN 'board' THEN p."boardSearch"
                                  WHEN 'indeed' THEN p."indeedSearch"
                                  ELSE p."postSearch" END)
                AND public.job_switch_first_seen(m."jobId", s.scope) IS NOT NULL)))`.returnsRow(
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
