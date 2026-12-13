#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/08095c8e991384c7e4f1c419bb6188515fca0b9d580a5bb5727e2caf1bc31f25/contract';
import startContract from '../../snapshots/08095c8e991384c7e4f1c419bb6188515fca0b9d580a5bb5727e2caf1bc31f25/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/c308242543f05660cea57485425317f7d1033b3ce78c0d44e9d571fb10ec7f9a/contract';
import endContract from '../../snapshots/c308242543f05660cea57485425317f7d1033b3ce78c0d44e9d571fb10ec7f9a/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// Stack matching PR 2 (spec 2026-12-12-stack-matching-design, decisions 17, 19, 21 and 22):
// job_matches."stackScore" goes and "stackMissing" (missing main and must units on a stack
// pass) comes. Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant
// and these. The column change comes first, then every function that read the old column or
// sorts by the new one:
// - match_list_keys, match_list_rows, match_list_filtered, match_list_page
//   (20261212T0300_match_tiers_lists): carry `missing` (on the matches list the fewest
//   "stackMissing" over the job's qualified rows at the chosen tier, null as 99; 99 on every
//   other list); the page orders by tier, missing, k1 DESC, k2 DESC, jobId and takes a trailing
//   p_after_missing.
// - email_send_fit (20261212T0300_match_tiers_lists): the stack test reads detail.mains: a pass
//   with every main covered (decision 22); a row decided before mains is held.
// - match_details (20261212T0300_match_tiers_lists): returns "stackMissing" in place of
//   "stackScore" (a new return type: dropped and created, grants as in 20261204T1716_paged_lists).
// - email_send_fit also needs detail.requiredCovered (a JSON number) above 0: a pass with no
//   main unit and no main or must unit covered is held; a detail without it reads as 0.
// - tech_tags: nestjs implies typescript (with 20261212T0449_stack_profile_skills's implies).

