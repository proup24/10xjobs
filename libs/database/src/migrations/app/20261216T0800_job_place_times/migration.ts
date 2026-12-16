#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/14fc5b9a4ef2273bd8449645d180e330fce694e08e79865a81f0bfcbcdd292b9/contract';
import endContract from '../../snapshots/14fc5b9a4ef2273bd8449645d180e330fce694e08e79865a81f0bfcbcdd292b9/contract.json' with { type: 'json' };
import startContract from '../../snapshots/14fc5b9a4ef2273bd8449645d180e330fce694e08e79865a81f0bfcbcdd292b9/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariants
// (job-place-times-*) in ../refs/db.json decide whether it runs on a fresh database.
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and these.
//
// Same role, other places (spec 2026-12-16-same-role-other-places-design, "Time and
// recency"): a folded job is timed, per profile, by its earliest place that fits that profile
// (job_matches."placePostedAt", "placeFirstSeenAt" and "fitSources", 20261216T0746_job_match_places;
// all null when the job has one place or every place fits, so those jobs behave as before).
// Each function is its latest definition with only this added:
// - match_list_keys (20261213T0048_stack_missing): a job's posted time (k1/k2, postedAt, the
//   24-hour window of match_list_rows, the counts and the page) is the latest over its listed
//   match rows (with a profile filter, that profile's rows) of
//   COALESCE(m."placePostedAt", effective_posted_at(job)): a role fresh for any of the user's
//   profiles is fresh under All profiles. Every other list function reads it
//   from here; the posts-only rescued rows keep their own time (post roles have no places).
// - job_switch_first_seen (20261130T0918_channel_switch_gates) gains p_sources uuid[] DEFAULT
//   NULL: when set, only those raw items count for the board and Indeed (a post role ignores
//   it). profile_job_may_act (same migration) gains the same argument and passes it through.
//   A defaulted third argument next to the two-argument function would make every two-argument
//   call ambiguous, so both are dropped and created (no object depends on them; grants as before:
//   none but the owner). Two-argument calls keep working through the default.
// - webhook_enqueue_match (20261130T0918_channel_switch_gates): the switch gate passes
//   m."fitSources", and the publish and webhook-on tests read
//   COALESCE(m."placeFirstSeenAt", j."firstSeenAt").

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

const switchHelpers = String.raw`DROP FUNCTION IF EXISTS public.profile_job_may_act(uuid, uuid);
DROP FUNCTION IF EXISTS public.profile_job_may_act(uuid, uuid, uuid[]);
DROP FUNCTION IF EXISTS public.job_switch_first_seen(uuid, text);
DROP FUNCTION IF EXISTS public.job_switch_first_seen(uuid, text, uuid[]);
CREATE FUNCTION public.job_switch_first_seen(p_job uuid, p_switch text, p_sources uuid[] DEFAULT NULL::uuid[])
 RETURNS timestamptz
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF p_switch = 'posts' THEN
    RETURN (SELECT j."firstSeenAt" FROM public.normalized_jobs j
             WHERE j.id = p_job AND j.kind = 'post_role');
  END IF;
  -- p_sources (a match's fitSources): only those raw items count; null: every source.
  RETURN (SELECT min(r."firstSeenAt")
            FROM public.normalized_job_sources s JOIN public.raw_items r ON r.id = s."rawItemId"
           WHERE s."jobId" = p_job
             AND (p_sources IS NULL OR s."rawItemId" = ANY (p_sources))
             AND r.channel::text = ANY (CASE p_switch
               WHEN 'board' THEN ARRAY['LINKEDIN_JOB_BOARD','LINKEDIN_JOB_BOARD_CHEAP','LINKEDIN_JOB_BOARD_BEBITY']
               WHEN 'indeed' THEN ARRAY['INDEED'] END));
END
$function$;
REVOKE EXECUTE ON FUNCTION public.job_switch_first_seen(uuid, text, uuid[]) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.profile_job_may_act(p_profile uuid, p_job uuid, p_sources uuid[] DEFAULT NULL::uuid[])
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  p record;
BEGIN
  SELECT x."boardSearch", x."indeedSearch", x."postSearch",
         x."boardSearchOnAt", x."indeedSearchOnAt", x."postSearchOnAt" INTO p
    FROM public.profiles x WHERE x.id = p_profile;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- A null on-time or first sighting is false (IF treats null as false). Posts first, as in
  -- profile_sees_job. p_sources (a match's fitSources) limits the board and Indeed sightings
  -- to those raw items.
  IF p."postSearch" AND p."postSearchOnAt" <= public.job_switch_first_seen(p_job, 'posts') THEN
    RETURN true;
  END IF;
  IF p."boardSearch" AND p."boardSearchOnAt" <= public.job_switch_first_seen(p_job, 'board', p_sources) THEN
    RETURN true;
  END IF;
  IF p."indeedSearch" AND p."indeedSearchOnAt" <= public.job_switch_first_seen(p_job, 'indeed', p_sources) THEN
    RETURN true;
  END IF;
  RETURN false;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.profile_job_may_act(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;`;

