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
// (post-send-fit-functions) in ../refs/db.json decides whether it runs on a fresh database.
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// Post send fit (spec 2026-12-04-post-send-fit-design): a post role is emailed automatically only
// when the chosen profile's location check passes and the stack check passes with every
// top-importance unit covered. Two new never codes, not holds (email_block_is_hold unchanged):
// location_unconfirmed (tested first), lead_stack_uncovered. A review the user settled as
// qualified waives its own rule only (location: the location test; stack: the whole stack test).
// - email_send_fit (new): the fit code of one match's checks, null when it fits.
// - email_profile_fit (new): email_profile_for's query (20261130T0918_channel_switch_gates)
//   with each profile's fit, those that fit first, then today's order.
// - email_profile_for (20261130T0918_channel_switch_gates): same signature, now the profile of
//   email_profile_fit, so every caller sees the profile post_email_block chose.
// - post_email_block (20261202T1611_drop_burst_guard): rule 2 reads email_profile_fit; the fit
//   code is returned right after email_settled, before webhook_sent.

// JavaScript's whitespace, as in 20261129T0253_email_setup.
const ws = String.raw`\t\n\v\f\r    -     　﻿`;

const emailSendFit = String.raw`CREATE OR REPLACE FUNCTION public.email_send_fit(p_checks jsonb, p_reviewed_rule text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT CASE
           WHEN p_reviewed_rule IS DISTINCT FROM 'location'
                AND (c.location ->> 'outcome') IS DISTINCT FROM 'pass' THEN 'location_unconfirmed'
           WHEN p_reviewed_rule IS DISTINCT FROM 'stack'
                AND NOT (CASE
                           WHEN c.stack ->> 'outcome' = 'pass'
                                AND jsonb_typeof(c.stack -> 'detail' -> 'units') = 'array'
                                AND jsonb_array_length(c.stack -> 'detail' -> 'units') > 0
                           -- Every unit of the highest importance is covered (mastery not null).
                           THEN NOT EXISTS (
                             SELECT 1
                               FROM jsonb_array_elements(c.stack -> 'detail' -> 'units') u
                              WHERE (u ->> 'importance')::numeric = (
                                      SELECT max((v ->> 'importance')::numeric)
                                        FROM jsonb_array_elements(c.stack -> 'detail' -> 'units') v)
                                AND COALESCE(jsonb_typeof(u -> 'mastery'), 'null') = 'null')
                           ELSE false
                         END) THEN 'lead_stack_uncovered'
         END
    FROM (SELECT (SELECT x FROM jsonb_array_elements(a.checks) x
                   WHERE x ->> 'rule' = 'location' LIMIT 1) AS location,
                 (SELECT x FROM jsonb_array_elements(a.checks) x
                   WHERE x ->> 'rule' = 'stack' LIMIT 1) AS stack
            -- checks that are not an array: both checks are missing.
            FROM (SELECT CASE WHEN jsonb_typeof(p_checks) = 'array' THEN p_checks
                              ELSE '[]'::jsonb END AS checks) a) c;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_send_fit(jsonb, text) FROM PUBLIC, anon, authenticated;`;

const emailProfileFit = String.raw`CREATE OR REPLACE FUNCTION public.email_profile_fit(p_user uuid, p_job uuid)
 RETURNS TABLE("profileId" uuid, fit text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT pr.id, f.fit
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
    -- The fit; a review the user settled as qualified waives its own rule.
    CROSS JOIN LATERAL (
      SELECT public.email_send_fit(
               m.checks,
               CASE WHEN m.outcome = 'review' AND d.choice = 'qualified' THEN m."reviewRule" END)
               AS fit) f
   WHERE m."userId" = p_user AND m."jobId" = p_job
     AND COALESCE(d.choice, m.outcome) = 'qualified'
     -- The switch gate: never a profile with the role's channel off, or that turned it on after
     -- the role was first seen.
     AND public.profile_job_may_act(pr.id, p_job)
   ORDER BY f.fit IS NOT NULL, array_position(s."profileOrder", pr.id) NULLS LAST, pr."createdAt",
            pr.id
   LIMIT 1;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_profile_fit(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

const emailProfileFor = String.raw`CREATE OR REPLACE FUNCTION public.email_profile_for(p_user uuid, p_job uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT f."profileId" FROM public.email_profile_fit(p_user, p_job) f;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_profile_for(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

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

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;
  override get operations() {
    return [
      rawSql({
        id: 'functions.post_send_fit',
        invariantId: 'post-send-fit-functions',
        label:
          'email_send_fit, email_profile_fit, email_profile_for, post_email_block: the send fit',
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
          { description: 'create email_send_fit', sql: emailSendFit },
          { description: 'create email_profile_fit', sql: emailProfileFit },
          {
            description:
              'replace email_profile_for: the profile of email_profile_fit',
            sql: emailProfileFor,
          },
          {
            description:
              'replace post_email_block: the fit codes after email_settled',
            sql: postEmailBlock,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
