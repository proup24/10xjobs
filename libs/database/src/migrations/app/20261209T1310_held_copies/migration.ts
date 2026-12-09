#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/28ffc6cfd53a808aaefb0088d873ae842a863c256f0f0cf91527d7d058f5fffe/contract';
import endContract from '../../snapshots/28ffc6cfd53a808aaefb0088d873ae842a863c256f0f0cf91527d7d058f5fffe/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/3917c93cedd58cdf6155b3d20139a66b03df9ae02c0b5b551f3d6a9934cbe80b/contract';
import startContract from '../../snapshots/3917c93cedd58cdf6155b3d20139a66b03df9ae02c0b5b551f3d6a9934cbe80b/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  lit,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// NOTE: advancing the `db` ref in ../refs/db.json writes `invariants: []`; re-add every earlier
// invariant and the one of this migration (held-copies-functions).
//
// Held copies (spec 2026-12-09-held-copies-design): a post role covered by an email already sent
// (or queued, or held) is held as `covered`, never emailed automatically. The planned changes come
// first: email_sends.confirmed (the warning codes a hand send confirmed) and the live-row unique
// index moves from one per post (email_sends_live_post) to one per role (email_sends_live_job);
// the per-post advisory lock stays. Then the functions, in one raw op:
// - email_covering (new, engine-only): the email that covers a role, as jsonb, or null. A sibling
//   (another role of the post, any time) or a copy (same normalized address and title key, created
//   within 7 days of the role's postedAt, else firstSeenAt, either side, not tied to now), sent,
//   maybe sent, pending, sending or held. Nothing covers a role whose own email went out; a role
//   with its own pending, sending or held row is covered only by an older row ("createdAt", id).
//   The newest sent one is shown, else the newest other one.
// - email_same_role (new 2-argument form): equal title keys; a null on either side is false.
// - post_email_block (20261205T0025_post_send_fit): rule 8's post_emailed and post_held become
//   covered (email_covering); rule 10 calls the 2-argument email_same_role; rules 10 and 11 leave
//   out a row created after the role's own pending or sending row when its confirmed warnings
//   excuse that rule (rule 10: same_role, covered; rule 11: address_today, address_week, covered).
// - email_hand_warnings (new, engine-only): the hand-send warnings, in order: covered (its
//   email_covering), same_role, address_today (both also count queued rows created before the
//   hand row), address_week (sent and maybe sent only). Every count leaves out the covering row.
// - email_hand_block (20261202T1611_drop_burst_guard): dropped and created with p_confirm and
//   p_row. Hard refusals first (not_in_post, the stops, missing_*, blocked_*, daily_cap,
//   group_decided), then the first warning not in p_confirm.
// - email_hand_options (20261205T0026_post_send_fit_hand): a covered role too.
// - email_hand_send (20261205T0026_post_send_fit_hand): dropped and created with p_confirm; a
//   covered role too; post_emailed and post_held go (covered is a warning); a warning answers
//   { ok: false, reason, warning: true, warnings }; the row stores the confirmed warning codes; the
//   role's own live row answers role_emailed.
// - email_claim (20261205T0026_post_send_fit_hand): a hand row passes its confirmed codes and id.
// - post_list_extras (20261130T0210_post_email_block) and post_details
//   (20261130T0918_channel_switch_gates): dropped and created with a trailing covering jsonb, the
//   covering email of a covered role (email_covering), else null; grants kept.
// - the 8-argument email_same_role (20261130T0155_email_sends) is dropped last: email_hand_block
//   was its last caller.

// JavaScript's whitespace, as in 20261129T0253_email_setup.
const ws = String.raw`\t\n\v\f\r    -     　﻿`;

