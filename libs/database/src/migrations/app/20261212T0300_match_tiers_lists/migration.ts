#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/aaa11b24a3a8c137e6f06f355340d0fe3eef9bf8d51f8301b0117f5f9c4c7bfc/contract';
import endContract from '../../snapshots/aaa11b24a3a8c137e6f06f355340d0fe3eef9bf8d51f8301b0117f5f9c4c7bfc/contract.json' with { type: 'json' };
import startContract from '../../snapshots/aaa11b24a3a8c137e6f06f355340d0fe3eef9bf8d51f8301b0117f5f9c4c7bfc/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariants in
// ../refs/db.json decide whether it runs on a fresh database. Advancing the `db` ref writes
// `invariants: []`; re-add every earlier invariant and these.
//
// Remote location tiers (spec 2026-12-11-remote-location-tiers-design), the Matches lists and the
// send fit:
// - match_list_keys (20261204T1716_paged_lists): returns `tier` (on the matches list the lowest
//   job_matches."locationTier" over the user's qualified rows, no tier 9; 9 on every other list)
//   and `tierReason` (that row's location check reason, the card's label).
// - match_list_rows, match_list_filtered, match_list_page (20261210T0900_held_list): carry both;
//   the page orders by tier, then k1 DESC, k2 DESC, jobId, and takes a trailing p_after_tier.
// - email_send_fit (20261205T0025_post_send_fit): the location check must pass at tier 1 or 2.

