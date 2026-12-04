#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract';
import endContract from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract.json' with { type: 'json' };
import startContract from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariants
// (paged-lists-effective-posted-at, paged-lists-match-details-ids) in ../refs/db.json decide
// whether it runs on a fresh database. Advancing the `db` ref writes `invariants: []`; re-add
// every earlier invariant and these.
//
// Paged lists (spec 2026-12-04-paged-lists): the web app reads the Matches lists one keyset page
// at a time.
// - effective_posted_at: the posting time a list sorts and pages by: postedAt, else the date of
//   publishedAt at 00:00 UTC, else firstSeenAt. A publishedAt that does not start with
//   a valid-looking YYYY-MM-DD (month 01-12, day 01-31) falls through to firstSeenAt; an
//   impossible day rolls into the next month. It never raises. Internal: no grant to anyone.
// - match_details (latest: 20261130T0918_channel_switch_gates): a new last argument p_job_ids
//   (default null) narrows the rows to those jobs; everything else is unchanged. A new argument
//   changes the signature, so the old one is dropped.
// - match_list_keys: every job of one list (board or Indeed Matches and Review; posts Matches,
//   Review, Disqualified and Junk) over the 7-day window, with the rules the browser applied to
//   match_details' rows until now, and its sort keys. Internal: no grant to anyone.
// - match_list_page: one keyset page of match_list_keys, after the window and source filters.
// - job_decision_page, job_decision_counts: one keyset page of an Applications status, and the
//   count of each status.

const effectivePostedAt = String.raw`CREATE OR REPLACE FUNCTION public.effective_posted_at(p_posted_at timestamptz, p_published_at text, p_first_seen_at timestamptz)
 RETURNS timestamptz
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(
    p_posted_at,
    CASE WHEN p_published_at ~ '^[1-9]\d{3}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])'
         -- The first of the month plus (day - 1) days: an impossible day (02-30) rolls into the
         -- next month, and no cast can fail.
         THEN ((substr(p_published_at, 1, 7) || '-01')::date
               + (substr(p_published_at, 9, 2)::int - 1))::timestamp AT TIME ZONE 'UTC' END,
    p_first_seen_at)
$function$;
REVOKE EXECUTE ON FUNCTION public.effective_posted_at(timestamptz, text, timestamptz) FROM PUBLIC, anon, authenticated;`;