const emailCovering = String.raw`CREATE OR REPLACE FUNCTION public.email_covering(p_user uuid, p_job uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_post uuid;
  v_posted timestamptz;
  v_to text;
  v_key text;
  v_own_created timestamptz;
  v_own_id uuid;
  e public.email_sends%ROWTYPE;
BEGIN
  -- The role's post, or the job itself for a post (a rescued Junk post): its roles' emails are
  -- siblings.
  SELECT COALESCE(j."parentJobId", j.id), COALESCE(j."postedAt", j."firstSeenAt")
    INTO v_post, v_posted
    FROM public.normalized_jobs j WHERE j.id = p_job;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- The role's own email went out: nothing covers it (post_email_block reads email_settled).
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."jobId" = p_job
                AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))) THEN
    RETURN NULL;
  END IF;

  -- The role's own live row (at most one: email_sends_live_job): only an older row covers it.
  SELECT s."createdAt", s.id INTO v_own_created, v_own_id
    FROM public.email_sends s
   WHERE s."userId" = p_user AND s."jobId" = p_job AND s.status IN ('pending', 'sending', 'held')
   ORDER BY s."createdAt", s.id
   LIMIT 1;

  v_to := public.normalize_email_address(public.post_role_contact_email(p_job));
  v_key := public.email_title_key((SELECT f.title FROM public.email_role_facts(p_job) f));

  SELECT s.* INTO e
    FROM public.email_sends s
   WHERE s."userId" = p_user AND s."jobId" <> p_job
     AND (s.status IN ('sent', 'pending', 'sending', 'held')
          OR (s.status = 'failed' AND s."maybeSent"))
     AND (s."postJobId" = v_post
          OR (s."toNormalized" = v_to AND s."titleKey" = v_key
              AND s."createdAt" BETWEEN v_posted - interval '7 days'
                                    AND v_posted + interval '7 days'))
     AND (v_own_id IS NULL OR (s."createdAt", s.id) < (v_own_created, v_own_id))
   ORDER BY (s.status = 'sent' OR s.status = 'failed') DESC,
            CASE WHEN s.status IN ('sent', 'failed') THEN COALESCE(s."sentAt", s."claimedAt") END
              DESC NULLS LAST,
            s."createdAt" DESC, s.id DESC
   LIMIT 1;
  IF e.id IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'id', e.id,
    'jobId', e."jobId",
    'postJobId', e."postJobId",
    'kind', CASE WHEN e."postJobId" = v_post THEN 'sibling' ELSE 'copy' END,
    'status', CASE WHEN e.status IN ('sent', 'failed') THEN 'sent'
                   WHEN e.status = 'held' THEN 'held'
                   ELSE 'queued' END,
    'at', COALESCE(e."sentAt", e."claimedAt", e."createdAt"),
    'title', e."roleTitle",
    'address', e."toAddress",
    'authorName', (SELECT public.post_author_of(p."postSources") ->> 'name'
                     FROM public.normalized_jobs p WHERE p.id = e."postJobId"));
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_covering(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

// Two roles are the same when their title keys match (a null on either side: false).
const emailSameRole = String.raw`CREATE OR REPLACE FUNCTION public.email_same_role(a_title_key text, b_title_key text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(a_title_key = b_title_key, false);
$function$;
REVOKE EXECUTE ON FUNCTION public.email_same_role(text, text) FROM PUBLIC, anon, authenticated;`;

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
  v_fit text;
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
  v_cap int;
  v_title text;
  v_own_created timestamptz;
  v_own_id uuid;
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

  -- Rule 2: qualified for one of the user's published profiles; the first-ranked one (those that
  -- fit first, email_profile_fit) is the profile the email would use (its resume and template,
  -- below), and v_fit its fit code (null when it fits).
  SELECT f."profileId", f.fit INTO v_profile, v_fit
    FROM public.email_profile_fit(p_user, p_job) f;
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

  -- Rule 8: covered: an email of the user's already covers the role (email_covering): another
  -- role of the post, or a copy of the ad on another post (same address and title, posted within
  -- 7 days of it), sent, maybe sent, queued or held. Never a hold: the role is never emailed
  -- automatically, and the page shows it with the covering email.
  IF public.email_covering(p_user, p_job) IS NOT NULL THEN
    RETURN 'covered';
  END IF;

  -- This role's own email is settled: held, sent, failed, skipped or cancelled, it can no longer be
  -- emailed automatically. Its own pending or sending row is not a block (the claim re-checks).
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."jobId" = p_job
                AND s.status IN ('sent', 'failed', 'skipped', 'cancelled', 'held')) THEN
    RETURN 'email_settled';
  END IF;

  -- The send fit: the chosen profile's location and lead technology (email_send_fit), after
  -- every code that explains itself and before the rest. Never a hold.
  IF v_fit IS NOT NULL THEN
    RETURN v_fit;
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

  -- This role's own pending or sending row, if any. Rules 10 and 11 leave out a row created after
  -- it whose confirmed warnings excuse that rule (rule 10: same_role or covered; rule 11:
  -- address_today, address_week or covered): a hand Send anyway the user confirmed never stops
  -- the older queued email it was warned about (both go), but a confirmation excuses only its own
  -- warning.
  SELECT s."createdAt", s.id INTO v_own_created, v_own_id
    FROM public.email_sends s
   WHERE s."userId" = p_user AND s."jobId" = p_job AND s.status IN ('pending', 'sending')
   ORDER BY s."createdAt", s.id
   LIMIT 1;

  -- Rule 10: no email to this address about the same role (title) in the last 7 days.
  SELECT f.title INTO v_title FROM public.email_role_facts(p_job) f;
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."toNormalized" = v_to
                AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
                AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '7 days'
                AND NOT (v_own_id IS NOT NULL
                         AND s.confirmed && ARRAY['same_role', 'covered']
                         AND (s."createdAt", s.id) > (v_own_created, v_own_id))
                AND public.email_same_role(s."titleKey", public.email_title_key(v_title))) THEN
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

  -- Rule 13, the stops: the kill switch, the user's pause, Gmail, the chosen profile's resume.
  IF NOT COALESCE(v_sending_on, false) THEN
    RETURN 'sending_off';
  END IF;
  SELECT s.paused, s."dailyCap"
    INTO v_paused, v_cap
    FROM public.email_settings s WHERE s."userId" = p_user;
  IF COALESCE(v_paused, false) THEN
    RETURN 'paused';
  END IF;
  IF v_conn_status = 'revoked' OR v_conn_expires <= now() THEN
    RETURN 'no_gmail';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles pr
                  WHERE pr.id = v_profile AND pr."resumeKey" IS NOT NULL) THEN
    RETURN 'no_resume';
  END IF;

  -- The English template in use (the profile's override, else the user's, else DEFAULT_TEMPLATE):
  -- the template that language-aware sending (Task 7) falls back to. {name} and {linkedin} need a
  -- value only when they sit outside an optional [[ ]] part (requiredPlaceholders). Full
  -- validation is the engine's.
  SELECT t.subject || E'\n' || t.body INTO v_template
    FROM public.email_templates t
   WHERE t."userId" = p_user AND t.language = 'en'
     AND (t."profileId" = v_profile OR t."profileId" IS NULL)
   ORDER BY t."profileId" IS NULL
   LIMIT 1;
  v_uses := ARRAY(SELECT x FROM unnest(public.email_template_placeholders(
                     COALESCE(v_template, public.email_default_template_text()), true)) x
                   WHERE x IN ('name', 'linkedin'));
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
     AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '7 days'
     AND NOT (v_own_id IS NOT NULL
              AND s.confirmed && ARRAY['address_today', 'address_week', 'covered']
              AND (s."createdAt", s.id) > (v_own_created, v_own_id));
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

// The hand-send warnings for p_address and the typed p_title, in order: covered (with its
// email_covering), same_role and address_today (with the newest counted row's time),
// address_week. same_role and address_today also count the user's pending and sending rows,
// those created before the hand row p_row (every one when p_row is null); address_week counts sent
// and maybe-sent rows only. Every count leaves out the covering row and p_row itself.
const emailHandWarnings = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_warnings(
  p_user uuid, p_job uuid, p_address text, p_title text, p_row uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_to text := public.normalize_email_address(p_address);
  v_key text := public.email_title_key(p_title);
  v_covering jsonb := public.email_covering(p_user, p_job);
  v_skip uuid;
  v_row_created timestamptz;
  v_out jsonb := '[]'::jsonb;
  v_at timestamptz;
  v_week int;
BEGIN
  v_skip := (v_covering ->> 'id')::uuid;
  IF p_row IS NOT NULL THEN
    SELECT s."createdAt" INTO v_row_created FROM public.email_sends s WHERE s.id = p_row;
  END IF;
  IF v_covering IS NOT NULL THEN
    v_out := v_out || jsonb_build_array(jsonb_build_object('code', 'covered',
                                                           'covering', v_covering));
  END IF;

  -- same_role: a sent or maybe-sent email to the address about the same title in 7 days, or a
  -- queued one.
  SELECT max(COALESCE(s."sentAt", s."claimedAt", s."createdAt")) INTO v_at
    FROM public.email_sends s
   WHERE s."userId" = p_user AND s."toNormalized" = v_to
     AND s.id IS DISTINCT FROM v_skip AND s.id IS DISTINCT FROM p_row
     AND (((s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
           AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '7 days')
          OR (s.status IN ('pending', 'sending')
              AND (p_row IS NULL OR (s."createdAt", s.id) < (v_row_created, p_row))))
     AND public.email_same_role(s."titleKey", v_key);
  IF v_at IS NOT NULL THEN
    v_out := v_out || jsonb_build_array(jsonb_build_object('code', 'same_role', 'at', v_at));
  END IF;

  -- address_today: a sent or maybe-sent email to the address in 24 hours, or a queued one.
  SELECT max(COALESCE(s."sentAt", s."claimedAt", s."createdAt")) INTO v_at
    FROM public.email_sends s
   WHERE s."userId" = p_user AND s."toNormalized" = v_to
     AND s.id IS DISTINCT FROM v_skip AND s.id IS DISTINCT FROM p_row
     AND (((s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
           AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '24 hours')
          OR (s.status IN ('pending', 'sending')
              AND (p_row IS NULL OR (s."createdAt", s.id) < (v_row_created, p_row))));
  IF v_at IS NOT NULL THEN
    v_out := v_out || jsonb_build_array(jsonb_build_object('code', 'address_today', 'at', v_at));
  END IF;

  -- address_week: 5 sent or maybe-sent emails to the address in 7 days.
  SELECT count(*) INTO v_week
    FROM public.email_sends s
   WHERE s."userId" = p_user AND s."toNormalized" = v_to
     AND s.id IS DISTINCT FROM v_skip AND s.id IS DISTINCT FROM p_row
     AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
     AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '7 days';
  IF v_week >= 5 THEN
    v_out := v_out || jsonb_build_array(jsonb_build_object('code', 'address_week'));
  END IF;

  RETURN v_out;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_warnings(uuid, uuid, text, text, uuid)
  FROM PUBLIC, anon, authenticated;`;

const emailHandBlock = String.raw`DROP FUNCTION public.email_hand_block(uuid, uuid, text, uuid, text);
CREATE OR REPLACE FUNCTION public.email_hand_block(
  p_user uuid, p_job uuid, p_address text, p_profile uuid, p_title text,
  p_confirm text[] DEFAULT '{}', p_row uuid DEFAULT NULL)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_to text := public.normalize_email_address(p_address);
  v_post_sources jsonb;
  v_paused boolean;
  v_cap int;
  v_connected boolean := false;
  v_conn_status text;
  v_conn_expires timestamptz;
  v_template text;
  v_uses text[];
  v_warning text;
BEGIN
  -- The address is one of the post's (compared normalized).
  IF v_to IS NULL OR NOT EXISTS (
       SELECT 1 FROM unnest(public.email_post_addresses(p_job)) a(address)
        WHERE public.normalize_email_address(a.address) = v_to) THEN
    RETURN 'not_in_post';
  END IF;

  -- The stops: the kill switch, the user's pause, Gmail, the resume.
  IF NOT public.email_sending_on() THEN
    RETURN 'sending_off';
  END IF;
  SELECT s.paused, s."dailyCap"
    INTO v_paused, v_cap
    FROM public.email_settings s WHERE s."userId" = p_user;
  IF COALESCE(v_paused, false) THEN
    RETURN 'paused';
  END IF;
  SELECT true, g.status, g."expiresAt" INTO v_connected, v_conn_status, v_conn_expires
    FROM public.gmail_connections g WHERE g."userId" = p_user;
  IF NOT COALESCE(v_connected, false) OR v_conn_status = 'revoked' OR v_conn_expires <= now() THEN
    RETURN 'no_gmail';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles pr
                  WHERE pr.id = p_profile AND pr."userId" = p_user
                    AND pr."resumeKey" IS NOT NULL) THEN
    RETURN 'no_resume';
  END IF;

  -- The English template in use (the profile's override, else the user's, else DEFAULT_TEMPLATE);
  -- {name} and {linkedin} need a value only outside an optional [[ ]] part, as in post_email_block.
  SELECT t.subject || E'\n' || t.body INTO v_template
    FROM public.email_templates t
   WHERE t."userId" = p_user AND t.language = 'en'
     AND (t."profileId" = p_profile OR t."profileId" IS NULL)
   ORDER BY t."profileId" IS NULL
   LIMIT 1;
  v_uses := ARRAY(SELECT x FROM unnest(public.email_template_placeholders(
                     COALESCE(v_template, public.email_default_template_text()), true)) x
                   WHERE x IN ('name', 'linkedin'));
  IF 'name' = ANY (v_uses) AND NOT EXISTS (
       SELECT 1 FROM public.users u
        WHERE u.id = p_user
          AND regexp_replace(COALESCE(u.name, ''), '^[${ws}]+|[${ws}]+$', '', 'g') <> '') THEN
    RETURN 'missing_name';
  END IF;
  IF 'linkedin' = ANY (v_uses) AND COALESCE((
       SELECT regexp_replace(c.value, '^[${ws}]+|[${ws}]+$', '', 'g')
         FROM public.contacts c
        WHERE c."userId" = p_user AND c.kind = 'linkedin'
        ORDER BY c."isPrimary" DESC, c."createdAt", c.id
        LIMIT 1), '') = '' THEN
    RETURN 'missing_linkedin';
  END IF;

  -- No blocked author among the post's author keys; not a blocked address (stored normalized).
  SELECT p."postSources" INTO v_post_sources
    FROM public.normalized_jobs j
    JOIN public.normalized_jobs p ON p.id = COALESCE(j."parentJobId", j.id)
   WHERE j.id = p_job;
  IF EXISTS (SELECT 1 FROM public.blocked_authors b
              WHERE b."userId" = p_user
                AND b."authorKey" = ANY (public.post_author_keys(v_post_sources))) THEN
    RETURN 'blocked_author';
  END IF;
  IF EXISTS (SELECT 1 FROM public.blocked_addresses a
              WHERE a."userId" = p_user AND a.address = v_to) THEN
    RETURN 'blocked_address';
  END IF;

  -- The user's daily cap in 24 hours.
  IF public.email_counted_sends(p_user, now() - interval '24 hours', now()) >= COALESCE(v_cap, 50) THEN
    RETURN 'daily_cap';
  END IF;

  -- No decision on this job.
  IF EXISTS (SELECT 1 FROM public.job_decisions d
              WHERE d."userId" = p_user AND d."jobId" = p_job) THEN
    RETURN 'group_decided';
  END IF;

  -- The warnings (email_hand_warnings: covered, same_role, address_today, address_week): the
  -- first one the user did not confirm.
  SELECT w ->> 'code' INTO v_warning
    FROM jsonb_array_elements(public.email_hand_warnings(p_user, p_job, p_address, p_title, p_row))
         WITH ORDINALITY x(w, ord)
   WHERE NOT ((w ->> 'code') = ANY (COALESCE(p_confirm, '{}')))
   ORDER BY x.ord
   LIMIT 1;
  RETURN v_warning;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_block(uuid, uuid, text, uuid, text, text[], uuid)
  FROM PUBLIC, anon, authenticated;`;

const emailHandOptions = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_options(p_job uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
BEGIN
  -- post_email_block is NULL for a role that would be emailed automatically: without the
  -- COALESCE, "NULL = 'covered'" would make the whole condition NULL and open the gate.
  IF v_user IS NULL OR NOT (public.email_hand_rescued(v_user, p_job)
                            OR public.post_rescuable(v_user, p_job)
                            OR public.email_hand_fit_blocked(v_user, p_job)
                            OR COALESCE(public.post_email_block(v_user, p_job) = 'covered', false)) THEN
    RAISE EXCEPTION 'not rescued';
  END IF;
  RETURN jsonb_build_object(
    'addresses', to_jsonb(public.email_post_addresses(p_job)),
    'title', (SELECT f.title FROM public.email_role_facts(p_job) f),
    'company', (SELECT j."companyName" FROM public.normalized_jobs j WHERE j.id = p_job),
    'profiles', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', pr.id,
                                          'label', COALESCE(rk.label, pr.position),
                                          'hasResume', pr."resumeKey" IS NOT NULL,
                                          'resumeFilename', pr."resumeFilename")
                       ORDER BY array_position(s."profileOrder", pr.id) NULLS LAST,
                                pr."createdAt", pr.id)
        FROM public.profiles pr
        LEFT JOIN public.role_kinds rk ON rk.code = pr.position
        LEFT JOIN public.email_settings s ON s."userId" = pr."userId"
       WHERE pr."userId" = v_user AND pr.state = 'published'), '[]'::jsonb));
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_options(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_hand_options(uuid) TO authenticated;`;

const emailHandSend = String.raw`DROP FUNCTION public.email_hand_send(uuid, text, text, uuid);
CREATE OR REPLACE FUNCTION public.email_hand_send(
  p_job uuid, p_address text, p_title text, p_profile uuid, p_confirm text[] DEFAULT '{}')
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_title text := regexp_replace(COALESCE(p_title, ''), '^[${ws}]+|[${ws}]+$', '', 'g');
  v_post uuid;
  v_code text;
  v_to text;
  v_kind text;
  v_seniority text;
  v_stack text[];
  v_match uuid;
  v_id uuid;
  v_due timestamptz;
  v_confirm text[];
BEGIN
  -- post_email_block is NULL for a role that would be emailed automatically: without the
  -- COALESCE, "NULL = 'covered'" would make the whole condition NULL and open the gate.
  IF v_user IS NULL OR NOT (public.email_hand_rescued(v_user, p_job)
                            OR public.email_hand_fit_blocked(v_user, p_job)
                            OR COALESCE(public.post_email_block(v_user, p_job) = 'covered', false)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_rescued');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles pr
                  WHERE pr.id = p_profile AND pr."userId" = v_user AND pr.state = 'published') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_profile');
  END IF;
  IF char_length(v_title) NOT BETWEEN 1 AND 200 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_title');
  END IF;
  SELECT COALESCE(j."parentJobId", j.id) INTO v_post FROM public.normalized_jobs j WHERE j.id = p_job;

  -- The next statement takes a fresh snapshot, so a waiter sees the row the holder committed.
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  -- The role already has an email: sent, on its way or held (one live row per role,
  -- email_sends_live_job), or failed but maybe sent (outside the index, and it records no decision,
  -- so it would go again to another address of the post). Checked before the warnings, which
  -- would otherwise count that row.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = v_user AND s."jobId" = p_job
                AND (s.status IN ('pending', 'sending', 'sent', 'held')
                     OR (s.status = 'failed' AND s."maybeSent"))) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'role_emailed');
  END IF;
  v_confirm := ARRAY(SELECT DISTINCT c FROM unnest(COALESCE(p_confirm, '{}')) c
                      WHERE c IN ('covered', 'same_role', 'address_today', 'address_week')
                      ORDER BY c);
  v_code := public.email_hand_block(v_user, p_job, p_address, p_profile, v_title, v_confirm, NULL);
  IF v_code IN ('covered', 'same_role', 'address_today', 'address_week') THEN
    -- A warning: the page asks, then sends again with the codes confirmed.
    RETURN jsonb_build_object(
      'ok', false, 'reason', v_code, 'warning', true,
      'warnings', COALESCE((
        SELECT jsonb_agg(w ORDER BY x.ord)
          FROM jsonb_array_elements(public.email_hand_warnings(v_user, p_job, p_address, v_title,
                                                               NULL)) WITH ORDINALITY x(w, ord)
         WHERE NOT ((w ->> 'code') = ANY (v_confirm))), '[]'::jsonb));
  ELSIF v_code IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', v_code);
  END IF;


  v_to := public.email_post_address_as_written(p_job, p_address);
  SELECT f."roleKind", f.seniority, f."mainStack"
    INTO v_kind, v_seniority, v_stack
    FROM public.email_role_facts(p_job) f;
  SELECT m.id INTO v_match FROM public.job_matches m
   WHERE m."userId" = v_user AND m."jobId" = p_job
   ORDER BY m."profileId" = p_profile DESC, m."createdAt", m.id
   LIMIT 1;
  INSERT INTO public.email_sends
    ("userId", "profileId", "jobId", "postJobId", "matchId", source, status, "toAddress",
     "toNormalized", "roleTitle", "titleKey", "roleKind", seniority, "mainStack", "dueAt",
     confirmed)
  VALUES (v_user, p_profile, p_job, v_post, v_match, 'hand', 'pending', v_to,
          public.normalize_email_address(v_to), v_title, public.email_title_key(v_title), v_kind,
          v_seniority, COALESCE(v_stack, '{}'), now() + interval '30 seconds', v_confirm)
  ON CONFLICT DO NOTHING
  RETURNING id, "dueAt" INTO v_id, v_due;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'role_emailed');
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'dueAt', v_due);
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_send(uuid, text, text, uuid, text[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_hand_send(uuid, text, text, uuid, text[]) TO authenticated;`;

const emailClaim = String.raw`CREATE OR REPLACE FUNCTION public.email_claim(p_id uuid, p_sending_on boolean)
 RETURNS TABLE(result text, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_post uuid;
  r public.email_sends%ROWTYPE;
  v_code text;
  v_posted timestamptz;
  v_profile uuid;
  v_to text;
  v_title text;
  v_kind text;
  v_seniority text;
  v_stack text[];
BEGIN
  SELECT s."userId", s."postJobId" INTO v_user, v_post FROM public.email_sends s WHERE s.id = p_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'none'::text, NULL::text;
    RETURN;
  END IF;
  -- One send at a time per user: every claim of the user's rows waits on this lock. Then the
  -- post's email lock before the row (email_post_lock_key's lock order).
  INSERT INTO public.email_settings ("userId") VALUES (v_user) ON CONFLICT ("userId") DO NOTHING;
  PERFORM 1 FROM public.email_settings s WHERE s."userId" = v_user FOR UPDATE;
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  SELECT * INTO r FROM public.email_sends s WHERE s.id = p_id FOR UPDATE;

  -- 1. Not pending or not due.
  IF r.status <> 'pending' OR r."dueAt" > now() THEN
    RETURN QUERY SELECT 'none'::text, NULL::text;
    RETURN;
  END IF;

  -- 2. Another row of the user is sending.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = r."userId" AND s.status = 'sending' AND s.id <> r.id) THEN
    RETURN QUERY SELECT 'busy'::text, NULL::text;
    RETURN;
  END IF;

  -- 2b. A hand row the user asked for over 24 hours ago never goes out, kill switch or not.
  IF r.source = 'hand' AND now() > r."createdAt" + interval '24 hours' THEN
    UPDATE public.email_sends s SET status = 'skipped', reason = 'too_old', "updatedAt" = now()
     WHERE s.id = r.id;
    RETURN QUERY SELECT 'skipped'::text, 'too_old'::text;
    RETURN;
  END IF;

  -- 3. The engine's kill switch. A hand row is skipped, not held: no hold for a hand send (a
  -- held one could go out hours later with no toast). The user emails again once it is back on.
  IF NOT COALESCE(p_sending_on, false) AND r.source = 'hand' THEN
    UPDATE public.email_sends s SET status = 'skipped', reason = 'sending_off', "updatedAt" = now()
     WHERE s.id = r.id;
    RETURN QUERY SELECT 'skipped'::text, 'sending_off'::text;
    RETURN;
  END IF;
  IF NOT COALESCE(p_sending_on, false) THEN
    UPDATE public.email_sends s SET "dueAt" = now() + interval '1 minute', "updatedAt" = now()
     WHERE s.id = r.id;
    RETURN QUERY SELECT 'held'::text, 'sending_off'::text;
    RETURN;
  END IF;

  -- 4. The row's rules.
  IF r.source = 'hand' THEN
    -- The rescue the send overrides must still be live, or the role still qualified (a role the
    -- send fit held back): otherwise nothing goes out. not_rescued when the user undid a rescue of
    -- the role, else not_qualified.
    IF NOT (public.email_hand_rescued(r."userId", r."jobId")
            OR public.email_profile_for(r."userId", r."jobId") IS NOT NULL) THEN
      v_code := CASE WHEN EXISTS (SELECT 1 FROM public.post_rescues pr
                                   WHERE pr."userId" = r."userId" AND pr."jobId" = r."jobId"
                                     AND pr."undoneAt" IS NOT NULL)
                     THEN 'not_rescued' ELSE 'not_qualified' END;
      UPDATE public.email_sends s SET status = 'skipped', reason = v_code, "updatedAt" = now()
       WHERE s.id = r.id;
      RETURN QUERY SELECT 'skipped'::text, v_code;
      RETURN;
    END IF;
    -- The profile the user chose must still be theirs and published (a deleted one leaves the
    -- row with no profile): no resume to attach otherwise.
    IF r."profileId" IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.profiles pr
          WHERE pr.id = r."profileId" AND pr."userId" = r."userId" AND pr.state = 'published') THEN
      UPDATE public.email_sends s SET status = 'skipped', reason = 'bad_profile', "updatedAt" = now()
       WHERE s.id = r.id;
      RETURN QUERY SELECT 'skipped'::text, 'bad_profile'::text;
      RETURN;
    END IF;
    -- A hand send's rules (email_hand_block); a code skips the row. No hold for a hand send, and
    -- email_settle_webhook settles nothing for a skipped hand row, so no webhook either.
    v_code := public.email_hand_block(r."userId", r."jobId", r."toAddress", r."profileId",
                                      r."roleTitle", r.confirmed, r.id);
    IF v_code IS NOT NULL THEN
      UPDATE public.email_sends s SET status = 'skipped', reason = v_code, "updatedAt" = now()
       WHERE s.id = r.id;
      RETURN QUERY SELECT 'skipped'::text, v_code;
      RETURN;
    END IF;
  ELSE
    v_code := public.post_email_block(r."userId", r."jobId");
    IF v_code IS NOT NULL THEN
      IF public.email_block_is_hold(v_code) THEN
        SELECT j."postedAt" INTO v_posted FROM public.normalized_jobs j WHERE j.id = r."jobId";
        IF v_posted IS NULL OR v_posted <= now() - interval '3 days' THEN
          v_code := 'too_old';
        END IF;
      END IF;
      IF public.email_block_is_hold(v_code) THEN
        UPDATE public.email_sends s SET "dueAt" = now() + interval '1 minute', "updatedAt" = now()
         WHERE s.id = r.id;
        RETURN QUERY SELECT 'held'::text, v_code;
        RETURN;
      END IF;
      UPDATE public.email_sends s SET status = 'skipped', reason = v_code, "updatedAt" = now()
       WHERE s.id = r.id;
      PERFORM public.email_settle_webhook(r.id);
      RETURN QUERY SELECT 'skipped'::text, v_code;
      RETURN;
    END IF;
    -- 4b. Not drafted yet: the engine drafts a row before it claims it, so the writer's Claude
    -- call never runs inside the claim's Gmail bound. Refused as is (no write): the row stays
    -- pending and due, and the engine retries it. not_drafted is a return code only.
    IF r."draftedAt" IS NULL THEN
      RETURN QUERY SELECT 'held'::text, 'not_drafted'::text;
      RETURN;
    END IF;
    -- The rules passed on the current profile, address and facts; the row sends with them.
    v_profile := public.email_profile_for(r."userId", r."jobId");
    v_to := public.post_role_contact_email(r."jobId");
    SELECT f.title, f."roleKind", f.seniority, f."mainStack"
      INTO v_title, v_kind, v_seniority, v_stack
      FROM public.email_role_facts(r."jobId") f;
    UPDATE public.email_sends s
       SET "profileId" = v_profile,
           "matchId" = COALESCE((SELECT m.id FROM public.job_matches m
                                  WHERE m."userId" = r."userId" AND m."jobId" = r."jobId"
                                    AND m."profileId" = v_profile
                                  ORDER BY m."createdAt" LIMIT 1), s."matchId"),
           "toAddress" = v_to, "toNormalized" = public.normalize_email_address(v_to),
           "roleTitle" = v_title, "titleKey" = public.email_title_key(v_title),
           "roleKind" = v_kind, seniority = v_seniority, "mainStack" = COALESCE(v_stack, '{}')
     WHERE s.id = r.id;
  END IF;

  -- 5. Send.
  UPDATE public.email_sends s
     SET status = 'sending', attempts = s.attempts + 1, "claimedAt" = now(), "updatedAt" = now()
   WHERE s.id = r.id;
  RETURN QUERY SELECT 'sending'::text, NULL::text;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_claim(uuid, boolean) FROM PUBLIC, anon, authenticated;`;

const dropEmailSameRole8 = String.raw`DROP FUNCTION public.email_same_role(text, text, text, text[], text, text, text, text[]);`;

// "emailReason" for the posts reads, as in 20261130T0210_post_email_block.
const emailReason = String.raw`CASE WHEN eb.code = 'not_qualified' THEN NULL
            WHEN eb.code = 'not_sure' AND public.email_profile_for(me.uid, j.id) IS NULL THEN NULL
            ELSE eb.code END`;

// post_list_extras (20261130T0210_post_email_block): a trailing "covering", the covering email of
// a covered role (email_covering), from the same post_email_block call. The return type changes,
// so it is dropped and re-created.
const postListExtras = String.raw`DROP FUNCTION IF EXISTS public.post_list_extras(uuid[]);
CREATE FUNCTION public.post_list_extras(p_job_ids uuid[])
 RETURNS TABLE("jobId" uuid, "emailPending" boolean, "emailReason" text, "applyKinds" text[], "authorName" text, "authorUrl" text, "authorKey" text, rescued boolean, covering jsonb)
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
       rs.live,
       CASE WHEN eb.code = 'covered' THEN public.email_covering(me.uid, j.id) END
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

