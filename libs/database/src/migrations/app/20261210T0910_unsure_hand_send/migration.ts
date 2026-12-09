#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/28ffc6cfd53a808aaefb0088d873ae842a863c256f0f0cf91527d7d058f5fffe/contract';
import endContract from '../../snapshots/28ffc6cfd53a808aaefb0088d873ae842a863c256f0f0cf91527d7d058f5fffe/contract.json' with { type: 'json' };
import startContract from '../../snapshots/28ffc6cfd53a808aaefb0088d873ae842a863c256f0f0cf91527d7d058f5fffe/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (unsure-hand-send) in ../refs/db.json decides whether it runs on a fresh database. Advancing the
// `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// Unsure hiring posts (spec 2026-12-09-held-list-design, "Unsure hiring posts: hand email after
// approval"): automatic sending never emails an unsure post; an approval that makes the role
// qualified unlocks the hand email.
// - post_email_block (20261209T1310_held_copies): rule 1 returns not_sure only when the post's
//   verdict isn't hiring (or the role isn't an active, unarchived post role). A hiring role whose
//   verdict isn't sure carries on through the rules, so the codes that explain it (not_qualified,
//   rescued, group_decided, blocked_*, covered, email_settled, the fit codes, webhook_sent,
//   not_switched_on, too_old) come first, and returns not_sure right after the too_old check:
//   nothing after it can return NULL (or a hold) for it, so post_email_pending stays false.
// - email_hand_unsure (new, engine-only): the post's verdict is hiring and not sure, and
//   email_profile_for finds a qualified profile (the review approved).
// - email_hand_options and email_hand_send (20261209T1310_held_copies): the gate also opens for
//   email_hand_unsure. email_claim needs no change: a hand row goes ahead while email_profile_for
//   is not null, and email_hand_block reads no verdict.

// JavaScript's whitespace, as in 20261129T0253_email_setup.
const ws = String.raw`\t\n\v\f\r    -     　﻿`;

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
  v_confidence text;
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
  -- Rule 1: an active, unarchived post role whose post's current extraction is hiring. A hiring
  -- verdict that isn't sure carries on: the codes below explain it first, and it is not_sure
  -- right after too_old (never emailed automatically; the hand email after an approval).
  SELECT j."firstSeenAt", j."postedAt", p.id, p."postSources", e."verdictConfidence",
         e."promptHash", e."schemaVersion", e."extractionModel"
    INTO v_first_seen, v_posted, v_post, v_post_sources, v_confidence,
         v_prompt_hash, v_schema_version, v_model
    FROM public.normalized_jobs j
    JOIN public.normalized_jobs p ON p.id = j."parentJobId"
    JOIN public.job_extractions e ON e.id = p."currentExtractionId" AND e."docType" = 'post'
   WHERE j.id = p_job AND j.kind = 'post_role' AND j.status = 'active'
     AND j."processingStatus" IS DISTINCT FROM 'archived'
     AND e.verdict = 'hiring';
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

  -- Rule 1, sure: a hiring verdict that isn't sure is never emailed automatically. Nothing after
  -- this returns NULL or a hold for it.
  IF v_confidence IS DISTINCT FROM 'sure' THEN
    RETURN 'not_sure';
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

const emailHandUnsure = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_unsure(p_user uuid, p_job uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
           SELECT 1
             FROM public.normalized_jobs j
             JOIN public.normalized_jobs p ON p.id = j."parentJobId"
             JOIN public.job_extractions e ON e.id = p."currentExtractionId" AND e."docType" = 'post'
            WHERE j.id = p_job AND j.kind = 'post_role'
              AND e.verdict = 'hiring' AND e."verdictConfidence" IS DISTINCT FROM 'sure')
     AND public.email_profile_for(p_user, p_job) IS NOT NULL;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_unsure(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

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
                            OR public.email_hand_unsure(v_user, p_job)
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

const emailHandSend = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_send(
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
                            OR public.email_hand_unsure(v_user, p_job)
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

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;
  override get operations() {
    return [
      rawSql({
        id: 'functions.unsure_hand_send',
        invariantId: 'unsure-hand-send',
        label:
          'post_email_block, email_hand_unsure, email_hand_options, email_hand_send: an approved unsure post role is emailed by hand only',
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
          {
            description:
              'replace post_email_block: an unsure hiring role is not_sure after too_old',
            sql: postEmailBlock,
          },
          { description: 'create email_hand_unsure', sql: emailHandUnsure },
          {
            description:
              'replace email_hand_options: an approved unsure role too',
            sql: emailHandOptions,
          },
          {
            description: 'replace email_hand_send: an approved unsure role too',
            sql: emailHandSend,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
