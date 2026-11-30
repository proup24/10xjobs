#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/dd384545282ef158560ec9be4d808ead8fb4f55f137bbe53a6d2078bd5566a58/contract';
import endContract from '../../snapshots/dd384545282ef158560ec9be4d808ead8fb4f55f137bbe53a6d2078bd5566a58/contract.json' with { type: 'json' };
import startContract from '../../snapshots/dd384545282ef158560ec9be4d808ead8fb4f55f137bbe53a6d2078bd5566a58/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (channel-switch-gates) in ../refs/db.json decides whether it runs on a fresh database.
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// The switch gates (spec 2026-11-30-job-board-switch-design, "Emails and webhooks", "Web app"),
// on 20261130T0858_channel_switches' helpers. A match may act (an email or a webhook) only when
// profile_job_may_act: a channel that found the job is on for the profile and first saw it at or
// after that switch's on-time. A view shows a match only when profile_sees_job. Each function is
// its latest definition with only the gate added:
// - webhook_enqueue_match (20261127T1818_post_rescue_fixes): the matcher's and the review
//   trigger's path.
// - email_profile_for (20261130T0210_post_email_block): the enqueue, post_email_block rule 2 and
//   the claim's re-check (a row switched off while queued is skipped not_qualified).
// - email_settle_webhook (20261130T0246_email_queue): its not_emailed profiles. The emailed
//   branch is the row's own profile, which the claim already gated.
// - match_details (20261126T1900_job_link_group): p_seen_only (default true) hides matches the
//   profile doesn't see. A new argument changes the signature, so the old one is dropped.
// - post_details (20261130T0210_post_email_block) and job_postings (20261117T0247_job_postings,
//   as pg_get_functiondef prints it): a job opens only through a match on a profile that sees it
//   (or the user's own rescue, decision or Junk post), and post_details' linked list keeps only
//   jobs a profile of the user sees.
// Hand sends (email_hand_send, source 'hand') and their webhooks are the user's own act: no gate.
//
// The three helpers of 20261130T0858_channel_switches are replaced, same logic, as plpgsql:
// post_details and job_postings call profile_sees_job per row, and a non-inlined sql function
// plans its query on every call; plpgsql keeps the plans for the session (job_link_group's
// note). match_details doesn't call it: it reads the same answer from its own channels array
// and the profile row, set-based: on local, 1000 seen rows cost about 120 ms with the helper and
// 40 ms without it, the same as with p_seen_only false.