// post_details (20261130T0918_channel_switch_gates): the same trailing "covering"; dropped and
// re-created.
const postDetails = String.raw`DROP FUNCTION IF EXISTS public.post_details(uuid);
CREATE FUNCTION public.post_details(p_job_id uuid)
 RETURNS TABLE("jobId" uuid, kind text, "postJobId" uuid, "postingUrl" text, "postedAt" timestamp with time zone, verdict jsonb, "howToApply" jsonb, "authorRelation" text, sources jsonb, "emailPending" boolean, "emailReason" text, rescue jsonb, linked jsonb, covering jsonb)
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
                          AND public.profile_sees_job(m."profileId", m."jobId"))),
       CASE WHEN eb.code = 'covered' THEN public.email_covering(me.uid, j.id) END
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

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_live_post_260598cb',
      }),
      this.addColumn({
        schema: 'public',
        table: 'email_sends',
        column: col('confirmed', 'text[]', {
          notNull: true,
          default: lit([]),
          codecRef: { codecId: 'pg/text@1', many: true },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'email_sends',
        constraint: 'email_sends_confirmed_elem_not_null_2d3f61b7',
        expression: sql`array_position("confirmed", NULL) IS NULL`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_live_job_0fbc4c06',
        columns: ['userId', 'jobId'],
        extras: {
          where: sql`status IN ('pending','sending','sent','held')`,
          unique: true,
        },
      }),
      rawSql({
        id: 'functions.held_copies',
        invariantId: 'held-copies-functions',
        label:
          'email_covering, email_same_role, post_email_block, email_hand_warnings, email_hand_block, email_hand_options, email_hand_send, email_claim, post_list_extras, post_details: held copies and hand-send warnings',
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
          { description: 'create email_covering', sql: emailCovering },
          {
            description: 'create email_same_role(text, text): titles only',
            sql: emailSameRole,
          },
          {
            description:
              'replace post_email_block: covered, same_role on titles only',
            sql: postEmailBlock,
          },
          {
            description: 'create email_hand_warnings',
            sql: emailHandWarnings,
          },
          {
            description:
              'drop and create email_hand_block: hard refusals, then the unconfirmed warnings',
            sql: emailHandBlock,
          },
          {
            description: 'replace email_hand_options: a covered role too',
            sql: emailHandOptions,
          },
          {
            description:
              'drop and create email_hand_send: p_confirm, warnings, role_emailed',
            sql: emailHandSend,
          },
          {
            description:
              'replace email_claim: a hand row passes its confirmed warnings',
            sql: emailClaim,
          },
          {
            description: 'drop and create post_list_extras: covering',
            sql: postListExtras,
          },
          {
            description: 'drop and create post_details: covering',
            sql: postDetails,
          },
          {
            description:
              'drop the 8-argument email_same_role (email_hand_block was its last caller)',
            sql: dropEmailSameRole8,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