const matchListKeys = String.raw`DROP FUNCTION IF EXISTS public.match_list_keys(text, text, uuid);
CREATE FUNCTION public.match_list_keys(p_scope text, p_list text, p_profile_id uuid)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "postedAt" timestamp with time zone, "firstSeenAt" timestamp with time zone, "lastSeenAt" timestamp with time zone, "profileIds" uuid[], channels text[], "rescueOrigin" text, tier smallint, "tierReason" text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH want AS (
  -- The list's effective outcome; null (no match rows) for Junk and for an unknown list.
  -- Disqualified is a posts list only.
  SELECT CASE WHEN p_scope IN ('board', 'indeed', 'posts') THEN
           CASE p_list
             WHEN 'matches' THEN 'qualified'
             WHEN 'review' THEN 'review'
             WHEN 'disqualified' THEN CASE WHEN p_scope = 'posts' THEN 'rejected' END
           END
         END AS outcome
),
-- Posts only: the user's rescues (post_rescue_list leaves out blocked authors').
rescues AS MATERIALIZED (
  SELECT r."jobId", r.origin, r."profileIds", r."decisionStatus", r."coveredJobIds"
    FROM public.post_rescue_list() r
   WHERE p_scope = 'posts'
),
-- Hidden from every other posts list: every rescued job, and every role a live Junk rescue
-- covers (buildPostLists' "rescued").
hidden AS MATERIALIZED (
  SELECT h."jobId" FROM rescues h
  UNION
  SELECT c.id FROM rescues h CROSS JOIN LATERAL unnest(h."coveredJobIds") c(id)
),
-- The caller's match rows on published profiles with the list's effective outcome, as
-- match_details reads them; on posts Matches also every row of a rescued job (its grouped
-- match job lends the rescue its posted time and profiles).
mrows AS MATERIALIZED (
  SELECT m."jobId", m."profileId", m."decidedAt", COALESCE(d.choice, m.outcome) AS outcome,
         m."locationTier",
         -- The location check's reason (its tier label), for the Matches card.
         CASE WHEN p_list = 'matches' AND jsonb_typeof(m.checks) = 'array' THEN
           (SELECT x ->> 'reason' FROM jsonb_array_elements(m.checks) x WHERE x ->> 'rule' = 'location' LIMIT 1)
         END AS "tierReason"
    FROM public.job_matches m
    JOIN public.profiles pr ON pr.id = m."profileId"
    JOIN public.normalized_jobs j ON j.id = m."jobId"
    CROSS JOIN want w
    -- match_details' applicable review choice.
    LEFT JOIN LATERAL (
      SELECT r.choice
        FROM (SELECT r.choice, r.rule, r.field, r."createdAt", r."profileVersion"
                FROM public.match_reviews r
               WHERE r."matchId" = m.id AND r."userId" = m."userId"
               ORDER BY r."createdAt" DESC, r.id DESC
               LIMIT 1) r
       WHERE m.outcome = 'review' AND r.rule = m."reviewRule" AND r.field = m."reviewField"
         AND r."createdAt" >= m."decidedAt"
         AND r."profileVersion" = m."profileVersion") d ON true
   WHERE m."userId" = (SELECT auth.uid())
     AND pr.state = 'published'
     AND j.status = 'active'
     AND j."lastSeenAt" >= now() - interval '7 days'
     AND j.kind = CASE WHEN p_scope = 'posts' THEN 'post_role' ELSE 'job' END
     AND ((m.outcome = w.outcome OR (m.outcome = 'review' AND w.outcome IN ('qualified', 'rejected')))
          OR (p_list = 'matches' AND m."jobId" IN (SELECT x."jobId" FROM rescues x)))
     AND (COALESCE(d.choice, m.outcome) = w.outcome
          OR (p_list = 'matches' AND m."jobId" IN (SELECT x."jobId" FROM rescues x)))
     -- match_details' channel switches (p_seen_only).
     AND COALESCE(
           (pr."postSearch" AND j.kind = 'post_role')
           OR (pr."boardSearch" AND EXISTS (
                 SELECT 1 FROM public.normalized_job_sources s
                   JOIN public.raw_items ri ON ri.id = s."rawItemId"
                  WHERE s."jobId" = j.id
                    AND ri.channel::text IN ('LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY')))
           OR (pr."indeedSearch" AND EXISTS (
                 SELECT 1 FROM public.normalized_job_sources s
                   JOIN public.raw_items ri ON ri.id = s."rawItemId"
                  WHERE s."jobId" = j.id AND ri.channel::text = 'INDEED')), false)
),
-- One per job (groupByJob): the list's profiles and newest decision, and the profiles of the
-- first list holding the job, qualified, else review, else rejected (buildPostLists' byJob).
grouped AS (
  SELECT r."jobId",
         array_agg(DISTINCT r."profileId" ORDER BY r."profileId") FILTER (WHERE r.outcome = w.outcome) AS listed,
         max(r."decidedAt") FILTER (WHERE r.outcome = w.outcome) AS "decidedAt",
         -- The best (lowest) location tier over the job's qualified rows, and that row's reason.
         min(r."locationTier") FILTER (WHERE r.outcome = 'qualified') AS tier,
         (array_agg(r."tierReason" ORDER BY r."locationTier", r."profileId")
            FILTER (WHERE r.outcome = 'qualified' AND r."locationTier" IS NOT NULL))[1] AS "tierReason",
         COALESCE(
           array_agg(DISTINCT r."profileId" ORDER BY r."profileId") FILTER (WHERE r.outcome = 'qualified'),
           array_agg(DISTINCT r."profileId" ORDER BY r."profileId") FILTER (WHERE r.outcome = 'review'),
           array_agg(DISTINCT r."profileId" ORDER BY r."profileId") FILTER (WHERE r.outcome = 'rejected')) AS "byJob"
    FROM mrows r
    CROSS JOIN want w
   GROUP BY r."jobId"
),
-- Open jobs only: match_details' closed expression.
open_jobs AS MATERIALIZED (
  SELECT g."jobId", g.listed, g."decidedAt", g."byJob", g.tier, g."tierReason",
         public.effective_posted_at(j."postedAt", j."publishedAt", j."firstSeenAt") AS posted,
         j."firstSeenAt", j."lastSeenAt",
         ARRAY(SELECT DISTINCT ri.channel::text
                 FROM public.normalized_job_sources s
                 JOIN public.raw_items ri ON ri.id = s."rawItemId"
                WHERE s."jobId" = g."jobId"
                ORDER BY 1) AS channels
    FROM grouped g
    JOIN public.normalized_jobs j ON j.id = g."jobId"
    LEFT JOIN public.job_facts f ON f."jobId" = g."jobId"
   WHERE NOT (j.closed OR COALESCE(f.closed, false) OR (j."expiresAt" IS NOT NULL AND j."expiresAt" <= now()))
),
listed AS (
  SELECT o."jobId",
         -- Disqualified: the job's newest decision first, then its posted time.
         CASE WHEN w.outcome = 'rejected' THEN o."decidedAt" ELSE o.posted END AS k1,
         o.posted AS k2, o.posted AS "postedAt", o."firstSeenAt", o."lastSeenAt",
         o.listed AS "profileIds", o.channels, NULL::text AS "rescueOrigin",
         -- Matches sort by tier first (no tier: 9, last); every other list has none.
         (CASE WHEN p_list = 'matches' THEN COALESCE(o.tier, 9) ELSE 9 END)::smallint AS tier,
         CASE WHEN p_list = 'matches' THEN o."tierReason" END AS "tierReason"
    FROM open_jobs o
    CROSS JOIN want w
    LEFT JOIN public.job_decisions jd ON jd."jobId" = o."jobId" AND jd."userId" = (SELECT auth.uid())
   WHERE o.listed IS NOT NULL
     -- inScope: a job belongs to every tab one of its channels maps to.
     AND CASE p_scope
           WHEN 'board' THEN o.channels && ARRAY['LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY', 'GREEN_HOUSE', 'ASHBY']
           WHEN 'indeed' THEN 'INDEED' = ANY (o.channels)
           ELSE true
         END
     AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h."jobId" = o."jobId")
     -- Undecided on Matches and Review (match_details' decisionStatus); Disqualified keeps
     -- decided jobs.
     AND CASE WHEN w.outcome = 'rejected' THEN true
              ELSE COALESCE(jd.status, public.group_decision_status((SELECT auth.uid()), o."jobId")) IS NULL
         END
),
-- Posts Matches: every live (undecided, uncovered) rescue, whatever its age. Its posted time
-- and profiles are its grouped match job's when it has one (rescueItems, buildPostLists),
-- else its own postedAt or firstSeenAt and the rescue's profiles.
rescued AS (
  SELECT r."jobId",
         public.effective_posted_at(j."postedAt", CASE WHEN o."jobId" IS NOT NULL THEN j."publishedAt" END, j."firstSeenAt") AS posted,
         j."firstSeenAt", j."lastSeenAt",
         ARRAY(SELECT DISTINCT p.id
                 FROM unnest(COALESCE(o."byJob", '{}'::uuid[]) || COALESCE(r."profileIds", '{}'::uuid[])) p(id)
                ORDER BY 1) AS "profileIds",
         ARRAY(SELECT DISTINCT ri.channel::text
                 FROM public.normalized_job_sources s
                 JOIN public.raw_items ri ON ri.id = s."rawItemId"
                WHERE s."jobId" = r."jobId"
                ORDER BY 1) AS channels,
         r.origin,
         COALESCE(o.tier, 9)::smallint AS tier, o."tierReason"
    FROM rescues r
    JOIN public.normalized_jobs j ON j.id = r."jobId"
    LEFT JOIN open_jobs o ON o."jobId" = r."jobId"
   WHERE p_list = 'matches'
     AND r."decisionStatus" IS NULL
     AND NOT EXISTS (SELECT 1 FROM rescues c CROSS JOIN LATERAL unnest(c."coveredJobIds") x(id)
                      WHERE x.id = r."jobId")
),
-- Posts Junk: post_junk_rows (one row per job, over its own 7-day firstSeenAt), less the
-- hidden jobs; sorted by firstSeenAt.
junk AS (
  SELECT jr."jobId", jr."firstSeenAt" AS k1, jr."firstSeenAt" AS k2,
         COALESCE(jr."postedAt", jr."firstSeenAt") AS "postedAt", jr."firstSeenAt", j."lastSeenAt",
         jr."profileIds",
         ARRAY(SELECT DISTINCT ri.channel::text
                 FROM public.normalized_job_sources s
                 JOIN public.raw_items ri ON ri.id = s."rawItemId"
                WHERE s."jobId" = jr."jobId"
                ORDER BY 1) AS channels,
         NULL::text AS "rescueOrigin", 9::smallint AS tier, NULL::text AS "tierReason"
    FROM public.post_junk_rows((SELECT auth.uid()), now() - interval '7 days') jr
    JOIN public.normalized_jobs j ON j.id = jr."jobId"
   WHERE p_scope = 'posts' AND p_list = 'junk'
     AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h."jobId" = jr."jobId")
)
SELECT x."jobId", x.k1, x.k2, x."postedAt", x."firstSeenAt", x."lastSeenAt", x."profileIds", x.channels, x."rescueOrigin", x.tier, x."tierReason"
  FROM (
    SELECT l."jobId", l.k1, l.k2, l."postedAt", l."firstSeenAt", l."lastSeenAt", l."profileIds", l.channels, l."rescueOrigin", l.tier, l."tierReason"
      FROM listed l
    UNION ALL
    SELECT r."jobId", r.posted, r.posted, r.posted, r."firstSeenAt", r."lastSeenAt", r."profileIds", r.channels, r.origin, r.tier, r."tierReason"
      FROM rescued r
    UNION ALL
    SELECT k."jobId", k.k1, k.k2, k."postedAt", k."firstSeenAt", k."lastSeenAt", k."profileIds", k.channels, k."rescueOrigin", k.tier, k."tierReason"
      FROM junk k) x
 -- A profile keeps the jobs one of whose rows (or rescue or junk profiles) is that profile's.
 WHERE p_profile_id IS NULL OR p_profile_id = ANY (x."profileIds")
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_keys(text, text, uuid) FROM PUBLIC, anon, authenticated;`;

