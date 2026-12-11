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
// (hand-send-retry) in ../refs/db.json decides whether it runs on a fresh database. Advancing the
// `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// Hand send again after a skip that is not about the job (spec 2026-12-10-hand-send-retry-design):
// a post role whose automatic (or hand) email was skipped for a reason about the sender or the
// moment, or was cancelled, can be emailed by hand.
// - email_hand_retry (new, engine-only): the user has at least one email_sends row for the role,
//   none is sent, pending, sending or held or maybe sent, and the newest (by ("createdAt", id)) is
//   cancelled or skipped for one of the retry reasons (old_extraction, sending_off, paused,
//   no_gmail, no_resume, daily_cap, address_today, address_week, too_old).
// - email_hand_options and email_hand_send: copied verbatim from 20261210T0910_unsure_hand_send;
//   the only change is that their gate also opens for email_hand_retry. Nothing after the gate
//   changes (role_emailed, the warnings, the hard refusals, the insert).

// JavaScript's whitespace, as in 20261129T0253_email_setup.
const ws = String.raw`\t\n\v\f\r    -     　﻿`;

const emailHandRetry = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_retry(p_user uuid, p_job uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- The user's rows of the role: at least one, none sent, on its way, held or maybe sent, and the
  -- newest by ("createdAt", id) cancelled, or skipped for a reason that is not about the job.
  SELECT NOT EXISTS (SELECT 1 FROM public.email_sends s
                      WHERE s."userId" = p_user AND s."jobId" = p_job
                        AND (s.status IN ('sent', 'pending', 'sending', 'held') OR s."maybeSent"))
     AND COALESCE((
       SELECT s.status = 'cancelled'
              OR (s.status = 'skipped'
                  AND s.reason IN ('old_extraction', 'sending_off', 'paused', 'no_gmail',
                                   'no_resume', 'daily_cap', 'address_today', 'address_week',
                                   'too_old'))
         FROM public.email_sends s
        WHERE s."userId" = p_user AND s."jobId" = p_job
        ORDER BY s."createdAt" DESC, s.id DESC
        LIMIT 1), false);
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_retry(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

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
                            OR public.email_hand_retry(v_user, p_job)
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
                            OR public.email_hand_retry(v_user, p_job)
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
        id: 'functions.hand_send_retry',
        invariantId: 'hand-send-retry',
        label:
          'email_hand_retry, email_hand_options, email_hand_send: hand send again after a skip that is not about the job',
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
          { description: 'create email_hand_retry', sql: emailHandRetry },
          {
            description:
              'replace email_hand_options: a role skipped for a retry reason or cancelled too',
            sql: emailHandOptions,
          },
          {
            description:
              'replace email_hand_send: a role skipped for a retry reason or cancelled too',
            sql: emailHandSend,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
