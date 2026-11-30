#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/0a54d92152ce40d9a4b5f39d74cda376c8f28a119e29c73cf5853eec25abdf6d/contract';
import endContract from '../../snapshots/0a54d92152ce40d9a4b5f39d74cda376c8f28a119e29c73cf5853eec25abdf6d/contract.json' with { type: 'json' };
import startContract from '../../snapshots/0a54d92152ce40d9a4b5f39d74cda376c8f28a119e29c73cf5853eec25abdf6d/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (post-email-block) in ../refs/db.json decides whether it runs on a fresh database. Advancing
// the `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// Slice 05 part 2 (spec 2026-11-29-send-email-design, "When an email is sent automatically",
// "Every way sending stops", "First switch-on", "Part 2 decisions"): one rules function,
// post_email_block, returns the first failing rule as a code, or null when an automatic email
// may go out now. post_email_pending is true when that is null or a hold code; the posts reads
// show the code as "emailReason". Rules 1-5 keep their meaning from post_email_pending
// (20261127T1818_post_rescue_fixes).
//
// Sends are counted (rules 10-12) over email_sends rows that went out or may have: status
// 'sent', or 'failed' with "maybeSent"; automatic and hand alike. A row is timed by
// COALESCE("sentAt", "claimedAt") (a maybe-sent row has no sentAt; claimedAt is when it may have
// gone out). Every window rolls.

// JavaScript's whitespace (what String.prototype.trim strips), as in normalize_email_address
// (20261129T0253_email_setup): {name} is users.name trimmed the way the engine trims it.
const ws = String.raw`\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff`;

// The codes that hold a role (it stays Email pending and is sent once the hold clears); every
// other code means never emailed automatically. False for null.
const emailBlockIsHold = String.raw`CREATE OR REPLACE FUNCTION public.email_block_is_hold(code text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(code IN ('sending_off', 'paused', 'burst', 'no_gmail', 'no_resume',
                           'missing_name', 'missing_linkedin', 'address_today', 'address_week',
                           'daily_cap', 'group_pending'), false);
$function$;
REVOKE EXECUTE ON FUNCTION public.email_block_is_hold(text) FROM PUBLIC, anon, authenticated;`;

// The placeholders DEFAULT_TEMPLATE (libs/email/src/template.ts) uses, in first-use order: the
// one fact about it the rules need. apps/db-tests compares it with usedPlaceholders(DEFAULT_TEMPLATE),
// so a change to the default template fails CI until this follows.
const emailDefaultPlaceholders = String.raw`CREATE OR REPLACE FUNCTION public.email_default_placeholders()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT ARRAY['role', 'linkedin', 'name']::text[];
$function$;
REVOKE EXECUTE ON FUNCTION public.email_default_placeholders() FROM PUBLIC, anon, authenticated;`;