const liveHand = (job: string) => String.raw`EXISTS (
         SELECT 1 FROM public.email_sends e
          WHERE e."userId" = (SELECT auth.uid()) AND e."jobId" = ${job}
            AND e.source = 'hand' AND e.status IN ('pending', 'sending'))`;

// The posts Matches keys are placed once per call, shared by every list a call asks for.
const matchListRows = String.raw`DROP FUNCTION IF EXISTS public.match_list_rows(text, text[], uuid, text);
CREATE FUNCTION public.match_list_rows(p_scope text, p_lists text[], p_profile_id uuid, p_source text)
 RETURNS TABLE(list text, "jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "in24h" boolean, "rescueOrigin" text, channels text[], "profileIds" uuid[], "blockedAddress" boolean, tier smallint, "tierReason" text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH placed AS MATERIALIZED (
  -- Posts: every Matches key, placed once on Matches, Held or Disqualified (post_list_place).
  SELECT m."jobId", m.k1, m.k2, m."postedAt", m."rescueOrigin", m.channels, m."profileIds",
         m.tier, m."tierReason",
         public.post_list_place((SELECT auth.uid()), m."jobId", m."rescueOrigin" IS NOT NULL) AS place
    FROM public.match_list_keys('posts', 'matches', p_profile_id) m
   WHERE p_scope = 'posts' AND p_lists && ARRAY['matches', 'held', 'disqualified']
),
own AS MATERIALIZED (
  -- Every other list's own keys (posts Matches and Held come from placed only).
  SELECT l.list, k."jobId", k.k1, k.k2,
         CASE WHEN l.list = 'junk' THEN k."firstSeenAt" ELSE k."postedAt" END AS t,
         k."rescueOrigin", k.channels, k."profileIds", k.tier, k."tierReason"
    FROM (SELECT DISTINCT u.list FROM unnest(p_lists) u(list)) l
   CROSS JOIN LATERAL public.match_list_keys(p_scope, l.list, p_profile_id) k
   WHERE NOT (p_scope = 'posts' AND l.list IN ('matches', 'held'))
),
x AS (
  SELECT o.list, o."jobId", o.k1, o.k2, o.t, o."rescueOrigin", o.channels, o."profileIds",
         false AS "blockedAddress", o.tier, o."tierReason"
    FROM own o
   -- A post role whose hand email is pending or sending is never on Review.
   WHERE NOT (p_scope = 'posts' AND o.list = 'review' AND ${liveHand('o."jobId"')})
  UNION ALL
  -- Matches keeps its keys; Held and Disqualified sort by posted time (no decision time).
  SELECT pl.place, pl."jobId",
         CASE WHEN pl.place = 'matches' THEN pl.k1 ELSE pl."postedAt" END,
         CASE WHEN pl.place = 'matches' THEN pl.k2 ELSE pl."postedAt" END,
         pl."postedAt", pl."rescueOrigin", pl.channels, pl."profileIds",
         pl.place = 'disqualified',
         -- Only Matches sorts by tier.
         (CASE WHEN pl.place = 'matches' THEN pl.tier ELSE 9 END)::smallint,
         CASE WHEN pl.place = 'matches' THEN pl."tierReason" END
    FROM placed pl
   WHERE pl.place = ANY (p_lists)
     -- A job already on Disqualified by a rejected row shows once.
     AND NOT (pl.place = 'disqualified' AND EXISTS (
           SELECT 1 FROM own o WHERE o.list = 'disqualified' AND o."jobId" = pl."jobId"))
)
SELECT x.list, x."jobId", x.k1, x.k2, x.t >= now() - interval '24 hours',
       x."rescueOrigin", x.channels, x."profileIds", x."blockedAddress", x.tier, x."tierReason"
  FROM x
 WHERE p_source IS NULL OR EXISTS (
         SELECT 1 FROM unnest(x.channels) c(channel)
          WHERE CASE WHEN c.channel IN ('LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY')
                     THEN 'LINKEDIN_JOB_BOARD' ELSE c.channel END = p_source)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_rows(text, text[], uuid, text) FROM PUBLIC, anon, authenticated;`;