const matchListKeys = String.raw`DROP FUNCTION IF EXISTS public.match_list_keys(text, text, uuid);
CREATE FUNCTION public.match_list_keys(p_scope text, p_list text, p_profile_id uuid)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "postedAt" timestamp with time zone, "firstSeenAt" timestamp with time zone, "lastSeenAt" timestamp with time zone, "profileIds" uuid[], channels text[], "rescueOrigin" text, tier smallint, "tierReason" text, missing smallint)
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
         m."locationTier", m."stackMissing",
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
         -- The best (lowest) location tier over the job's qualified rows, and that row's reason;
         -- with a profile filter, over that profile's rows only.
         min(r."locationTier") FILTER (WHERE r.outcome = 'qualified'
                                         AND (p_profile_id IS NULL OR r."profileId" = p_profile_id)) AS tier,
         (array_agg(r."tierReason" ORDER BY r."locationTier", r."profileId")
            FILTER (WHERE r.outcome = 'qualified' AND r."locationTier" IS NOT NULL
                      AND (p_profile_id IS NULL OR r."profileId" = p_profile_id)))[1] AS "tierReason",
         -- The fewest missing technologies over the qualified rows at that tier (the lowest
         -- tier first, a row with no tier only when none has one); null when none has a count.
         (array_agg(r."stackMissing" ORDER BY r."locationTier" NULLS LAST, r."stackMissing" NULLS LAST)
            FILTER (WHERE r.outcome = 'qualified'
                      AND (p_profile_id IS NULL OR r."profileId" = p_profile_id)))[1] AS missing,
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
  SELECT g."jobId", g.listed, g."decidedAt", g."byJob", g.tier, g."tierReason", g.missing,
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
         CASE WHEN p_list = 'matches' THEN o."tierReason" END AS "tierReason",
         -- Then by fewest missing technologies (none known: 99, last); every other list has none.
         (CASE WHEN p_list = 'matches' THEN COALESCE(o.missing, 99) ELSE 99 END)::smallint AS missing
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
         COALESCE(o.tier, 9)::smallint AS tier, o."tierReason",
         COALESCE(o.missing, 99)::smallint AS missing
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
         NULL::text AS "rescueOrigin", 9::smallint AS tier, NULL::text AS "tierReason",
         99::smallint AS missing
    FROM public.post_junk_rows((SELECT auth.uid()), now() - interval '7 days') jr
    JOIN public.normalized_jobs j ON j.id = jr."jobId"
   WHERE p_scope = 'posts' AND p_list = 'junk'
     AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h."jobId" = jr."jobId")
)
SELECT x."jobId", x.k1, x.k2, x."postedAt", x."firstSeenAt", x."lastSeenAt", x."profileIds", x.channels, x."rescueOrigin", x.tier, x."tierReason", x.missing
  FROM (
    SELECT l."jobId", l.k1, l.k2, l."postedAt", l."firstSeenAt", l."lastSeenAt", l."profileIds", l.channels, l."rescueOrigin", l.tier, l."tierReason", l.missing
      FROM listed l
    UNION ALL
    SELECT r."jobId", r.posted, r.posted, r.posted, r."firstSeenAt", r."lastSeenAt", r."profileIds", r.channels, r.origin, r.tier, r."tierReason", r.missing
      FROM rescued r
    UNION ALL
    SELECT k."jobId", k.k1, k.k2, k."postedAt", k."firstSeenAt", k."lastSeenAt", k."profileIds", k.channels, k."rescueOrigin", k.tier, k."tierReason", k.missing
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
 RETURNS TABLE(list text, "jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "in24h" boolean, "rescueOrigin" text, channels text[], "profileIds" uuid[], "blockedAddress" boolean, tier smallint, "tierReason" text, missing smallint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH placed AS MATERIALIZED (
  -- Posts: every Matches key, placed once on Matches, Held or Disqualified (post_list_place).
  SELECT m."jobId", m.k1, m.k2, m."postedAt", m."rescueOrigin", m.channels, m."profileIds",
         m.tier, m."tierReason", m.missing,
         public.post_list_place((SELECT auth.uid()), m."jobId", m."rescueOrigin" IS NOT NULL) AS place
    FROM public.match_list_keys('posts', 'matches', p_profile_id) m
   WHERE p_scope = 'posts' AND p_lists && ARRAY['matches', 'held', 'disqualified']
),
own AS MATERIALIZED (
  -- Every other list's own keys (posts Matches and Held come from placed only).
  SELECT l.list, k."jobId", k.k1, k.k2,
         CASE WHEN l.list = 'junk' THEN k."firstSeenAt" ELSE k."postedAt" END AS t,
         k."rescueOrigin", k.channels, k."profileIds", k.tier, k."tierReason", k.missing
    FROM (SELECT DISTINCT u.list FROM unnest(p_lists) u(list)) l
   CROSS JOIN LATERAL public.match_list_keys(p_scope, l.list, p_profile_id) k
   WHERE NOT (p_scope = 'posts' AND l.list IN ('matches', 'held'))
),
x AS (
  SELECT o.list, o."jobId", o.k1, o.k2, o.t, o."rescueOrigin", o.channels, o."profileIds",
         false AS "blockedAddress", o.tier, o."tierReason", o.missing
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
         CASE WHEN pl.place = 'matches' THEN pl."tierReason" END,
         (CASE WHEN pl.place = 'matches' THEN pl.missing ELSE 99 END)::smallint
    FROM placed pl
   WHERE pl.place = ANY (p_lists)
     -- A job already on Disqualified by a rejected row shows once.
     AND NOT (pl.place = 'disqualified' AND EXISTS (
           SELECT 1 FROM own o WHERE o.list = 'disqualified' AND o."jobId" = pl."jobId"))
)
SELECT x.list, x."jobId", x.k1, x.k2, x.t >= now() - interval '24 hours',
       x."rescueOrigin", x.channels, x."profileIds", x."blockedAddress", x.tier, x."tierReason", x.missing
  FROM x
 WHERE p_source IS NULL OR EXISTS (
         SELECT 1 FROM unnest(x.channels) c(channel)
          WHERE CASE WHEN c.channel IN ('LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY')
                     THEN 'LINKEDIN_JOB_BOARD' ELSE c.channel END = p_source)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_rows(text, text[], uuid, text) FROM PUBLIC, anon, authenticated;`;