// "Which profile": among the user's published profiles qualified for the job after reviews
// (an approved review counts, as in match_details' reviewChoice), the first in
// email_settings."profileOrder", else the oldest. Null when none qualifies.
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
   ORDER BY array_position(s."profileOrder", pr.id) NULLS LAST, pr."createdAt", pr.id
   LIMIT 1;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_profile_for(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

// The rules, checked in this order; the first that fails is returned. Never codes first (the
// role is not emailed automatically, it shows in Matches with the reason), then hold codes (it
// stays Email pending). Rule numbers are the spec's.
const postEmailBlock = String.raw`CREATE OR REPLACE FUNCTION public.post_email_block(p_user uuid, p_job uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_first_seen timestamptz;
  v_posted timestamptz;
  v_post uuid;
  v_post_sources jsonb;
  v_prompt_hash text;
  v_schema_version int;
  v_model text;
  v_profile uuid;
  v_to text;
  v_sending_on boolean;
  v_gate_prompt_hash text;
  v_gate_schema_version int;
  v_gate_model text;
  v_first_on timestamptz;
  v_conn_status text;
  v_conn_expires timestamptz;
  v_sending_since timestamptz;
  v_paused boolean;
  v_paused_reason text;
  v_cap int;
  v_title text;
  v_kind text;
  v_seniority text;
  v_stack text[];
  v_template text;
  v_uses text[];
  v_today int;
  v_week int;
BEGIN
  -- Rule 1: an active, unarchived post role whose post's current extraction is hiring and sure.
  SELECT j."firstSeenAt", j."postedAt", p.id, p."postSources",
         e."promptHash", e."schemaVersion", e."extractionModel"
    INTO v_first_seen, v_posted, v_post, v_post_sources,
         v_prompt_hash, v_schema_version, v_model
    FROM public.normalized_jobs j
    JOIN public.normalized_jobs p ON p.id = j."parentJobId"
    JOIN public.job_extractions e ON e.id = p."currentExtractionId" AND e."docType" = 'post'
   WHERE j.id = p_job AND j.kind = 'post_role' AND j.status = 'active'
     AND j."processingStatus" IS DISTINCT FROM 'archived'
     AND e.verdict = 'hiring' AND e."verdictConfidence" = 'sure';
  IF NOT FOUND THEN
    RETURN 'not_sure';
  END IF;

  -- Rule 2: qualified for one of the user's published profiles; the first-ranked one is the
  -- profile the email would use (its resume and template, below).
  v_profile := public.email_profile_for(p_user, p_job);
  IF v_profile IS NULL THEN
    RETURN 'not_qualified';
  END IF;

  -- Rule 3: the role states a contact email (one that normalizes: the rules compare it).
  v_to := public.normalize_email_address(public.post_role_contact_email(p_job));
  IF v_to IS NULL THEN
    RETURN 'no_email';
  END IF;

  -- Rule 4: no live rescue of the role, or of its post (a Junk rescue covers its roles).
  IF EXISTS (SELECT 1 FROM public.post_rescues r
              WHERE r."userId" = p_user AND r."jobId" IN (p_job, v_post)
                AND r."undoneAt" IS NULL) THEN
    RETURN 'rescued';
  END IF;

  -- Rule 5: no decision on the role's linked group, and at most one email per group: no other
  -- job of the group (a role of another post whose apply links resolve to the same listing) has
  -- a sent or maybe-sent email. One in flight there holds this role instead (group_pending,
  -- below with the holds, so every never code still wins over it).
  IF public.group_decision_status(p_user, p_job) IS NOT NULL THEN
    RETURN 'group_decided';
  END IF;
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."jobId" <> p_job
                AND s."jobId" IN (SELECT public.job_link_group(p_job))
                AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))) THEN
    RETURN 'group_decided';
  END IF;

  -- Rule 6: no blocked author among the post's author keys.
  IF EXISTS (SELECT 1 FROM public.blocked_authors b
              WHERE b."userId" = p_user
                AND b."authorKey" = ANY (public.post_author_keys(v_post_sources))) THEN
    RETURN 'blocked_author';
  END IF;

  -- Rule 7: not a blocked address (stored normalized).
  IF EXISTS (SELECT 1 FROM public.blocked_addresses a
              WHERE a."userId" = p_user AND a.address = v_to) THEN
    RETURN 'blocked_address';
  END IF;

  -- Rule 8: one email per post: no other role of the post is pending, sending, sent or maybe
  -- sent. This role's own row is not a block.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."postJobId" = v_post AND s."jobId" <> p_job
                AND (s.status IN ('pending', 'sending', 'sent') OR s."maybeSent")) THEN
    RETURN 'post_emailed';
  END IF;

  -- This role's own email is settled: sent, failed, skipped or cancelled, it can no longer be
  -- emailed automatically. Its own pending or sending row is not a block (the claim re-checks).
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."jobId" = p_job
                AND s.status IN ('sent', 'failed', 'skipped', 'cancelled')) THEN
    RETURN 'email_settled';
  END IF;

  -- Rule 14: the role's match webhook never went out.
  IF EXISTS (SELECT 1 FROM public.webhook_deliveries d
              WHERE d."userId" = p_user AND d."jobId" = p_job AND d.kind = 'match'
                AND d.trigger IN ('decision', 'review')) THEN
    RETURN 'webhook_sent';
  END IF;

  -- Rule 9, first switch-on: the kill switch was on once, and the role was first seen at or
  -- after the user's sendingSince (null: not switched on; no connection: never connected).
  SELECT r."sendingOn", r."gatePromptHash", r."gateSchemaVersion", r."gateModel", r."firstOnAt"
    INTO v_sending_on, v_gate_prompt_hash, v_gate_schema_version, v_gate_model, v_first_on
    FROM public.email_runtime r WHERE r.id = 1;
  SELECT g.status, g."expiresAt", g."sendingSince"
    INTO v_conn_status, v_conn_expires, v_sending_since
    FROM public.gmail_connections g WHERE g."userId" = p_user;
  IF v_first_on IS NULL OR v_sending_since IS NULL OR v_first_seen < v_sending_since THEN
    RETURN 'not_switched_on';
  END IF;

  -- Rule 9, fresh: posted less than 3 days ago; no postedAt is too old.
  IF v_posted IS NULL OR v_posted <= now() - interval '3 days' THEN
    RETURN 'too_old';
  END IF;

  -- The kill switch pins the extraction key: while sending is on, the post's current extraction
  -- must be the one the eval passed on.
  IF COALESCE(v_sending_on, false)
     AND (v_prompt_hash, v_schema_version, v_model)
         IS DISTINCT FROM (v_gate_prompt_hash, v_gate_schema_version, v_gate_model) THEN
    RETURN 'old_extraction';
  END IF;

  -- Rule 10: no email to this address about the same role in the last 7 days.
  SELECT f.title, f."roleKind", f.seniority, f."mainStack"
    INTO v_title, v_kind, v_seniority, v_stack
    FROM public.email_role_facts(p_job) f;
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."toNormalized" = v_to
                AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
                AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '7 days'
                AND public.email_same_role(s."titleKey", s."roleKind", s.seniority, s."mainStack",
                                           public.email_title_key(v_title), v_kind, v_seniority,
                                           v_stack)) THEN
    RETURN 'same_role';
  END IF;

  -- Holds from here on. Rule 5, in flight: another job of the linked group has a sending email,
  -- or a pending one ahead of this role's own live row by ("createdAt", id) (any pending one
  -- when this role has none). The first in that order goes; if it is sent, its applied
  -- decision turns the rest into group_decided, otherwise the next one goes. Two pending rows
  -- never hold each other.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."jobId" <> p_job
                AND s."jobId" IN (SELECT public.job_link_group(p_job))
                AND (s.status = 'sending'
                     OR (s.status = 'pending'
                         AND NOT EXISTS (SELECT 1 FROM public.email_sends o
                                          WHERE o."userId" = p_user AND o."jobId" = p_job
                                            AND o.status IN ('pending', 'sending')
                                            AND (o."createdAt", o.id) < (s."createdAt", s.id))))) THEN
    RETURN 'group_pending';
  END IF;

  -- Rule 13, the stops: the kill switch, the user's pause, the burst guard's pause, Gmail, the
  -- chosen profile's resume.
  IF NOT COALESCE(v_sending_on, false) THEN
    RETURN 'sending_off';
  END IF;
  SELECT s.paused, s."pausedReason", s."dailyCap"
    INTO v_paused, v_paused_reason, v_cap
    FROM public.email_settings s WHERE s."userId" = p_user;
  IF COALESCE(v_paused, false) AND v_paused_reason IS DISTINCT FROM 'burst' THEN
    RETURN 'paused';
  END IF;
  IF COALESCE(v_paused, false) THEN
    RETURN 'burst';
  END IF;
  IF v_conn_status = 'revoked' OR v_conn_expires <= now() THEN
    RETURN 'no_gmail';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles pr
                  WHERE pr.id = v_profile AND pr."resumeKey" IS NOT NULL) THEN
    RETURN 'no_resume';
  END IF;

  -- The template in use (the profile's override, else the user's, else DEFAULT_TEMPLATE) has
  -- a value for each of {name} and {linkedin} it uses. Full validation is the engine's.
  SELECT t.subject || E'\n' || t.body INTO v_template
    FROM public.email_templates t
   WHERE t."userId" = p_user AND (t."profileId" = v_profile OR t."profileId" IS NULL)
   ORDER BY t."profileId" IS NULL
   LIMIT 1;
  v_uses := CASE WHEN v_template IS NULL THEN public.email_default_placeholders()
                 ELSE ARRAY(SELECT x FROM unnest(ARRAY['name', 'linkedin']) x
                             WHERE position('{' || x || '}' IN v_template) > 0) END;
  IF 'name' = ANY (v_uses) AND NOT EXISTS (
       SELECT 1 FROM public.users u
        WHERE u.id = p_user
          AND regexp_replace(COALESCE(u.name, ''), '^[${ws}]+|[${ws}]+$', '', 'g') <> '') THEN
    RETURN 'missing_name';
  END IF;
  -- {linkedin}: the primary LinkedIn contact, else the oldest.
  IF 'linkedin' = ANY (v_uses) AND COALESCE((
       SELECT regexp_replace(c.value, '^[${ws}]+|[${ws}]+$', '', 'g')
         FROM public.contacts c
        WHERE c."userId" = p_user AND c.kind = 'linkedin'
        ORDER BY c."isPrimary" DESC, c."createdAt", c.id
        LIMIT 1), '') = '' THEN
    RETURN 'missing_linkedin';
  END IF;

  -- Rule 11: at most 1 email to this address in 24 hours and 5 in 7 days.
  SELECT count(*) FILTER (WHERE COALESCE(s."sentAt", s."claimedAt") > now() - interval '24 hours'),
         count(*)
    INTO v_today, v_week
    FROM public.email_sends s
   WHERE s."userId" = p_user AND s."toNormalized" = v_to
     AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
     AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '7 days';
  IF v_today >= 1 THEN
    RETURN 'address_today';
  END IF;
  IF v_week >= 5 THEN
    RETURN 'address_week';
  END IF;

  -- Rule 12: at most the user's daily cap (default 50) in 24 hours, across their profiles.
  IF (SELECT count(*) FROM public.email_sends s
       WHERE s."userId" = p_user
         AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
         AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '24 hours')
     >= COALESCE(v_cap, 50) THEN
    RETURN 'daily_cap';
  END IF;

  RETURN NULL;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.post_email_block(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

// post_email_pending (20261127T1818_post_rescue_fixes): sendable now, or held.
const postEmailPending = String.raw`CREATE OR REPLACE FUNCTION public.post_email_pending(p_user uuid, p_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_code text := public.post_email_block(p_user, p_job);
BEGIN
  RETURN v_code IS NULL OR public.email_block_is_hold(v_code);
END
$function$;
REVOKE EXECUTE ON FUNCTION public.post_email_pending(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

// "emailReason" for the posts reads: the block code of a qualified post role (null when it is
// sendable, or not qualified: only not_sure comes before not_qualified, so that one needs the
// profile check). Reads eb.code, the one post_email_block call per row.
const emailReason = String.raw`CASE WHEN eb.code = 'not_qualified' THEN NULL
            WHEN eb.code = 'not_sure' AND public.email_profile_for(me.uid, j.id) IS NULL THEN NULL
            ELSE eb.code END`;

// post_list_extras (20261127T1619_post_reads): "emailReason"; "emailPending" from the same
// post_email_block call. A new column changes the return type, so it is dropped and re-created.
const postListExtras = String.raw`DROP FUNCTION IF EXISTS public.post_list_extras(uuid[]);
CREATE FUNCTION public.post_list_extras(p_job_ids uuid[])
 RETURNS TABLE("jobId" uuid, "emailPending" boolean, "emailReason" text, "applyKinds" text[], "authorName" text, "authorUrl" text, "authorKey" text, rescued boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH me AS (SELECT auth.uid() AS uid),
ids AS (
  SELECT u.id, min(u.ord) AS ord FROM unnest(p_job_ids) WITH ORDINALITY u(id, ord) GROUP BY u.id
)
SELECT j.id,
       CASE WHEN j.kind = 'post_role'
            THEN eb.code IS NULL OR public.email_block_is_hold(eb.code) ELSE false END,
       ${emailReason},
       CASE WHEN j.kind = 'post_role' THEN ARRAY(
         SELECT k.kind FROM jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(role.entry->'howToApply'->'kinds') = 'array'
                THEN role.entry->'howToApply'->'kinds' ELSE '[]'::jsonb END) WITH ORDINALITY k(kind, ord)
          ORDER BY k.ord) END,
       au.a->>'name', au.a->>'profileUrl', au.a->>'key',
       rs.live
  FROM me
  CROSS JOIN ids
  JOIN public.normalized_jobs j ON j.id = ids.id AND j.kind IN ('post', 'post_role')
  JOIN public.normalized_jobs p ON p.id = COALESCE(j."parentJobId", j.id)
  LEFT JOIN public.job_extractions e ON e.id = p."currentExtractionId" AND e."docType" = 'post'
  LEFT JOIN LATERAL (
    SELECT r.value AS entry
      FROM jsonb_array_elements(
        CASE WHEN j.kind = 'post_role' AND jsonb_typeof(e.data->'roles') = 'array'
             THEN e.data->'roles' ELSE '[]'::jsonb END) r(value)
     WHERE r.value->>'roleKey' = j."roleKey"
     LIMIT 1) role ON true
  CROSS JOIN LATERAL (SELECT public.post_author_of(p."postSources") AS a) au
  CROSS JOIN LATERAL (SELECT EXISTS (
    SELECT 1 FROM public.post_rescues r
     WHERE r."userId" = me.uid AND r."jobId" = j.id AND r."undoneAt" IS NULL) AS live) rs
  CROSS JOIN LATERAL (SELECT CASE WHEN j.kind = 'post_role'
                                  THEN public.post_email_block(me.uid, j.id) END AS code) eb
 WHERE rs.live
    OR EXISTS (SELECT 1 FROM public.job_matches m WHERE m."userId" = me.uid AND m."jobId" = j.id)
 ORDER BY ids.ord
$function$;
REVOKE EXECUTE ON FUNCTION public.post_list_extras(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_list_extras(uuid[]) TO authenticated;`;

// post_details (20261127T1818_post_rescue_fixes): "emailReason", as post_list_extras.
const postDetails = String.raw`DROP FUNCTION IF EXISTS public.post_details(uuid);
CREATE FUNCTION public.post_details(p_job_id uuid)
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
       ${emailReason},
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
           AND EXISTS (SELECT 1 FROM public.job_matches m
                        WHERE m."userId" = me.uid AND m."jobId" = g.id))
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
 WHERE EXISTS (SELECT 1 FROM public.job_matches m WHERE m."userId" = me.uid AND m."jobId" = j.id)
    OR EXISTS (SELECT 1 FROM public.post_rescues r
                WHERE r."userId" = me.uid AND r."jobId" = j.id AND r."undoneAt" IS NULL)
    OR (j.kind = 'post' AND EXISTS (
          SELECT 1 FROM public.post_junk_rows(me.uid, now() - interval '30 days', j.id)))
$function$;
REVOKE EXECUTE ON FUNCTION public.post_details(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_details(uuid) TO authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.post_email_block',
        invariantId: 'post-email-block',
        label:
          'post_email_block and the sending rules; post_email_pending, post_list_extras and post_details read it',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'email_sends',
          },
        },
        precheck: [],
        execute: [
          { description: 'create email_block_is_hold', sql: emailBlockIsHold },
          {
            description: 'create email_default_placeholders',
            sql: emailDefaultPlaceholders,
          },
          { description: 'create email_profile_for', sql: emailProfileFor },
          { description: 'create post_email_block', sql: postEmailBlock },
          {
            description: 'replace post_email_pending: read post_email_block',
            sql: postEmailPending,
          },
          {
            description: 'replace post_list_extras: "emailReason"',
            sql: postListExtras,
          },
          {
            description: 'replace post_details: "emailReason"',
            sql: postDetails,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