const matchListFiltered = String.raw`DROP FUNCTION IF EXISTS public.match_list_filtered(text, text, uuid, text);
CREATE FUNCTION public.match_list_filtered(p_scope text, p_list text, p_profile_id uuid, p_source text)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "in24h" boolean, "rescueOrigin" text, channels text[], "profileIds" uuid[], "blockedAddress" boolean, tier smallint, "tierReason" text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT r."jobId", r.k1, r.k2, r."in24h", r."rescueOrigin", r.channels, r."profileIds", r."blockedAddress", r.tier, r."tierReason"
  FROM public.match_list_rows(p_scope, ARRAY[p_list], p_profile_id, p_source) r
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_filtered(text, text, uuid, text) FROM PUBLIC, anon, authenticated;`;

const matchListPage = String.raw`DROP FUNCTION IF EXISTS public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer);
CREATE FUNCTION public.match_list_page(p_scope text, p_list text, p_window text, p_profile_id uuid DEFAULT NULL::uuid, p_source text DEFAULT NULL::text, p_after_k1 timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_k2 timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_job uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20, p_after_tier smallint DEFAULT NULL::smallint)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "rescueOrigin" text, "profileIds" uuid[], "blockedAddress" boolean, tier smallint, "tierReason" text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT k."jobId", k.k1, k.k2, k."rescueOrigin", k."profileIds", k."blockedAddress", k.tier, k."tierReason"
  FROM public.match_list_filtered(p_scope, p_list, p_profile_id, p_source) k
 WHERE p_window IN ('24h', '7d')
   AND (p_window = '7d' OR k."in24h")
   -- After the cursor, in (tier, k1 DESC, k2 DESC, jobId) order: a tie on the tier and both keys
   -- continues with the next job id. A cursor with no tier is a list's with none (9).
   AND (p_after_k1 IS NULL
        OR k.tier > COALESCE(p_after_tier, 9)
        OR (k.tier = COALESCE(p_after_tier, 9)
            AND ((k.k1, k.k2) < (p_after_k1, p_after_k2)
                 OR ((k.k1, k.k2) = (p_after_k1, p_after_k2) AND k."jobId" > p_after_job))))
 ORDER BY k.tier, k.k1 DESC, k.k2 DESC, k."jobId"
 LIMIT LEAST(COALESCE(p_limit, 20), 100)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer, smallint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer, smallint) TO authenticated;`;

