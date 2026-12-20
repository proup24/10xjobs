#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/b39a4a1ba3568f1b1dba8f77231d2e589b8e79730dae739400665f3fc21078f5/contract';
import endContract from '../../snapshots/b39a4a1ba3568f1b1dba8f77231d2e589b8e79730dae739400665f3fc21078f5/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/bd0137de187d23682f3e25929e1c54d388d8786871dc6cd78b779cd60ec96c64/contract';
import startContract from '../../snapshots/bd0137de187d23682f3e25929e1c54d388d8786871dc6cd78b779cd60ec96c64/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// A tier-2 row's location rank orders Top in place of the stack count (spec
// 2026-12-17-remote-scope-line): job_matches."locationRank" (1 a job listed in or from a company
// in an OK-too place, 2 any other tier-2 job, null before ranks) and match_list_keys, whose
// `missing` output now carries the rank (3 for a row with none) instead of the fewest missing
// technologies. Signatures do not change, so match_list_filtered, match_list_page and the web
// cursor carry it as is.
// match_list_keys is the definition of 20261216T0800_job_place_times with only those two changes.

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
         m."locationTier", m."locationRank",
         -- The row's posted time: its fitting places' (a folded job's earliest place that fits
         -- this profile), else the job's own effective posted time.
         COALESCE(m."placePostedAt",
                  public.effective_posted_at(j."postedAt", j."publishedAt", j."firstSeenAt")) AS posted,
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
         -- The latest posted time over the job's listed rows (a role fresh for any profile is
         -- fresh under All profiles); with a profile filter, over that profile's rows only.
         max(r.posted) FILTER (WHERE r.outcome = w.outcome
                                 AND (p_profile_id IS NULL OR r."profileId" = p_profile_id)) AS posted,
         -- The best (lowest) location tier over the job's qualified rows, and that row's reason;
         -- with a profile filter, over that profile's rows only.
         min(r."locationTier") FILTER (WHERE r.outcome = 'qualified'
                                         AND (p_profile_id IS NULL OR r."profileId" = p_profile_id)) AS tier,
         (array_agg(r."tierReason" ORDER BY r."locationTier", r."profileId")
            FILTER (WHERE r.outcome = 'qualified' AND r."locationTier" IS NOT NULL
                      AND (p_profile_id IS NULL OR r."profileId" = p_profile_id)))[1] AS "tierReason",
         -- The location rank of the best row: the lowest tier first, then the lowest rank (1 an
         -- OK-too place, 2 any other tier-2 job; a row with no rank sorts as 3, decided before
         -- ranks). The slot is still called missing: the page function and the web cursor carry
         -- it as is, and Recent overrides it with 99.
         (array_agg(COALESCE(r."locationRank", 3) ORDER BY r."locationTier" NULLS LAST, COALESCE(r."locationRank", 3))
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
         COALESCE(g.posted, public.effective_posted_at(j."postedAt", j."publishedAt", j."firstSeenAt")) AS posted,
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

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'job_matches',
        column: col('locationRank', 'int2', {
          codecRef: { codecId: 'pg/int2@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'job_matches',
        constraint: 'job_matches_location_rank_ff0a8bc6',
        expression: sql`"locationRank" IS NULL OR "locationRank" BETWEEN 1 AND 2`,
      }),
      rawSql({
        id: 'functions.match_list_keys_location_rank',
        invariantId: 'location-rank-list-keys',
        label:
          'match_list_keys: missing carries the location rank (3 when none) in place of the stack count',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'job_matches',
          },
        },
        precheck: [],
        execute: [
          {
            description:
              'match_list_keys: missing carries the location rank (3 when none) in place of the stack count',
            sql: matchListKeys,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