const switchHelpers = String.raw`CREATE OR REPLACE FUNCTION public.job_switch_first_seen(p_job uuid, p_switch text)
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
  RETURN (SELECT min(r."firstSeenAt")
            FROM public.normalized_job_sources s JOIN public.raw_items r ON r.id = s."rawItemId"
           WHERE s."jobId" = p_job
             AND r.channel::text = ANY (CASE p_switch
               WHEN 'board' THEN ARRAY['LINKEDIN_JOB_BOARD','LINKEDIN_JOB_BOARD_CHEAP','LINKEDIN_JOB_BOARD_BEBITY']
               WHEN 'indeed' THEN ARRAY['INDEED'] END));
END
$function$;
REVOKE EXECUTE ON FUNCTION public.job_switch_first_seen(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.profile_sees_job(p_profile uuid, p_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  p record;
BEGIN
  SELECT x."boardSearch", x."indeedSearch", x."postSearch" INTO p
    FROM public.profiles x WHERE x.id = p_profile;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- A null on either side is false (IF treats null as false). Posts first: one primary key
  -- read answers a post role, before the source scans of the board and Indeed.
  IF p."postSearch" AND public.job_switch_first_seen(p_job, 'posts') IS NOT NULL THEN
    RETURN true;
  END IF;
  IF p."boardSearch" AND public.job_switch_first_seen(p_job, 'board') IS NOT NULL THEN
    RETURN true;
  END IF;
  IF p."indeedSearch" AND public.job_switch_first_seen(p_job, 'indeed') IS NOT NULL THEN
    RETURN true;
  END IF;
  RETURN false;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.profile_sees_job(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.profile_job_may_act(p_profile uuid, p_job uuid)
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
  -- profile_sees_job.
  IF p."postSearch" AND p."postSearchOnAt" <= public.job_switch_first_seen(p_job, 'posts') THEN
    RETURN true;
  END IF;
  IF p."boardSearch" AND p."boardSearchOnAt" <= public.job_switch_first_seen(p_job, 'board') THEN
    RETURN true;
  END IF;
  IF p."indeedSearch" AND p."indeedSearchOnAt" <= public.job_switch_first_seen(p_job, 'indeed') THEN
    RETURN true;
  END IF;
  RETURN false;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.profile_job_may_act(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

const postDetails = String.raw`CREATE OR REPLACE FUNCTION public.post_details(p_job_id uuid)
 RETURNS TABLE("jobId" uuid, kind text, "postJobId" uuid, "postingUrl" text, "postedAt" timestamp with time zone, verdict jsonb, "howToApply" jsonb, "authorRelation" text, sources jsonb, "emailPending" boolean, "emailReason" text, rescue jsonb, linked jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH me AS (SELECT auth.uid() AS uid)
SELECT j.id, j.kind, p.id, j."postingUrl", j."postedAt",
       CASE WHEN e.id IS NOT NULL THEN jsonb_build_object(
         'value', e.verdict,
         'reason', e."verdictReason",
         'confidence', e."verdictConfidence",
         'quote', e.data->'verdict'->'quote') END,
       role.entry->'howToApply',
       role.entry->>'authorRelation',
       p."postSources"->'sources',
       CASE WHEN j.kind = 'post_role'
            THEN eb.code IS NULL OR public.email_block_is_hold(eb.code) ELSE false END,
       CASE WHEN eb.code = 'not_qualified' THEN NULL
            WHEN eb.code = 'not_sure' AND public.email_profile_for(me.uid, j.id) IS NULL THEN NULL
            ELSE eb.code END,
       (SELECT jsonb_build_object('origin', r.origin, 'createdAt', r."createdAt", 'note', r.note,
                                  'verdict', CASE WHEN jsonb_typeof(r.snapshot->'verdict') = 'object'
                                                  THEN r.snapshot->'verdict' END)
          FROM public.post_rescues r
         WHERE r."userId" = me.uid AND r."jobId" = j.id AND r."undoneAt" IS NULL),
       (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'jobId', g.id,
                 'kind', g.kind,
                 'title', g.title,
                 'authorName', CASE WHEN g.kind = 'post_role'
                                    THEN public.post_author_of(gp."postSources")->>'name' END)
               ORDER BY g."firstSeenAt", g.id), '[]'::jsonb)
          FROM public.job_link_group(j.id) lg(id)
          JOIN public.normalized_jobs g ON g.id = lg.id
          LEFT JOIN public.normalized_jobs gp ON gp.id = g."parentJobId"
         WHERE g.id <> j.id
           -- A linked job the caller has a match on, on a profile that sees it.
           AND EXISTS (SELECT 1 FROM public.job_matches m
                        WHERE m."userId" = me.uid AND m."jobId" = g.id
                          AND public.profile_sees_job(m."profileId", m."jobId")))
  FROM me
  JOIN public.normalized_jobs j ON j.id = p_job_id AND j.kind IN ('post', 'post_role')
  JOIN public.normalized_jobs p ON p.id = COALESCE(j."parentJobId", j.id)
  LEFT JOIN public.job_extractions e ON e.id = p."currentExtractionId" AND e."docType" = 'post'
  LEFT JOIN LATERAL (
    SELECT r.value AS entry
      FROM jsonb_array_elements(
        CASE WHEN j.kind = 'post_role' AND jsonb_typeof(e.data->'roles') = 'array'
             THEN e.data->'roles' ELSE '[]'::jsonb END) r(value)
     WHERE r.value->>'roleKey' = j."roleKey"
     LIMIT 1) role ON true
  CROSS JOIN LATERAL (SELECT CASE WHEN j.kind = 'post_role'
                                  THEN public.post_email_block(me.uid, j.id) END AS code) eb
 -- A match on a profile that sees the job (a channel that found it is on), a live rescue (the
 -- user's own act), or a Junk post found by the caller's search.
 WHERE EXISTS (SELECT 1 FROM public.job_matches m
                WHERE m."userId" = me.uid AND m."jobId" = j.id
                  AND public.profile_sees_job(m."profileId", m."jobId"))
    OR EXISTS (SELECT 1 FROM public.post_rescues r
                WHERE r."userId" = me.uid AND r."jobId" = j.id AND r."undoneAt" IS NULL)
    OR (j.kind = 'post' AND EXISTS (
          SELECT 1 FROM public.post_junk_rows(me.uid, now() - interval '30 days', j.id)))
$function$;
REVOKE EXECUTE ON FUNCTION public.post_details(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_details(uuid) TO authenticated;`;

const jobPostings = String.raw`CREATE OR REPLACE FUNCTION public.job_postings(p_job_id uuid)
 RETURNS TABLE("rawItemId" uuid, channel text, title text, location text, "postedAt" timestamp with time zone, "postingUrl" text, shown boolean, "titleDiffers" boolean, "placeDiffers" boolean, "descriptionDiffers" boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT
  p."rawItemId", p.channel, p.title, p.location, p."postedAt", p."postingUrl", p.shown,
  p."titleDiffers", p."placeDiffers", p."descriptionDiffers"
FROM (
  SELECT
    s."rawItemId",
    r.channel::text AS channel,
    v.record->>'title' AS title,
    v.record->>'location' AS location,
    (v.record->>'postedAt')::timestamptz AS "postedAt",
    v.record->>'postingUrl' AS "postingUrl",
    -- The posting the job's title came from is the one the job shows.
    COALESCE(s."rawItemId"::text = j."fieldSources"->>'title', false) AS shown,
    (v.record->>'title') IS DISTINCT FROM j.title AS "titleDiffers",
    (v.record->>'location') IS DISTINCT FROM j.location
      OR (v.record->>'countryCode') IS DISTINCT FROM j."countryCode"
      OR (v.record->>'city') IS DISTINCT FROM j.city AS "placeDiffers",
    pg_catalog.btrim(pg_catalog.regexp_replace(v.record->>'descriptionText', '\s+', ' ', 'g'))
      IS DISTINCT FROM pg_catalog.btrim(pg_catalog.regexp_replace(j."descriptionText", '\s+', ' ', 'g')) AS "descriptionDiffers"
  FROM public.normalized_jobs j
  JOIN public.normalized_job_sources s ON s."jobId" = j.id
  JOIN public.raw_items r ON r.id = s."rawItemId"
  JOIN public.normalized_versions v ON v.id = s."normalizedVersionId"
  WHERE j.id = p_job_id
    -- Only a job the caller has a match on, on a profile that sees it, or a decision on (the
    -- user's own act, whatever the switches); a null uid matches none.
    AND (EXISTS (
          SELECT 1 FROM public.job_matches m
           WHERE m."jobId" = p_job_id AND m."userId" = (SELECT auth.uid())
             AND public.profile_sees_job(m."profileId", m."jobId"))
      OR EXISTS (
          SELECT 1 FROM public.job_decisions d
           WHERE d."jobId" = p_job_id AND d."userId" = (SELECT auth.uid())))
) p
ORDER BY p.shown DESC, p."postedAt" ASC NULLS LAST, p."rawItemId"
$function$;
REVOKE EXECUTE ON FUNCTION public.job_postings(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_postings(uuid) TO authenticated;`;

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
    AND public.profile_job_may_act(m."profileId", m."jobId")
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
    AND j."firstSeenAt" >= p."publishedAt" AND j."firstSeenAt" >= w."enabledSince"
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

const emailProfileFor = String.raw`CREATE OR REPLACE FUNCTION public.email_profile_for(p_user uuid, p_job uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT pr.id
    FROM public.job_matches m
    JOIN public.profiles pr ON pr.id = m."profileId" AND pr.state = 'published'
    -- match_details' reviewChoice: the latest choice, when it still applies to the match.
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
    LEFT JOIN public.email_settings s ON s."userId" = m."userId"
   WHERE m."userId" = p_user AND m."jobId" = p_job
     AND COALESCE(d.choice, m.outcome) = 'qualified'
     -- The switch gate: never a profile with the role's channel off, or that turned it on after
     -- the role was first seen.
     AND public.profile_job_may_act(pr.id, p_job)
   ORDER BY array_position(s."profileOrder", pr.id) NULLS LAST, pr."createdAt", pr.id
   LIMIT 1;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_profile_for(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

const emailSettleWebhook = String.raw`CREATE OR REPLACE FUNCTION public.email_settle_webhook(p_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  r public.email_sends%ROWTYPE;
  t record;
  v_trigger text;
  v_root uuid;
  v_next uuid;
  v_id uuid;
  v_first uuid;
BEGIN
  SELECT * INTO r FROM public.email_sends s WHERE s.id = p_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_trigger := CASE
    WHEN r.status = 'sent' THEN 'emailed'
    WHEN r.source = 'auto' AND r.status = 'failed' THEN 'not_emailed'
    WHEN r.source = 'auto' AND r.status = 'skipped'
         AND COALESCE(r.reason, '') NOT IN ('rescued', 'group_decided', 'not_qualified', 'not_sure',
                                            'webhook_sent', 'email_settled') THEN 'not_emailed'
  END;
  IF v_trigger IS NULL THEN
    RETURN NULL;
  END IF;
  -- The root of the job's merge chain, at most 10 steps.
  v_root := r."jobId";
  FOR i IN 1..10 LOOP
    SELECT j."mergedIntoId" INTO v_next FROM public.normalized_jobs j WHERE j.id = v_root;
    EXIT WHEN v_next IS NULL;
    v_root := v_next;
  END LOOP;
  FOR t IN
    SELECT x.profile, x.match FROM (
      -- emailed: the row's profile, while it exists and is published.
      SELECT pr.id AS profile, r."matchId" AS match
        FROM public.profiles pr
        JOIN public.normalized_jobs j ON j.id = r."jobId"
       WHERE v_trigger = 'emailed' AND pr.id = r."profileId" AND pr.state = 'published'
         AND j."firstSeenAt" >= pr."publishedAt"
         AND j."firstSeenAt" >= public.post_webhooks_since()
      UNION ALL
      -- not_emailed: every published profile qualified for the role now (match_details'
      -- reviewChoice, as in email_profile_for) that the switch gate lets act, with its match.
      SELECT q.profile, q.match FROM (
      SELECT DISTINCT ON (m."profileId") m."profileId" AS profile, m.id AS match
        FROM public.job_matches m
        JOIN public.profiles pr ON pr.id = m."profileId" AND pr.state = 'published'
        JOIN public.normalized_jobs j ON j.id = m."jobId"
        LEFT JOIN LATERAL (
          SELECT rv.choice
            FROM (SELECT rv.choice, rv.rule, rv.field, rv."createdAt", rv."profileVersion"
                    FROM public.match_reviews rv
                   WHERE rv."matchId" = m.id AND rv."userId" = m."userId"
                   ORDER BY rv."createdAt" DESC, rv.id DESC
                   LIMIT 1) rv
           WHERE m.outcome = 'review' AND rv.rule = m."reviewRule" AND rv.field = m."reviewField"
             AND rv."createdAt" >= m."decidedAt"
             AND rv."profileVersion" = m."profileVersion") d ON true
       WHERE v_trigger = 'not_emailed'
         AND m."userId" = r."userId" AND m."jobId" = r."jobId"
         AND COALESCE(d.choice, m.outcome) = 'qualified'
         -- The switch gate, as in email_profile_for.
         AND public.profile_job_may_act(m."profileId", m."jobId")
         AND j."firstSeenAt" >= pr."publishedAt"
         AND m."createdAt" >= public.post_webhooks_since()
         AND j."firstSeenAt" >= public.post_webhooks_since()
       ORDER BY m."profileId", m."createdAt", m.id) q) x
     ORDER BY x.profile
  LOOP
    -- webhook_enqueue_match's lock, so the two never both create a delivery for one
    -- (profile, root).
    PERFORM pg_advisory_xact_lock(hashtextextended('webhook:' || t.profile || ':' || v_root, 0));
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.webhook_deliveries d
                           WHERE d."emailSendId" = p_id AND d."profileId" = t.profile);
    v_id := NULL;
    INSERT INTO public.webhook_deliveries
      ("userId", "webhookId", kind, "profileId", "jobId", "matchId", trigger, "emailSendId",
       status, attempts, "nextAttemptAt")
    SELECT r."userId", w.id, 'match', t.profile, r."jobId", t.match, v_trigger, r.id,
           'pending', 0, now()
      FROM public.webhooks w
      JOIN public.normalized_jobs j ON j.id = r."jobId"
     WHERE w."userId" = r."userId" AND w.enabled
       AND j."firstSeenAt" >= w."enabledSince"
       AND NOT EXISTS (
         WITH RECURSIVE chain (job, next, depth) AS (
           SELECT dj.id, dj."mergedIntoId", 0
             FROM public.webhook_deliveries d JOIN public.normalized_jobs dj ON dj.id = d."jobId"
            WHERE d.kind = 'match' AND d."profileId" = t.profile
           UNION ALL
           SELECT n.id, n."mergedIntoId", c.depth + 1
             FROM chain c JOIN public.normalized_jobs n ON n.id = c.next
            WHERE c.depth < 10)
         SELECT 1 FROM chain WHERE chain.next IS NULL AND chain.job = v_root)
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NOT NULL AND (v_first IS NULL OR t.profile = r."profileId") THEN
      v_first := v_id;
    END IF;
  END LOOP;
  RETURN v_first;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_settle_webhook(uuid) FROM PUBLIC, anon, authenticated;`;

const matchDetails = String.raw`DROP FUNCTION public.match_details(uuid, text, timestamptz, uuid, boolean, text);
CREATE OR REPLACE FUNCTION public.match_details(p_profile_id uuid DEFAULT NULL::uuid, p_outcome text DEFAULT 'qualified'::text, p_since timestamp with time zone DEFAULT NULL::timestamp with time zone, p_job_id uuid DEFAULT NULL::uuid, p_details boolean DEFAULT true, p_kind text DEFAULT 'job'::text, p_seen_only boolean DEFAULT true)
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
REVOKE EXECUTE ON FUNCTION public.match_details(uuid, text, timestamptz, uuid, boolean, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_details(uuid, text, timestamptz, uuid, boolean, text, boolean) TO authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.channel_switch_gates',
        invariantId: 'channel-switch-gates',
        label:
          'channel switch gates on webhooks, emails and the views; the switch helpers as plpgsql',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'profiles',
          },
        },
        precheck: [],
        execute: [
          {
            description:
              'replace job_switch_first_seen, profile_sees_job and profile_job_may_act as plpgsql',
            sql: switchHelpers,
          },
          {
            description: 'replace webhook_enqueue_match: the switch gate',
            sql: webhookEnqueueMatch,
          },
          {
            description: 'replace email_profile_for: the switch gate',
            sql: emailProfileFor,
          },
          {
            description:
              'replace email_settle_webhook: the switch gate on not_emailed',
            sql: emailSettleWebhook,
          },
          {
            description:
              'replace match_details: p_seen_only hides unseen matches',
            sql: matchDetails,
          },
          {
            description: 'replace post_details: only jobs a profile sees',
            sql: postDetails,
          },
          {
            description: 'replace job_postings: only jobs a profile sees',
            sql: jobPostings,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
