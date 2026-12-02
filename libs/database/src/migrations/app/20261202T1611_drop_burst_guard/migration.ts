#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/746caff3c4dbf9069f804ff9b11569a0edf46d9618099dda495ee6a0afbaffc1/contract';
import endContract from '../../snapshots/746caff3c4dbf9069f804ff9b11569a0edf46d9618099dda495ee6a0afbaffc1/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/d65589efcd81ac853e735b98e6fbe659988ae733ea0a45c0bfd3ed4e7bbb0168/contract';
import startContract from '../../snapshots/d65589efcd81ac853e735b98e6fbe659988ae733ea0a45c0bfd3ed4e7bbb0168/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// NOTE: advancing the `db` ref in ../refs/db.json writes `invariants: []`; re-add every earlier
// invariant and the three of this migration (drop-burst-guard-unpause,
// drop-burst-guard-functions, drop-burst-guard-trips).
//
// Drop the burst guard (spec 2026-12-02-drop-burst-guard-design): the daily cap is the volume
// limit. In order: a user the guard paused is unpaused; the functions that knew the guard are
// replaced without it; email_burst_trips is dropped; then the planned ops tighten the
// pausedReason check to 'user' and drop email_settings."resumedAt" (only the guard read it).
// email_counted_sends stays (the daily cap and email_hand_block read it). Each function is its
// latest definition with only the burst removed:
// - email_claim (20261202T0003_email_claim_drafted): no step 5; the rules go straight to send.
// - post_email_block (20261201T2345_email_held_drafts) and email_hand_block
//   (20261201T0843_email_template_languages): a paused user is 'paused', whatever wrote it.
// - email_hand_send (20261201T2345_email_held_drafts): no burst refusal.
// - email_block_is_hold (20261130T0210_post_email_block): 'burst' leaves the list.
// - email_settings_pause_bookkeeping (20261129T0253_email_setup; the trigger stays): no resumedAt.

// JavaScript's whitespace, as in 20261129T0253_email_setup.
const ws = String.raw`\t\n\v\f\r    -     　﻿`;

// A user the burst guard paused never chose that pause: sending resumes without a click. The
// UPDATE runs while email_settings_pause_bookkeeping still stamps resumedAt; the column drops
// after.
const unpauseBurst = String.raw`UPDATE public.email_settings
   SET paused = false, "pausedReason" = NULL, "pausedAt" = NULL, "updatedAt" = now()
 WHERE "pausedReason" = 'burst';`;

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
    -- The rescue the send overrides must still be live: undone, nothing goes out.
    IF NOT public.email_hand_rescued(r."userId", r."jobId") THEN
      UPDATE public.email_sends s SET status = 'skipped', reason = 'not_rescued', "updatedAt" = now()
       WHERE s.id = r.id;
      RETURN QUERY SELECT 'skipped'::text, 'not_rescued'::text;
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
                                      r."roleTitle");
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
  -- sent (post_emailed), or held for the user to apply by hand (post_held: nothing went out).
  -- This role's own row is not a block.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."postJobId" = v_post AND s."jobId" <> p_job
                AND (s.status IN ('pending', 'sending', 'sent') OR s."maybeSent")) THEN
    RETURN 'post_emailed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."postJobId" = v_post AND s."jobId" <> p_job
                AND s.status = 'held') THEN
    RETURN 'post_held';
  END IF;

  -- This role's own email is settled: held, sent, failed, skipped or cancelled, it can no longer be
  -- emailed automatically. Its own pending or sending row is not a block (the claim re-checks).
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."jobId" = p_job
                AND s.status IN ('sent', 'failed', 'skipped', 'cancelled', 'held')) THEN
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