const webhookEnqueueMatch = String.raw`CREATE OR REPLACE FUNCTION public.webhook_enqueue_match(p_match_id uuid, p_trigger text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_profile uuid;
  v_root uuid;
  v_next uuid;
  v_id uuid;
BEGIN
  SELECT m."profileId", m."jobId" INTO v_profile, v_root
    FROM job_matches m JOIN normalized_jobs j ON j.id = m."jobId"
   WHERE m.id = p_match_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- The root of the job's merge chain: follow mergedIntoId to a job with none, at most 10 steps.
  FOR i IN 1..10 LOOP
    SELECT "mergedIntoId" INTO v_next FROM normalized_jobs WHERE id = v_root;
    EXIT WHEN v_next IS NULL;
    v_root := v_next;
  END LOOP;
  -- Serialise calls for the same (profile, root job) until commit; the next statement takes
  -- a fresh snapshot, so a waiter sees the delivery the holder committed.
  PERFORM pg_advisory_xact_lock(hashtextextended('webhook:' || v_profile || ':' || v_root, 0));
  -- One pending delivery when the user's webhook is on, the job was first seen since both the
  -- profile was published and the webhook was turned on, and the profile has no match delivery
  -- on a job with the same merge root (this job, a job merged into it, its merge target, a
  -- merge sibling, or anything further along the same chain).
  INSERT INTO webhook_deliveries ("userId", "webhookId", kind, "profileId", "jobId", "matchId", trigger, status, attempts, "nextAttemptAt")
  SELECT m."userId", w.id, 'match', m."profileId", m."jobId", m.id, p_trigger, 'pending', 0, now()
  FROM job_matches m
  JOIN webhooks w ON w."userId" = m."userId" AND w.enabled
  JOIN profiles p ON p.id = m."profileId" AND p.state = 'published'
  JOIN normalized_jobs j ON j.id = m."jobId"
  WHERE m.id = p_match_id
    -- The switch gate: a channel that found the job is on for the profile and first saw it at
    -- or after that switch's on-time. A profile with post search off has role rows (the matcher
    -- decides every role for every profile); the gate holds them back, and a switch turned on
    -- again never delivers its backlog.
    -- For a folded job, only the raw items of the places that fit the profile count
    -- (m."fitSources"; null: every source of the job, as before).
    AND public.profile_job_may_act(m."profileId", m."jobId", m."fitSources")
    -- A post role goes only when it was first decided and first seen after the cutoff (no
    -- backfill; a role copies its post's firstSeenAt), is not Email pending (slice 05 creates its
    -- delivery when the send settles), was not rescued (nor its post, from Junk), and has no
    -- decision on its linked group (the user already acted on it).
    AND (j.kind = 'job'
         OR (j.kind = 'post_role'
             AND m."createdAt" >= public.post_webhooks_since()
             AND j."firstSeenAt" >= public.post_webhooks_since()
             AND NOT public.post_email_pending(m."userId", j.id)
             AND NOT EXISTS (SELECT 1 FROM public.post_rescues r
                              WHERE r."userId" = m."userId" AND r."jobId" IN (j.id, j."parentJobId")
                                AND r."undoneAt" IS NULL)
             AND public.group_decision_status(m."userId", j.id) IS NULL))
    -- A folded job's first sighting is that of its earliest place that fits the profile
    -- (m."placeFirstSeenAt"), else the job's own.
    AND COALESCE(m."placeFirstSeenAt", j."firstSeenAt") >= p."publishedAt"
    AND COALESCE(m."placeFirstSeenAt", j."firstSeenAt") >= w."enabledSince"
    AND NOT EXISTS (
      -- Each delivered job's chain, the same 10 steps; the last step (no next) is its root.
      WITH RECURSIVE chain (job, next, depth) AS (
        SELECT dj.id, dj."mergedIntoId", 0
          FROM webhook_deliveries d JOIN normalized_jobs dj ON dj.id = d."jobId"
         WHERE d.kind = 'match' AND d."profileId" = v_profile
        UNION ALL
        SELECT n.id, n."mergedIntoId", c.depth + 1
          FROM chain c JOIN normalized_jobs n ON n.id = c.next
         WHERE c.depth < 10)
      SELECT 1 FROM chain WHERE chain.next IS NULL AND chain.job = v_root)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END $function$;
REVOKE EXECUTE ON FUNCTION public.webhook_enqueue_match(uuid, text) FROM PUBLIC, anon, authenticated;`;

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
      op(
        'job-place-times-keys-latest',
        'functions.match_list_keys_place_posted',
        "match_list_keys: a job's posted time from its listed rows' place times",
        matchListKeys,
      ),
      op(
        'job-place-times-switch-helpers',
        'functions.switch_helpers_sources',
        'job_switch_first_seen and profile_job_may_act: p_sources',
        switchHelpers,
        'profiles',
      ),
      op(
        'job-place-times-webhook-enqueue',
        'functions.webhook_enqueue_match_place_times',
        'webhook_enqueue_match: gates read the fitting places',
        webhookEnqueueMatch,
      ),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