const matchListFiltered = String.raw`DROP FUNCTION IF EXISTS public.match_list_filtered(text, text, uuid, text);
CREATE FUNCTION public.match_list_filtered(p_scope text, p_list text, p_profile_id uuid, p_source text)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "in24h" boolean, "rescueOrigin" text, channels text[], "profileIds" uuid[], "blockedAddress" boolean, tier smallint, "tierReason" text, missing smallint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT r."jobId", r.k1, r.k2, r."in24h", r."rescueOrigin", r.channels, r."profileIds", r."blockedAddress", r.tier, r."tierReason", r.missing
  FROM public.match_list_rows(p_scope, ARRAY[p_list], p_profile_id, p_source) r
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_filtered(text, text, uuid, text) FROM PUBLIC, anon, authenticated;`;

const matchListPage = String.raw`DROP FUNCTION IF EXISTS public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer, smallint);
CREATE FUNCTION public.match_list_page(p_scope text, p_list text, p_window text, p_profile_id uuid DEFAULT NULL::uuid, p_source text DEFAULT NULL::text, p_after_k1 timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_k2 timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_job uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20, p_after_tier smallint DEFAULT NULL::smallint, p_after_missing smallint DEFAULT NULL::smallint)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "rescueOrigin" text, "profileIds" uuid[], "blockedAddress" boolean, tier smallint, "tierReason" text, missing smallint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT k."jobId", k.k1, k.k2, k."rescueOrigin", k."profileIds", k."blockedAddress", k.tier, k."tierReason", k.missing
  FROM public.match_list_filtered(p_scope, p_list, p_profile_id, p_source) k
 WHERE p_window IN ('24h', '7d')
   AND (p_window = '7d' OR k."in24h")
   -- After the cursor, in (tier, missing, k1 DESC, k2 DESC, jobId) order: a tie on the tier, the
   -- missing count and both keys continues with the next job id. A cursor with no tier or no
   -- missing count is a list's with none (9, 99).
   AND (p_after_k1 IS NULL
        OR (k.tier, k.missing) > (COALESCE(p_after_tier, 9), COALESCE(p_after_missing, 99))
        OR ((k.tier, k.missing) = (COALESCE(p_after_tier, 9), COALESCE(p_after_missing, 99))
            AND ((k.k1, k.k2) < (p_after_k1, p_after_k2)
                 OR ((k.k1, k.k2) = (p_after_k1, p_after_k2) AND k."jobId" > p_after_job))))
 ORDER BY k.tier, k.missing, k.k1 DESC, k.k2 DESC, k."jobId"
 LIMIT LEAST(COALESCE(p_limit, 20), 100)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer, smallint, smallint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer, smallint, smallint) TO authenticated;`;