const emailHandBlock = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_block(
  p_user uuid, p_job uuid, p_address text, p_profile uuid, p_title text)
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
  v_kind text;
  v_seniority text;
  v_stack text[];
  v_today int;
  v_week int;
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

  -- No email to this address about the same role in the last 7 days.
  SELECT f."roleKind", f.seniority, f."mainStack"
    INTO v_kind, v_seniority, v_stack
    FROM public.email_role_facts(p_job) f;
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."toNormalized" = v_to
                AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
                AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '7 days'
                AND public.email_same_role(s."titleKey", s."roleKind", s.seniority, s."mainStack",
                                           public.email_title_key(p_title), v_kind, v_seniority,
                                           COALESCE(v_stack, '{}'::text[]))) THEN
    RETURN 'same_role';
  END IF;

  -- At most 1 email to this address in 24 hours and 5 in 7 days; the user's daily cap in 24 hours.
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
  IF public.email_counted_sends(p_user, now() - interval '24 hours', now()) >= COALESCE(v_cap, 50) THEN
    RETURN 'daily_cap';
  END IF;

  -- No decision on this job.
  IF EXISTS (SELECT 1 FROM public.job_decisions d
              WHERE d."userId" = p_user AND d."jobId" = p_job) THEN
    RETURN 'group_decided';
  END IF;

  RETURN NULL;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_block(uuid, uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;`;

// The hand-send rules are email_hand_block's; nothing else refuses a send any more.
const emailHandSend = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_send(
  p_job uuid, p_address text, p_title text, p_profile uuid)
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
BEGIN
  IF v_user IS NULL OR NOT public.email_hand_rescued(v_user, p_job) THEN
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
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = v_user AND s."postJobId" = v_post
                AND (s.status IN ('pending', 'sending', 'sent') OR s."maybeSent")) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'post_emailed');
  END IF;
  -- A held row of the post is live in email_sends_live_post but nothing went out.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = v_user AND s."postJobId" = v_post AND s.status = 'held') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'post_held');
  END IF;
  v_code := public.email_hand_block(v_user, p_job, p_address, p_profile, v_title);
  IF v_code IS NOT NULL THEN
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
     "toNormalized", "roleTitle", "titleKey", "roleKind", seniority, "mainStack", "dueAt")
  VALUES (v_user, p_profile, p_job, v_post, v_match, 'hand', 'pending', v_to,
          public.normalize_email_address(v_to), v_title, public.email_title_key(v_title), v_kind,
          v_seniority, COALESCE(v_stack, '{}'), now() + interval '30 seconds')
  ON CONFLICT DO NOTHING
  RETURNING id, "dueAt" INTO v_id, v_due;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'post_emailed');
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'dueAt', v_due);
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_send(uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_hand_send(uuid, text, text, uuid) TO authenticated;`;

// The codes that hold a role (it stays Email pending and is sent once the hold clears); every
// other code means never emailed automatically. False for null.
const emailBlockIsHold = String.raw`CREATE OR REPLACE FUNCTION public.email_block_is_hold(code text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(code IN ('sending_off', 'paused', 'no_gmail', 'no_resume', 'missing_name',
                           'missing_linkedin', 'address_today', 'address_week', 'daily_cap',
                           'group_pending'), false);
$function$;
REVOKE EXECUTE ON FUNCTION public.email_block_is_hold(text) FROM PUBLIC, anon, authenticated;`;

// Pausing stamps pausedAt and records the user as the reason; resuming clears the reason.
const emailSettingsPauseBookkeeping = String.raw`CREATE OR REPLACE FUNCTION public.email_settings_pause_bookkeeping()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.paused AND (TG_OP = 'INSERT' OR NOT OLD.paused) THEN
    NEW."pausedAt" := now();
    NEW."pausedReason" := 'user';
  ELSIF NOT NEW.paused AND TG_OP = 'UPDATE' AND OLD.paused THEN
    NEW."pausedReason" := NULL;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_settings_pause_bookkeeping() FROM PUBLIC, anon, authenticated;`;

const dropBurstTrips = String.raw`DROP FUNCTION IF EXISTS public.email_burst_trips(uuid);`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'data.drop_burst_guard_unpause',
        invariantId: 'drop-burst-guard-unpause',
        label: 'unpause users the burst guard paused',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'email_settings',
          },
        },
        precheck: [],
        execute: [
          {
            description:
              'clear paused, pausedReason and pausedAt of burst rows',
            sql: unpauseBurst,
          },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'functions.drop_burst_guard',
        invariantId: 'drop-burst-guard-functions',
        label: 'the email functions without the burst guard',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'email_settings',
          },
        },
        precheck: [],
        execute: [
          {
            description: 'replace email_claim: no burst guard step',
            sql: emailClaim,
          },
          {
            description: 'replace post_email_block: a pause is paused',
            sql: postEmailBlock,
          },
          {
            description: 'replace email_hand_block: a pause is paused',
            sql: emailHandBlock,
          },
          {
            description: 'replace email_hand_send: no burst refusal',
            sql: emailHandSend,
          },
          {
            description: 'replace email_block_is_hold: burst is no hold',
            sql: emailBlockIsHold,
          },
          {
            description:
              'replace email_settings_pause_bookkeeping: no resumedAt, the reason is user',
            sql: emailSettingsPauseBookkeeping,
          },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'functions.drop_email_burst_trips',
        invariantId: 'drop-burst-guard-trips',
        label: 'drop email_burst_trips',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'email_settings',
          },
        },
        precheck: [],
        execute: [
          {
            description: 'drop email_burst_trips(uuid)',
            sql: dropBurstTrips,
          },
        ],
        postcheck: [],
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'email_settings',
        constraint: 'email_settings_paused_reason_85617238',
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'email_settings',
        constraint: 'email_settings_paused_reason_04c96c8e',
        expression: sql`"pausedReason" IN ('user')`,
      }),
      this.dropColumn({
        schema: 'public',
        table: 'email_settings',
        column: 'resumedAt',
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
