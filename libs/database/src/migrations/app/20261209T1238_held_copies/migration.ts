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
//   out a row with a confirmed warning created after the role's own pending or sending row.
// - the 8-argument email_same_role (20261130T0155_email_sends) stays for now: email_hand_block
//   (20261202T1611_drop_burst_guard) still calls it. It is dropped after email_hand_block moves to
//   the 2-argument form.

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
  SELECT j."parentJobId", COALESCE(j."postedAt", j."firstSeenAt")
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

  -- This role's own pending or sending row, if any. Rules 10 and 11 leave out a row with a
  -- confirmed warning created after it: a hand Send anyway the user confirmed never stops the
  -- older queued email it was warned about (both go).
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
                AND NOT (v_own_id IS NOT NULL AND cardinality(s.confirmed) > 0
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
     AND NOT (v_own_id IS NOT NULL AND cardinality(s.confirmed) > 0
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
          'email_covering, email_same_role, post_email_block: a post role covered by an email already sent is held',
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
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
