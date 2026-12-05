#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/3917c93cedd58cdf6155b3d20139a66b03df9ae02c0b5b551f3d6a9934cbe80b/contract';
import endContract from '../../snapshots/3917c93cedd58cdf6155b3d20139a66b03df9ae02c0b5b551f3d6a9934cbe80b/contract.json' with { type: 'json' };
import startContract from '../../snapshots/3917c93cedd58cdf6155b3d20139a66b03df9ae02c0b5b551f3d6a9934cbe80b/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (post-send-fit-hand-functions) in ../refs/db.json decides whether it runs on a fresh database.
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// Post send fit, hand send (spec 2026-12-04-post-send-fit-design, "Hand send"): a role the send
// fit holds back (20261205T0025_post_send_fit) can be emailed by hand without a rescue.
// - email_hand_fit_blocked (new, engine-only): email_profile_fit chose a profile that fails the
//   fit. Decided on its own, not from post_email_block's code, so a role skipped at deploy (code
//   email_settled) can still be sent by hand.
// - email_hand_options (20261201T0843_email_template_languages): rescued, rescuable or fit-blocked.
// - email_hand_send (20261202T1611_drop_burst_guard): rescued or fit-blocked; the reason stays
//   not_rescued.
// - email_claim (20261202T1611_drop_burst_guard): a hand row goes ahead when the role is still
//   rescued or still qualified (email_profile_for not null); otherwise it is skipped not_rescued
//   when the user undid a rescue of the role, else not_qualified.

// JavaScript's whitespace, as in 20261129T0253_email_setup.
const ws = String.raw`\t\n\v\f\r    -     　﻿`;

const emailHandFitBlocked = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_fit_blocked(p_user uuid, p_job uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.email_profile_fit(p_user, p_job) f WHERE f.fit IS NOT NULL);
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_fit_blocked(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

const emailHandOptions = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_options(p_job uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL OR NOT (public.email_hand_rescued(v_user, p_job)
                            OR public.post_rescuable(v_user, p_job)
                            OR public.email_hand_fit_blocked(v_user, p_job)) THEN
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
  IF v_user IS NULL OR NOT (public.email_hand_rescued(v_user, p_job)
                            OR public.email_hand_fit_blocked(v_user, p_job)) THEN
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

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;
  override get operations() {
    return [
      rawSql({
        id: 'functions.post_send_fit_hand',
        invariantId: 'post-send-fit-hand-functions',
        label:
          'email_hand_fit_blocked, email_hand_options, email_hand_send, email_claim: hand send a fit-blocked role',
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
            description: 'create email_hand_fit_blocked',
            sql: emailHandFitBlocked,
          },
          {
            description: 'replace email_hand_options: a fit-blocked role too',
            sql: emailHandOptions,
          },
          {
            description: 'replace email_hand_send: a fit-blocked role too',
            sql: emailHandSend,
          },
          {
            description:
              'replace email_claim: a hand row of a still-qualified role, not_qualified',
            sql: emailClaim,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