const matchDetails = String.raw`DROP FUNCTION public.match_details(uuid, text, timestamptz, uuid, boolean, text, boolean);
CREATE OR REPLACE FUNCTION public.match_details(p_profile_id uuid DEFAULT NULL::uuid, p_outcome text DEFAULT 'qualified'::text, p_since timestamp with time zone DEFAULT NULL::timestamp with time zone, p_job_id uuid DEFAULT NULL::uuid, p_details boolean DEFAULT true, p_kind text DEFAULT 'job'::text, p_seen_only boolean DEFAULT true, p_job_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE("matchId" uuid, "profileId" uuid, "jobId" uuid, outcome text, unverified boolean, "stackScore" numeric, checks jsonb, "decidedAt" timestamp with time zone, kind text, title text, "companyName" text, "companyUrl" text, location text, "salaryText" text, "salaryMin" integer, "salaryMax" integer, "salaryCurrency" text, "salaryPeriod" text, "publishedAt" text, "postedAt" timestamp with time zone, "firstSeenAt" timestamp with time zone, "lastSeenAt" timestamp with time zone, closed boolean, "postingUrl" text, "applyUrl" text, "posterName" text, "posterProfileUrl" text, "posterType" text, "descriptionText" text, channels text[], "viewedAt" timestamp with time zone, facts jsonb, conflicts jsonb, "reviewRule" text, "reviewField" text, "reviewChoice" text, "extractionId" uuid, "decisionStatus" text)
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
  m.unverified OR COALESCE(d.choice = 'qualified', false), m."stackScore",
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
      'timezones', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'fromUtc', z.tz->'fromUtc',
          'toUtc', z.tz->'toUtc',
          'label', z.tz->'label'
        ) ORDER BY z.ord), '[]'::jsonb)
        FROM jsonb_array_elements(o.opening->'timezones') WITH ORDINALITY z(tz, ord)),
      'arrangementSource', o.opening->'arrangementSource',
      'placesSource', o.opening->'placesSource',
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

// The jobs of one list, one row per job, with every rule the browser applied until now:
// published profiles (publishedRows), undecided jobs on Matches and Review (undecidedRows,
// buildPostLists), closed jobs dropped (groupByJob), the tab's channels (inScope), and on posts
// the rescues (buildPostLists, rescueItems, groupJunk). The effective outcome, the 7-day
// lastSeenAt, the kind and the channel switches are match_details'. No facts or conflicts.
const matchListKeys = String.raw`CREATE OR REPLACE FUNCTION public.match_list_keys(p_scope text, p_list text, p_profile_id uuid)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "postedAt" timestamp with time zone, "firstSeenAt" timestamp with time zone, "lastSeenAt" timestamp with time zone, "profileIds" uuid[], channels text[], "rescueOrigin" text)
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
  SELECT m."jobId", m."profileId", m."decidedAt", COALESCE(d.choice, m.outcome) AS outcome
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
  SELECT g."jobId", g.listed, g."decidedAt", g."byJob",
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
         o.listed AS "profileIds", o.channels, NULL::text AS "rescueOrigin"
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
         r.origin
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
         NULL::text AS "rescueOrigin"
    FROM public.post_junk_rows((SELECT auth.uid()), now() - interval '7 days') jr
    JOIN public.normalized_jobs j ON j.id = jr."jobId"
   WHERE p_scope = 'posts' AND p_list = 'junk'
     AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h."jobId" = jr."jobId")
)
SELECT x."jobId", x.k1, x.k2, x."postedAt", x."firstSeenAt", x."lastSeenAt", x."profileIds", x.channels, x."rescueOrigin"
  FROM (
    SELECT l."jobId", l.k1, l.k2, l."postedAt", l."firstSeenAt", l."lastSeenAt", l."profileIds", l.channels, l."rescueOrigin"
      FROM listed l
    UNION ALL
    SELECT r."jobId", r.posted, r.posted, r.posted, r."firstSeenAt", r."lastSeenAt", r."profileIds", r.channels, r.origin
      FROM rescued r
    UNION ALL
    SELECT k."jobId", k.k1, k.k2, k."postedAt", k."firstSeenAt", k."lastSeenAt", k."profileIds", k.channels, k."rescueOrigin"
      FROM junk k) x
 -- A profile keeps the jobs one of whose rows (or rescue or junk profiles) is that profile's.
 WHERE p_profile_id IS NULL OR p_profile_id = ANY (x."profileIds")
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_keys(text, text, uuid) FROM PUBLIC, anon, authenticated;`;

// The jobs of a list that pass the source rule (sourceOf: a LinkedIn trial channel is
// LINKEDIN_JOB_BOARD), over match_list_keys' 7 days, with whether each is also in the 24h window
// (24h by effective posted time, Junk by firstSeenAt). The one place the window and source rules
// live: match_list_page and match_list_counts both read it, so a count cannot drift from its list.
const matchListFiltered = String.raw`CREATE OR REPLACE FUNCTION public.match_list_filtered(p_scope text, p_list text, p_profile_id uuid, p_source text)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "in24h" boolean, "rescueOrigin" text, channels text[], "profileIds" uuid[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT k."jobId", k.k1, k.k2,
       CASE WHEN p_list = 'junk' THEN k."firstSeenAt" ELSE k."postedAt" END >= now() - interval '24 hours',
       k."rescueOrigin", k.channels, k."profileIds"
  FROM public.match_list_keys(p_scope, p_list, p_profile_id) k
 WHERE p_source IS NULL OR EXISTS (
         SELECT 1 FROM unnest(k.channels) c(channel)
          WHERE CASE WHEN c.channel IN ('LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY')
                     THEN 'LINKEDIN_JOB_BOARD' ELSE c.channel END = p_source)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_filtered(text, text, uuid, text) FROM PUBLIC, anon, authenticated;`;

// One keyset page of a list: the window and source (match_list_filtered), then the jobs after the
// cursor in k1 DESC, k2 DESC, jobId order.
const matchListPage = String.raw`CREATE OR REPLACE FUNCTION public.match_list_page(p_scope text, p_list text, p_window text, p_profile_id uuid DEFAULT NULL, p_source text DEFAULT NULL, p_after_k1 timestamp with time zone DEFAULT NULL, p_after_k2 timestamp with time zone DEFAULT NULL, p_after_job uuid DEFAULT NULL, p_limit integer DEFAULT 20)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "rescueOrigin" text, "profileIds" uuid[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT k."jobId", k.k1, k.k2, k."rescueOrigin", k."profileIds"
  FROM public.match_list_filtered(p_scope, p_list, p_profile_id, p_source) k
 WHERE p_window IN ('24h', '7d')
   AND (p_window = '7d' OR k."in24h")
   -- After the cursor: a tie on both keys continues with the next job id.
   AND (p_after_k1 IS NULL
        OR (k.k1, k.k2) < (p_after_k1, p_after_k2)
        OR ((k.k1, k.k2) = (p_after_k1, p_after_k2) AND k."jobId" > p_after_job))
 ORDER BY k.k1 DESC, k.k2 DESC, k."jobId"
 LIMIT LEAST(COALESCE(p_limit, 20), 100)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer) TO authenticated;`;

// One row per list of the scope with its 24h and 7d counts, from the same filtered keys as the page.
const matchListCounts = String.raw`CREATE OR REPLACE FUNCTION public.match_list_counts(p_scope text, p_profile_id uuid DEFAULT NULL, p_source text DEFAULT NULL)
 RETURNS TABLE(list text, "count24h" integer, "count7d" integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT l.list,
       (count(*) FILTER (WHERE k."in24h"))::integer,
       count(k."jobId")::integer
  FROM unnest(CASE p_scope
                WHEN 'posts' THEN ARRAY['matches', 'review', 'disqualified', 'junk']
                WHEN 'board' THEN ARRAY['matches', 'review']
                WHEN 'indeed' THEN ARRAY['matches', 'review']
                ELSE ARRAY[]::text[]
              END) l(list)
  LEFT JOIN LATERAL public.match_list_filtered(p_scope, l.list, p_profile_id, p_source) k ON true
 GROUP BY l.list
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_counts(text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_list_counts(text, uuid, text) TO authenticated;`;

// The sourceOf values present among the list's jobs over 7 days (sourceOptions' "present").
const matchListSources = String.raw`CREATE OR REPLACE FUNCTION public.match_list_sources(p_scope text, p_list text, p_profile_id uuid DEFAULT NULL)
 RETURNS TABLE(source text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT DISTINCT CASE WHEN c.channel IN ('LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY')
                     THEN 'LINKEDIN_JOB_BOARD' ELSE c.channel END
  FROM public.match_list_keys(p_scope, p_list, p_profile_id) k
 CROSS JOIN LATERAL unnest(k.channels) c(channel)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_sources(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_list_sources(text, text, uuid) TO authenticated;`;

// Applications: one keyset page of the caller's decisions in one status, with
// job_decision_list's columns and rules (latest: 20261116T2230_job_decision_reads), newest
// decision first, then job id.
const jobDecisionPage = String.raw`CREATE OR REPLACE FUNCTION public.job_decision_page(p_status text, p_after_at timestamp with time zone DEFAULT NULL, p_after_job uuid DEFAULT NULL, p_limit integer DEFAULT 20)
 RETURNS TABLE("jobId" uuid, status text, reason text, note text, "decidedAt" timestamp with time zone, kind text, title text, "companyName" text, location text, "publishedAt" text, "postedAt" timestamp with time zone, closed boolean, "postingUrl" text, "applyUrl" text, channels text[], "hasMatch" boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT
  d."jobId", d.status, d.reason, d.note, d."decidedAt",
  j.kind, j.title, j."companyName", j.location,
  j."publishedAt", j."postedAt",
  -- The same expression as match_details.
  j.closed OR COALESCE(f.closed, false) OR (j."expiresAt" IS NOT NULL AND j."expiresAt" <= now()),
  j."postingUrl", j."applyUrl",
  ARRAY(
    SELECT DISTINCT r.channel::text
      FROM public.normalized_job_sources s
      JOIN public.raw_items r ON r.id = s."rawItemId"
     WHERE s."jobId" = j.id
     ORDER BY 1),
  EXISTS (
    SELECT 1 FROM public.job_matches m
     WHERE m."jobId" = d."jobId" AND m."userId" = (SELECT auth.uid()))
FROM public.job_decisions d
JOIN public.normalized_jobs j ON j.id = d."jobId"
LEFT JOIN public.job_facts f ON f."jobId" = d."jobId"
WHERE d."userId" = (SELECT auth.uid())
  AND d.status = p_status
  -- After the cursor: a tie on decidedAt continues with the next job id.
  AND (p_after_at IS NULL
       OR d."decidedAt" < p_after_at
       OR (d."decidedAt" = p_after_at AND d."jobId" > p_after_job))
ORDER BY d."decidedAt" DESC, d."jobId"
LIMIT LEAST(COALESCE(p_limit, 20), 100)
$function$;
REVOKE EXECUTE ON FUNCTION public.job_decision_page(text, timestamptz, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_decision_page(text, timestamptz, uuid, integer) TO authenticated;`;

// One row per Applications status with the caller's count of decisions in it (0 when none), as
// job_decision_list counts them (every decision whose job row exists).
const jobDecisionCounts = String.raw`CREATE OR REPLACE FUNCTION public.job_decision_counts()
 RETURNS TABLE(status text, count integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT s.status, count(d."jobId")::integer
  FROM unnest(ARRAY['applied', 'dismissed', 'expired']) s(status)
  LEFT JOIN public.job_decisions d
    ON d.status = s.status AND d."userId" = (SELECT auth.uid())
   AND EXISTS (SELECT 1 FROM public.normalized_jobs j WHERE j.id = d."jobId")
 GROUP BY s.status
$function$;
REVOKE EXECUTE ON FUNCTION public.job_decision_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_decision_counts() TO authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.effective_posted_at',
        invariantId: 'paged-lists-effective-posted-at',
        label: 'effective_posted_at: the posting time the lists sort by',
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
            description: 'create effective_posted_at',
            sql: effectivePostedAt,
          },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'functions.match_details_ids',
        invariantId: 'paged-lists-match-details-ids',
        label: 'match_details: p_job_ids narrows the rows to those jobs',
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
            description: 'replace match_details: a p_job_ids argument',
            sql: matchDetails,
          },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'functions.match_list_page',
        invariantId: 'paged-lists-page',
        label:
          'match_list_keys, match_list_page: one keyset page of a Matches list',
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
          { description: 'create match_list_keys', sql: matchListKeys },
          { description: 'create match_list_filtered', sql: matchListFiltered },
          { description: 'create match_list_page', sql: matchListPage },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'functions.match_list_counts',
        invariantId: 'paged-lists-counts',
        label: 'match_list_counts, match_list_sources: list counts and sources',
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
          { description: 'create match_list_counts', sql: matchListCounts },
          { description: 'create match_list_sources', sql: matchListSources },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'functions.job_decision_page',
        invariantId: 'paged-lists-applications',
        label:
          'job_decision_page, job_decision_counts: Applications pages and counts',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'job_decisions',
          },
        },
        precheck: [],
        execute: [
          { description: 'create job_decision_page', sql: jobDecisionPage },
          { description: 'create job_decision_counts', sql: jobDecisionCounts },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
