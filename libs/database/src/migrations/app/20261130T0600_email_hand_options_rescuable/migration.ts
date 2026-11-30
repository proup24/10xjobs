#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract';
import endContract from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract.json' with { type: 'json' };
import startContract from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (email-hand-options-rescuable) in ../refs/db.json decides whether it runs on a fresh database.
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// Slice 05 part 2, hand send: the "Also email" option sits in the rescue confirmation, before
// the rescue exists, so email_hand_options must answer for a post the caller may rescue now as
// well as for their live rescue. The eligibility check of post_rescue is factored into
// post_rescuable (STABLE, engine-only) and both use it; post_rescue behaves as before.
// email_hand_send still needs a live rescue: Confirm rescues first, then sends.

const postRescuable = String.raw`CREATE OR REPLACE FUNCTION public.post_rescuable(p_user uuid, p_job uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE (SELECT j.kind FROM public.normalized_jobs j WHERE j.id = p_job)
    WHEN 'post' THEN EXISTS (
      SELECT 1 FROM public.post_junk_rows(p_user, now() - interval '30 days', p_job))
    WHEN 'post_role' THEN
      EXISTS (SELECT 1 FROM public.job_matches m
               WHERE m."userId" = p_user AND m."jobId" = p_job AND m.outcome = 'rejected')
      -- A live Junk rescue of the role's post already covers it.
      AND NOT EXISTS (
        SELECT 1 FROM public.post_rescues r
          JOIN public.normalized_jobs j ON j.id = p_job
         WHERE r."userId" = p_user AND r."jobId" = j."parentJobId" AND r."undoneAt" IS NULL)
    ELSE false END;
$function$;
REVOKE EXECUTE ON FUNCTION public.post_rescuable(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

// post_rescue (20261127T2247_post_rescue_wins) with its eligibility check in post_rescuable.
const postRescue = String.raw`CREATE OR REPLACE FUNCTION public.post_rescue(p_job_id uuid, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_id uuid;
  v_kind text;
  v_origin text;
  v_snapshot jsonb;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not rescuable';
  END IF;
  SELECT r.id INTO v_id FROM public.post_rescues r
   WHERE r."userId" = v_user AND r."jobId" = p_job_id AND r."undoneAt" IS NULL;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  IF NOT public.post_rescuable(v_user, p_job_id) THEN
    RAISE EXCEPTION 'not rescuable';
  END IF;
  SELECT j.kind INTO v_kind FROM public.normalized_jobs j WHERE j.id = p_job_id;
  IF v_kind = 'post' THEN
    SELECT jsonb_build_object(
             'verdict', jsonb_build_object('value', r.verdict, 'reason', r.reason, 'confidence', r.confidence),
             'extractionId', r."extractionId",
             'profileIds', to_jsonb(r."profileIds"))
      INTO v_snapshot
      FROM public.post_junk_rows(v_user, now() - interval '30 days', p_job_id) r;
    IF v_snapshot IS NULL THEN
      RAISE EXCEPTION 'not rescuable';
    END IF;
    v_origin := 'junk';
  ELSIF v_kind = 'post_role' THEN
    SELECT jsonb_build_object(
             'profiles', jsonb_agg(jsonb_build_object(
               'profileId', m."profileId",
               'matchId', m.id,
               'matcherVersion', m."matcherVersion",
               'failed', COALESCE((
                 SELECT jsonb_agg(c.value)
                   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.checks) = 'array' THEN m.checks ELSE '[]'::jsonb END) c
                  WHERE c.value ->> 'outcome' = 'fail'), '[]'::jsonb)
             ) ORDER BY m."decidedAt", m.id),
             'extractionId', (SELECT j."currentExtractionId" FROM public.normalized_jobs j WHERE j.id = p_job_id))
      INTO v_snapshot
      FROM public.job_matches m
     WHERE m."userId" = v_user AND m."jobId" = p_job_id AND m.outcome = 'rejected';
    v_origin := 'disqualified';
  ELSE
    RAISE EXCEPTION 'not rescuable';
  END IF;
  INSERT INTO public.post_rescues ("userId", "jobId", origin, snapshot, note)
  VALUES (v_user, p_job_id, v_origin, v_snapshot, p_note)
  ON CONFLICT ("userId", "jobId") WHERE "undoneAt" IS NULL DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT r.id INTO v_id FROM public.post_rescues r
     WHERE r."userId" = v_user AND r."jobId" = p_job_id AND r."undoneAt" IS NULL;
  END IF;
  RETURN v_id;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.post_rescue(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_rescue(uuid, text) TO authenticated;`;

// email_hand_options (20261130T0316_email_hand_send): also for a post the caller may rescue now.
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
                            OR public.post_rescuable(v_user, p_job)) THEN
    RAISE EXCEPTION 'not rescued';
  END IF;
  RETURN jsonb_build_object(
    'addresses', to_jsonb(public.email_post_addresses(p_job)),
    'title', (SELECT f.title FROM public.email_role_facts(p_job) f),
    'profiles', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', pr.id,
                                          'label', COALESCE(rk.label, pr.position),
                                          'hasResume', pr."resumeKey" IS NOT NULL)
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

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.email_hand_options_rescuable',
        invariantId: 'email-hand-options-rescuable',
        label:
          'post_rescuable (post_rescue eligibility, factored); email_hand_options also answers for a rescuable post',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'post_rescues',
          },
        },
        precheck: [],
        execute: [
          { description: 'create post_rescuable', sql: postRescuable },
          { description: 'replace post_rescue', sql: postRescue },
          { description: 'replace email_hand_options', sql: emailHandOptions },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