const emailSendFit = String.raw`CREATE OR REPLACE FUNCTION public.email_send_fit(p_checks jsonb, p_reviewed_rule text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT CASE
           -- Automatic only on a pass at tier 1 or 2 (detail.tier): tier 3, an unknown, and a row
           -- decided before tiers (no tier) are sent by hand.
           WHEN p_reviewed_rule IS DISTINCT FROM 'location'
                AND ((c.location ->> 'outcome') = 'pass'
                     AND (c.location -> 'detail' ->> 'tier')::numeric IN (1, 2)) IS NOT TRUE THEN 'location_unconfirmed'
           WHEN p_reviewed_rule IS DISTINCT FROM 'stack'
                AND NOT (CASE
                           WHEN c.stack ->> 'outcome' = 'pass'
                                AND jsonb_typeof(c.stack -> 'detail' -> 'units') = 'array'
                                AND jsonb_array_length(c.stack -> 'detail' -> 'units') > 0
                           -- Every unit of the highest importance is covered (mastery not null).
                           THEN NOT EXISTS (
                             SELECT 1
                               FROM jsonb_array_elements(c.stack -> 'detail' -> 'units') u
                              WHERE (u ->> 'importance')::numeric = (
                                      SELECT max((v ->> 'importance')::numeric)
                                        FROM jsonb_array_elements(c.stack -> 'detail' -> 'units') v)
                                AND COALESCE(jsonb_typeof(u -> 'mastery'), 'null') = 'null')
                           ELSE false
                         END) THEN 'lead_stack_uncovered'
         END
    FROM (SELECT (SELECT x FROM jsonb_array_elements(a.checks) x
                   WHERE x ->> 'rule' = 'location' LIMIT 1) AS location,
                 (SELECT x FROM jsonb_array_elements(a.checks) x
                   WHERE x ->> 'rule' = 'stack' LIMIT 1) AS stack
            -- checks that are not an array: both checks are missing.
            FROM (SELECT CASE WHEN jsonb_typeof(p_checks) = 'array' THEN p_checks
                              ELSE '[]'::jsonb END AS checks) a) c;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_send_fit(jsonb, text) FROM PUBLIC, anon, authenticated;`;

const op = (invariantId: string, id: string, label: string, sqlText: string) =>
  rawSql({
    id,
    invariantId,
    label,
    operationClass: 'data',
    target: {
      id: 'postgres',
      details: { schema: 'public', objectType: 'table', name: 'job_matches' },
    },
    precheck: [],
    execute: [{ description: label, sql: sqlText }],
    postcheck: [],
  });

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;
  override get operations() {
    return [
      op(
        'match-tiers-keys',
        'functions.match_list_keys_tier',
        'match_list_keys: tier and tierReason',
        matchListKeys,
      ),
      op(
        'match-tiers-rows',
        'functions.match_list_rows_tier',
        'match_list_rows: carry tier and tierReason',
        matchListRows,
      ),
      op(
        'match-tiers-filtered',
        'functions.match_list_filtered_tier',
        'match_list_filtered: carry tier and tierReason',
        matchListFiltered,
      ),
      op(
        'match-tiers-page',
        'functions.match_list_page_tier',
        'match_list_page: order by tier, p_after_tier',
        matchListPage,
      ),
      op(
        'match-tiers-send-fit',
        'functions.email_send_fit_tier',
        'email_send_fit: a location pass at tier 1 or 2',
        emailSendFit,
      ),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