const matchDetails = String.raw`DROP FUNCTION IF EXISTS public.match_details(uuid, text, timestamptz, uuid, boolean, text, boolean, uuid[]);
CREATE FUNCTION public.match_details(p_profile_id uuid DEFAULT NULL::uuid, p_outcome text DEFAULT 'qualified'::text, p_since timestamp with time zone DEFAULT NULL::timestamp with time zone, p_job_id uuid DEFAULT NULL::uuid, p_details boolean DEFAULT true, p_kind text DEFAULT 'job'::text, p_seen_only boolean DEFAULT true, p_job_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE("matchId" uuid, "profileId" uuid, "jobId" uuid, outcome text, unverified boolean, "stackMissing" smallint, checks jsonb, "decidedAt" timestamp with time zone, kind text, title text, "companyName" text, "companyUrl" text, location text, "salaryText" text, "salaryMin" integer, "salaryMax" integer, "salaryCurrency" text, "salaryPeriod" text, "publishedAt" text, "postedAt" timestamp with time zone, "firstSeenAt" timestamp with time zone, "lastSeenAt" timestamp with time zone, closed boolean, "postingUrl" text, "applyUrl" text, "posterName" text, "posterProfileUrl" text, "posterType" text, "descriptionText" text, channels text[], "viewedAt" timestamp with time zone, facts jsonb, conflicts jsonb, "reviewRule" text, "reviewField" text, "reviewChoice" text, "extractionId" uuid, "decisionStatus" text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH l AS MATERIALIZED (
  SELECT
    (SELECT COALESCE(jsonb_object_agg(t.code, t.label), '{}'::jsonb) FROM public.role_kinds t) AS role_kinds,
    (SELECT COALESCE(jsonb_object_agg(t.code, t.label), '{}'::jsonb) FROM public.seniorities t) AS seniorities,
    (SELECT COALESCE(jsonb_object_agg(t.code, t.label), '{}'::jsonb) FROM public.arrangements t) AS arrangements,
    (SELECT COALESCE(jsonb_object_agg(t.code, t.label), '{}'::jsonb) FROM public.contract_types t) AS contract_types,
    (SELECT COALESCE(jsonb_object_agg(t.code, t.label), '{}'::jsonb) FROM public.engagements t) AS engagements,
    (SELECT COALESCE(jsonb_object_agg(t.code, t.label), '{}'::jsonb) FROM public.tech_tags t) AS tech_tags,
    (SELECT COALESCE(jsonb_object_agg(t.code, t.label), '{}'::jsonb) FROM public.regions t) AS regions,
    (SELECT COALESCE(jsonb_object_agg(t.code, t.label), '{}'::jsonb) FROM public.countries t) AS countries
)
SELECT
  m.id, m."profileId", m."jobId", m.outcome,
  -- A review row the user moved to Matches rests on an unsure check.
  m.unverified OR COALESCE(d.choice = 'qualified', false), m."stackMissing",
  CASE WHEN p_details THEN m.checks END, m."decidedAt",
  j.kind, j.title, j."companyName", j."companyUrl", j.location,
  j."salaryText", j."salaryMin", j."salaryMax", j."salaryCurrency", j."salaryPeriod",
  j."publishedAt", j."postedAt", j."firstSeenAt", j."lastSeenAt",
  -- Closed by its sources, by its combined facts, or by a LinkedIn listing past its expiry.
  j.closed OR COALESCE(f.closed, false) OR (j."expiresAt" IS NOT NULL AND j."expiresAt" <= now()),
  j."postingUrl", j."applyUrl", j."posterName", j."posterProfileUrl", j."posterType",
  CASE WHEN p_details THEN j."descriptionText" END,
  ch.channels,
  v."viewedAt",
  -- The job's combined facts; null when it has none yet.
  CASE WHEN f."jobId" IS NULL THEN NULL
       WHEN p_details THEN jsonb_build_object(
  'position', CASE WHEN jsonb_typeof(x."position"->'value') <> 'null' THEN jsonb_build_object(
      'roleKind', jsonb_build_object(
        'code', x."position"->'value'->'roleKind',
        'label', l.role_kinds ->> (x."position"->'value'->>'roleKind')),
      'title', x."position"->'value'->'title',
      'source', x."position"->>'source',
      'quote', NULLIF(x."position"->>'quote', '')) END,
  'seniority', CASE WHEN jsonb_typeof(x."seniority"->'value') <> 'null' THEN jsonb_build_object(
      'code', x."seniority"->'value',
      'label', l.seniorities ->> (x."seniority"->>'value'),
      'source', x."seniority"->>'source',
      'quote', NULLIF(x."seniority"->>'quote', '')) END,
  'yearsRequired', CASE WHEN jsonb_typeof(x."yearsRequired"->'value') <> 'null' THEN jsonb_build_object(
      'min', x."yearsRequired"->'value'->'min',
      'max', x."yearsRequired"->'value'->'max',
      'source', x."yearsRequired"->>'source',
      'quote', NULLIF(x."yearsRequired"->>'quote', '')) END,
  'arrangement', CASE WHEN jsonb_typeof(x."arrangement"->'value') <> 'null' THEN jsonb_build_object(
      'code', x."arrangement"->'value',
      'label', l.arrangements ->> (x."arrangement"->>'value'),
      'source', x."arrangement"->>'source',
      'quote', NULLIF(x."arrangement"->>'quote', '')) END,
  'openings', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'arrangements', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'code', a.code,
          'label', l.arrangements ->> (a.code)
        ) ORDER BY a.ord), '[]'::jsonb)
        FROM jsonb_array_elements_text(o.opening->'arrangements') WITH ORDINALITY a(code, ord)),
      'places', (
        SELECT COALESCE(jsonb_agg(CASE p.place->>'kind'
          WHEN 'worldwide' THEN jsonb_build_object('kind', 'worldwide')
          WHEN 'region' THEN jsonb_build_object(
            'kind', 'region',
            'code', p.place->'code',
            'label', l.regions ->> (p.place->>'code'))
          WHEN 'country' THEN jsonb_build_object(
            'kind', 'country',
            'code', p.place->'code',
            'label', l.countries ->> (p.place->>'code'))
          WHEN 'city' THEN jsonb_build_object(
            'kind', 'city',
            'name', p.place->'name',
            'countryCode', p.place->'countryCode',
            'cityId', p.place->'cityId')
        END ORDER BY p.ord), '[]'::jsonb)
        FROM jsonb_array_elements(o.opening->'places') WITH ORDINALITY p(place, ord)),
      'placeStrictness', o.opening->'placeStrictness',
      -- Who can be hired remotely (facts version 11): its kind, its places labelled as the
      -- office places are, and its quote. Null on facts built before scopes.
      'scope', CASE WHEN jsonb_typeof(o.opening->'scope') = 'object' THEN jsonb_build_object(
        'kind', o.opening->'scope'->'kind',
        'places', (
          SELECT COALESCE(jsonb_agg(CASE sp.place->>'kind'
            WHEN 'worldwide' THEN jsonb_build_object('kind', 'worldwide')
            WHEN 'region' THEN jsonb_build_object(
              'kind', 'region',
              'code', sp.place->'code',
              'label', l.regions ->> (sp.place->>'code'))
            WHEN 'country' THEN jsonb_build_object(
              'kind', 'country',
              'code', sp.place->'code',
              'label', l.countries ->> (sp.place->>'code'))
            WHEN 'city' THEN jsonb_build_object(
              'kind', 'city',
              'name', sp.place->'name',
              'countryCode', sp.place->'countryCode',
              'cityId', sp.place->'cityId')
          END ORDER BY sp.ord), '[]'::jsonb)
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.opening->'scope'->'places') = 'array'
                                         THEN o.opening->'scope'->'places' ELSE '[]'::jsonb END)
               WITH ORDINALITY sp(place, ord)),
        'quote', NULLIF(o.opening->'scope'->>'quote', '')) END,
      'timezones', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'fromUtc', z.tz->'fromUtc',
          'toUtc', z.tz->'toUtc',
          'label', z.tz->'label'
        ) ORDER BY z.ord), '[]'::jsonb)
        FROM jsonb_array_elements(o.opening->'timezones') WITH ORDINALITY z(tz, ord)),
      'arrangementSource', o.opening->'arrangementSource',
      'placesSource', o.opening->'placesSource',
      'scopeSource', o.opening->'scopeSource',
      'quote', NULLIF(o.opening->>'quote', '')
    ) ORDER BY o.ord), '[]'::jsonb)
    FROM jsonb_array_elements(x."openings") WITH ORDINALITY o(opening, ord)),
  'contractType', CASE WHEN jsonb_typeof(x."contractType"->'value') <> 'null' THEN jsonb_build_object(
      'code', x."contractType"->'value',
      'label', l.contract_types ->> (x."contractType"->>'value'),
      'source', x."contractType"->>'source',
      'quote', NULLIF(x."contractType"->>'quote', '')) END,
  'engagement', CASE WHEN jsonb_typeof(x."engagement"->'value') <> 'null' THEN jsonb_build_object(
      'code', x."engagement"->'value',
      'label', l.engagements ->> (x."engagement"->>'value'),
      'source', x."engagement"->>'source',
      'quote', NULLIF(x."engagement"->>'quote', '')) END,
  'contractMonths', CASE WHEN jsonb_typeof(x."contractMonths"->'value') <> 'null' THEN jsonb_build_object(
      'months', x."contractMonths"->'value',
      'source', x."contractMonths"->>'source',
      'quote', NULLIF(x."contractMonths"->>'quote', '')) END,
  'salary', CASE WHEN jsonb_typeof(x."salary"->'value') <> 'null' THEN jsonb_build_object(
      'min', x."salary"->'value'->'min',
      'max', x."salary"->'value'->'max',
      'currency', x."salary"->'value'->'currency',
      'period', x."salary"->'value'->'period',
      'source', x."salary"->>'source',
      'quote', NULLIF(x."salary"->>'quote', '')) END,
  'techStack', CASE WHEN jsonb_typeof(x."techStack"->'value') <> 'null' THEN jsonb_build_object(
      'requirements', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'technology', jsonb_build_object(
            'code', r.req->'technology'->'code',
            -- An extracted technology with no (or no known) code shows its text.
            'label', COALESCE(
              l.tech_tags ->> (r.req->'technology'->>'code'),
              r.req->'technology'->>'text'),
            'text', r.req->'technology'->'text'),
          'kind', r.req->'kind',
          'importance', r.req->'importance',
          'domain', r.req->'domain',
          'years', CASE WHEN jsonb_typeof(r.req->'years') = 'object' THEN jsonb_build_object(
              'min', r.req->'years'->'min',
              'max', r.req->'years'->'max') END,
          'group', r.req->'group',
          'quote', NULLIF(r.req->>'quote', '')
        ) ORDER BY r.ord), '[]'::jsonb)
        FROM jsonb_array_elements(x."techStack"->'value'->'requirements') WITH ORDINALITY r(req, ord)),
      'groups', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'id', g.grp->'id',
          'min', g.grp->'min'
        ) ORDER BY g.ord), '[]'::jsonb)
        FROM jsonb_array_elements(x."techStack"->'value'->'groups') WITH ORDINALITY g(grp, ord)),
      'source', x."techStack"->>'source',
      'quote', NULLIF(x."techStack"->>'quote', '')) END,
  'requiredLanguages', CASE WHEN jsonb_typeof(x."requiredLanguages"->'value') <> 'null' THEN jsonb_build_object(
      'languages', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'lang', lg.lang->'lang',
          'level', lg.lang->'level',
          'quote', NULLIF(lg.lang->>'quote', '')
        ) ORDER BY lg.ord), '[]'::jsonb)
        FROM jsonb_array_elements(x."requiredLanguages"->'value') WITH ORDINALITY lg(lang, ord)),
      'source', x."requiredLanguages"->>'source',
      'quote', NULLIF(x."requiredLanguages"->>'quote', '')) END,
  'workAuthorization', CASE WHEN jsonb_typeof(x."workAuthorization"->'value') <> 'null' THEN jsonb_build_object(
      'requirements', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'kind', w.req->'kind',
          'place', w.req->'place'
        ) ORDER BY w.ord), '[]'::jsonb)
        FROM jsonb_array_elements(x."workAuthorization"->'value'->'requirements') WITH ORDINALITY w(req, ord)),
      'sponsorship', x."workAuthorization"->'value'->'sponsorship',
      'source', x."workAuthorization"->>'source',
      'quote', NULLIF(x."workAuthorization"->>'quote', '')) END
)
       ELSE jsonb_build_object(
  'arrangement', CASE WHEN jsonb_typeof(x."arrangement"->'value') <> 'null' THEN jsonb_build_object(
      'code', x."arrangement"->'value',
      'label', l.arrangements ->> (x."arrangement"->>'value'),
      'source', x."arrangement"->>'source',
      'quote', NULLIF(x."arrangement"->>'quote', '')) END,
  'openings', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'arrangements', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'code', a.code,
          'label', l.arrangements ->> (a.code)
        ) ORDER BY a.ord), '[]'::jsonb)
        FROM jsonb_array_elements_text(o.opening->'arrangements') WITH ORDINALITY a(code, ord))
    ) ORDER BY o.ord), '[]'::jsonb)
    FROM jsonb_array_elements(x."openings") WITH ORDINALITY o(opening, ord))
) END,
  CASE WHEN p_details THEN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'field', c.field,
      'listingValue', c."listingValue",
      'descriptionValue', c."descriptionValue",
      'winner', c.winner
    ) ORDER BY c.field, c.id), '[]'::jsonb)
    FROM public.job_fact_conflicts c
    WHERE c."jobId" = m."jobId") END,
  m."reviewRule", m."reviewField", d.choice, f."extractionId",
  -- The user's decision on this job, else their latest on any job linked to it.
  COALESCE(jd.status, public.group_decision_status((SELECT auth.uid()), m."jobId"))
FROM public.job_matches m
JOIN public.normalized_jobs j ON j.id = m."jobId"
LEFT JOIN public.job_facts f ON f."jobId" = m."jobId"
LEFT JOIN public.job_views v ON v."jobId" = m."jobId" AND v."userId" = (SELECT auth.uid())
LEFT JOIN public.job_decisions jd ON jd."jobId" = m."jobId" AND jd."userId" = (SELECT auth.uid())
LEFT JOIN public.profiles pr ON pr.id = m."profileId"
CROSS JOIN LATERAL (
  SELECT ARRAY(
    SELECT DISTINCT r.channel::text
      FROM public.normalized_job_sources s
      JOIN public.raw_items r ON r.id = s."rawItemId"
     WHERE s."jobId" = j.id
     ORDER BY 1) AS channels) ch
CROSS JOIN LATERAL (
  SELECT dd.d->'position' AS "position", dd.d->'seniority' AS "seniority", dd.d->'yearsRequired' AS "yearsRequired", dd.d->'arrangement' AS "arrangement", dd.d->'openings' AS "openings", dd.d->'contractType' AS "contractType", dd.d->'engagement' AS "engagement", dd.d->'contractMonths' AS "contractMonths", dd.d->'salary' AS "salary", dd.d->'techStack' AS "techStack", dd.d->'requiredLanguages' AS "requiredLanguages", dd.d->'workAuthorization' AS "workAuthorization"
  FROM (SELECT f.facts || '{}'::jsonb AS d OFFSET 0) dd
  OFFSET 0) x
CROSS JOIN l
-- The user's decision that applies: the latest for the match, when the match is in review on
-- the rule and field it names, on the match's profile version, and the decision was made since the engine last changed the
-- outcome (decidedAt), so an old decision does not revive after another outcome.
LEFT JOIN LATERAL (
  SELECT r.choice
    FROM (SELECT r.choice, r.rule, r.field, r."createdAt", r."profileVersion"
            FROM public.match_reviews r
           WHERE r."matchId" = m.id AND r."userId" = m."userId"
           ORDER BY r."createdAt" DESC, r.id DESC
           LIMIT 1) r
   WHERE m.outcome = 'review' AND r.rule = m."reviewRule" AND r.field = m."reviewField"
     AND r."createdAt" >= m."decidedAt"
     -- A choice made on an older profile version does not apply to a match decided on a newer one.
     AND r."profileVersion" = m."profileVersion") d ON true
-- Every job row is reached only through the caller's own matches; a null uid matches none.
WHERE m."userId" = (SELECT auth.uid())
  AND (p_profile_id IS NULL OR m."profileId" = p_profile_id)
  -- The effective outcome: the applicable decision's choice, else the engine's. The first test
  -- only narrows the rows on the outcome index: a decision moves a review row elsewhere.
  AND (p_outcome IS NULL
       OR m.outcome = p_outcome OR (m.outcome = 'review' AND p_outcome IN ('qualified', 'rejected')))
  AND (p_outcome IS NULL OR COALESCE(d.choice, m.outcome) = p_outcome)
  AND j.status = 'active'
  AND (p_since IS NULL OR j."lastSeenAt" >= p_since)
  AND (p_job_id IS NULL OR m."jobId" = p_job_id)
  AND (p_job_ids IS NULL OR m."jobId" = ANY (p_job_ids))
  -- Listings by default; a post role needs p_kind => 'post_role', or null for both.
  AND (p_kind IS NULL OR j.kind = p_kind)
  -- Only jobs the profile sees (a channel that found the job is on for it); Applications passes
  -- false, so a job the user acted on stays there whatever the switches. profile_sees_job's
  -- answer, set-based from the channels above: a post role is the posts switch's, a raw item
  -- of a board actor the board switch's, an INDEED one the Indeed switch's.
  AND (NOT p_seen_only OR COALESCE(
         (pr."postSearch" AND j.kind = 'post_role')
         OR (pr."boardSearch"
             AND ch.channels && ARRAY['LINKEDIN_JOB_BOARD','LINKEDIN_JOB_BOARD_CHEAP','LINKEDIN_JOB_BOARD_BEBITY'])
         OR (pr."indeedSearch" AND 'INDEED' = ANY (ch.channels)), false))
$function$;
REVOKE EXECUTE ON FUNCTION public.match_details(uuid, text, timestamptz, uuid, boolean, text, boolean, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_details(uuid, text, timestamptz, uuid, boolean, text, boolean, uuid[]) TO authenticated;`;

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
                     -- A tier that is not a JSON number is unconfirmed (never a cast error).
                     AND CASE WHEN jsonb_typeof(c.location -> 'detail' -> 'tier') = 'number'
                              THEN (c.location -> 'detail' ->> 'tier')::numeric IN (1, 2)
                              ELSE false
                         END) IS NOT TRUE THEN 'location_unconfirmed'
           -- Automatic only on a stack pass with every main unit covered by your technologies
           -- (detail.mains[].covered a JSON true) and at least one main or must unit covered
           -- (detail.requiredCovered a JSON number above 0; absent or not a number holds);
           -- missing must units are allowed. A row decided before mains (no mains array) is
           -- sent by hand.
           WHEN p_reviewed_rule IS DISTINCT FROM 'stack'
                AND NOT (CASE
                           WHEN c.stack ->> 'outcome' = 'pass'
                                AND jsonb_typeof(c.stack -> 'detail' -> 'mains') = 'array'
                           THEN NOT EXISTS (
                             SELECT 1
                               FROM jsonb_array_elements(c.stack -> 'detail' -> 'mains') u
                              WHERE (u -> 'covered') IS DISTINCT FROM 'true'::jsonb)
                                AND CASE
                                      WHEN jsonb_typeof(c.stack -> 'detail' -> 'requiredCovered') = 'number'
                                      THEN (c.stack -> 'detail' ->> 'requiredCovered')::numeric > 0
                                      ELSE false
                                    END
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

// Idempotent: added only when both codes are approved tags and it is not there yet.
const nestjsImpliesTypescript = String.raw`UPDATE public.tech_tags t
   SET implies = t.implies || 'typescript'::text
 WHERE t.code = 'nestjs'
   AND t.status = 'approved'
   AND NOT ('typescript' = ANY (t.implies))
   AND EXISTS (SELECT 1 FROM public.tech_tags x WHERE x.code = 'typescript' AND x.status = 'approved');`;

const op = (
  invariantId: string,
  id: string,
  label: string,
  sqlText: string,
  table = 'job_matches',
) =>
  rawSql({
    id,
    invariantId,
    label,
    operationClass: 'data',
    target: {
      id: 'postgres',
      details: { schema: 'public', objectType: 'table', name: table },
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
      this.dropCheckConstraint({
        schema: 'public',
        table: 'job_matches',
        constraint: 'job_matches_stack_score_range_75a2340d',
      }),
      this.dropColumn({
        schema: 'public',
        table: 'job_matches',
        column: 'stackScore',
      }),
      this.addColumn({
        schema: 'public',
        table: 'job_matches',
        column: col('stackMissing', 'int2', {
          codecRef: { codecId: 'pg/int2@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'job_matches',
        constraint: 'job_matches_stack_missing_4c904106',
        expression: sql`"stackMissing" IS NULL OR "stackMissing" >= 0`,
      }),
      op(
        'stack-missing-keys',
        'functions.match_list_keys_missing',
        'match_list_keys: missing',
        matchListKeys,
      ),
      op(
        'stack-missing-rows',
        'functions.match_list_rows_missing',
        'match_list_rows: carry missing',
        matchListRows,
      ),
      op(
        'stack-missing-filtered',
        'functions.match_list_filtered_missing',
        'match_list_filtered: carry missing',
        matchListFiltered,
      ),
      op(
        'stack-missing-page',
        'functions.match_list_page_missing',
        'match_list_page: order by tier, missing; p_after_missing',
        matchListPage,
      ),
      op(
        'stack-missing-send-fit',
        'functions.email_send_fit_mains',
        'email_send_fit: a stack pass with every main and some required covered',
        emailSendFit,
      ),
      op(
        'stack-missing-details',
        'functions.match_details_stack_missing',
        'match_details: stackMissing in place of stackScore',
        matchDetails,
      ),
      op(
        'stack-missing-nestjs-implies',
        'data.tech_tags_nestjs_implies_typescript',
        'tech_tags: nestjs implies typescript',
        nestjsImpliesTypescript,
        'tech_tags',
      ),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
