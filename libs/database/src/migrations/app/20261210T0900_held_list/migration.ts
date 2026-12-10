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
// (held-list) in ../refs/db.json decides whether it runs on a fresh database. Advancing the `db`
// ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// Held (spec 2026-12-09-held-list-design): a fifth Social posts list between Matches and Review.
// A posts Matches key (qualified after reviews, or a live rescue) is placed by cheap stored facts
// only (post_list_place, never post_email_block):
// - a live hand email (pending or sending) → Held ("Being emailed"), rescued or not;
// - a rescue → Matches;
// - no contact email that normalizes, or a post verdict other than hiring → Matches;
// - a blocked address → Disqualified (k1 = k2 = posted time: no decision time);
// - otherwise → Held.
// Review still leaves out a role with a live hand email; it is otherwise unchanged (a blocked
// address leaves a Review role on Review). This replaces the #228 clause of
// 20261209T1300_hand_send_leaves_list.
//
// - post_list_place (new, engine-only).
// - match_list_rows (new, engine-only): the rows of every list in p_lists, tagged by list, with
//   each posts Matches key placed once per call; posts gains the list 'held'.
// - match_list_filtered (20261209T1300_hand_send_leaves_list): dropped and re-created with a
//   trailing "blockedAddress"; one list of match_list_rows.
// - match_list_page (20261204T1716_paged_lists): a trailing "blockedAddress".
// - match_list_counts (20261204T1716_paged_lists): posts lists matches, held, review,
//   disqualified, junk, in that order, from one match_list_rows call. Held shows only its count
//   (owner: no "need you" number; post_email_block over every Held key failed the timing gate).
// - match_list_sources (20261204T1716_paged_lists): reads match_list_filtered (no source filter)
//   instead of match_list_keys, so Held has sources and Matches loses the moved roles'.
// - post_list_extras (20261209T1310_held_copies): a trailing "handLive".

const postListPlace = String.raw`CREATE OR REPLACE FUNCTION public.post_list_place(p_user uuid, p_job uuid, p_rescued boolean)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_to text;
BEGIN
  -- A live hand email: the role is being emailed.
  IF EXISTS (SELECT 1 FROM public.email_sends e
              WHERE e."userId" = p_user AND e."jobId" = p_job
                AND e.source = 'hand' AND e.status IN ('pending', 'sending')) THEN
    RETURN 'held';
  END IF;
  -- A rescue is the owner's to act on.
  IF COALESCE(p_rescued, false) THEN
    RETURN 'matches';
  END IF;
  -- No contact email that normalizes: apply yourself.
  v_to := public.normalize_email_address(public.post_role_contact_email(p_job));
  IF v_to IS NULL THEN
    RETURN 'matches';
  END IF;
  -- The post's current extraction must read hiring (sure or unsure).
  IF NOT EXISTS (SELECT 1
                   FROM public.normalized_jobs j
                   JOIN public.normalized_jobs p ON p.id = j."parentJobId"
                   JOIN public.job_extractions e ON e.id = p."currentExtractionId" AND e."docType" = 'post'
                  WHERE j.id = p_job AND e.verdict = 'hiring') THEN
    RETURN 'matches';
  END IF;
  -- A blocked address (stored normalized).
  IF EXISTS (SELECT 1 FROM public.blocked_addresses a
              WHERE a."userId" = p_user AND a.address = v_to) THEN
    RETURN 'disqualified';
  END IF;
  RETURN 'held';
END
$function$;
REVOKE EXECUTE ON FUNCTION public.post_list_place(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;`;

const liveHand = (job: string) => String.raw`EXISTS (
         SELECT 1 FROM public.email_sends e
          WHERE e."userId" = (SELECT auth.uid()) AND e."jobId" = ${job}
            AND e.source = 'hand' AND e.status IN ('pending', 'sending'))`;

// The posts Matches keys are placed once per call (match_list_rows), shared by every list a call
// asks for: match_list_filtered asks for one, match_list_counts for all of the scope's.
const matchListRows = String.raw`CREATE OR REPLACE FUNCTION public.match_list_rows(p_scope text, p_lists text[], p_profile_id uuid, p_source text)
 RETURNS TABLE(list text, "jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "in24h" boolean, "rescueOrigin" text, channels text[], "profileIds" uuid[], "blockedAddress" boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH placed AS MATERIALIZED (
  -- Posts: every Matches key, placed once on Matches, Held or Disqualified (post_list_place).
  SELECT m."jobId", m.k1, m.k2, m."postedAt", m."rescueOrigin", m.channels, m."profileIds",
         public.post_list_place((SELECT auth.uid()), m."jobId", m."rescueOrigin" IS NOT NULL) AS place
    FROM public.match_list_keys('posts', 'matches', p_profile_id) m
   WHERE p_scope = 'posts' AND p_lists && ARRAY['matches', 'held', 'disqualified']
),
own AS MATERIALIZED (
  -- Every other list's own keys (posts Matches and Held come from placed only).
  SELECT l.list, k."jobId", k.k1, k.k2,
         CASE WHEN l.list = 'junk' THEN k."firstSeenAt" ELSE k."postedAt" END AS t,
         k."rescueOrigin", k.channels, k."profileIds"
    FROM (SELECT DISTINCT u.list FROM unnest(p_lists) u(list)) l
   CROSS JOIN LATERAL public.match_list_keys(p_scope, l.list, p_profile_id) k
   WHERE NOT (p_scope = 'posts' AND l.list IN ('matches', 'held'))
),
x AS (
  SELECT o.list, o."jobId", o.k1, o.k2, o.t, o."rescueOrigin", o.channels, o."profileIds",
         false AS "blockedAddress"
    FROM own o
   -- A post role whose hand email is pending or sending is never on Review.
   WHERE NOT (p_scope = 'posts' AND o.list = 'review' AND ${liveHand('o."jobId"')})
  UNION ALL
  -- Matches keeps its keys; Held and Disqualified sort by posted time (no decision time).
  SELECT pl.place, pl."jobId",
         CASE WHEN pl.place = 'matches' THEN pl.k1 ELSE pl."postedAt" END,
         CASE WHEN pl.place = 'matches' THEN pl.k2 ELSE pl."postedAt" END,
         pl."postedAt", pl."rescueOrigin", pl.channels, pl."profileIds",
         pl.place = 'disqualified'
    FROM placed pl
   WHERE pl.place = ANY (p_lists)
     -- A job already on Disqualified by a rejected row shows once.
     AND NOT (pl.place = 'disqualified' AND EXISTS (
           SELECT 1 FROM own o WHERE o.list = 'disqualified' AND o."jobId" = pl."jobId"))
)
SELECT x.list, x."jobId", x.k1, x.k2, x.t >= now() - interval '24 hours',
       x."rescueOrigin", x.channels, x."profileIds", x."blockedAddress"
  FROM x
 WHERE p_source IS NULL OR EXISTS (
         SELECT 1 FROM unnest(x.channels) c(channel)
          WHERE CASE WHEN c.channel IN ('LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY')
                     THEN 'LINKEDIN_JOB_BOARD' ELSE c.channel END = p_source)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_rows(text, text[], uuid, text) FROM PUBLIC, anon, authenticated;`;

const matchListFiltered = String.raw`DROP FUNCTION IF EXISTS public.match_list_filtered(text, text, uuid, text);
CREATE FUNCTION public.match_list_filtered(p_scope text, p_list text, p_profile_id uuid, p_source text)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "in24h" boolean, "rescueOrigin" text, channels text[], "profileIds" uuid[], "blockedAddress" boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT r."jobId", r.k1, r.k2, r."in24h", r."rescueOrigin", r.channels, r."profileIds", r."blockedAddress"
  FROM public.match_list_rows(p_scope, ARRAY[p_list], p_profile_id, p_source) r
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_filtered(text, text, uuid, text) FROM PUBLIC, anon, authenticated;`;

const matchListPage = String.raw`DROP FUNCTION IF EXISTS public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer);
CREATE FUNCTION public.match_list_page(p_scope text, p_list text, p_window text, p_profile_id uuid DEFAULT NULL::uuid, p_source text DEFAULT NULL::text, p_after_k1 timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_k2 timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_job uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "rescueOrigin" text, "profileIds" uuid[], "blockedAddress" boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT k."jobId", k.k1, k.k2, k."rescueOrigin", k."profileIds", k."blockedAddress"
  FROM public.match_list_filtered(p_scope, p_list, p_profile_id, p_source) k
 WHERE p_window IN ('24h', '7d')
   AND (p_window = '7d' OR k."in24h")
   -- After the cursor: a tie on both keys continues with the next job id.
   AND (p_after_k1 IS NULL
        OR (k.k1, k.k2) < (p_after_k1, p_after_k2)
        OR ((k.k1, k.k2) = (p_after_k1, p_after_k2) AND k."jobId" > p_after_job))
 ORDER BY k.k1 DESC, k.k2 DESC, k."jobId"
 LIMIT LEAST(COALESCE(p_limit, 20), 100)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer) TO authenticated;`;

const matchListCounts = String.raw`DROP FUNCTION IF EXISTS public.match_list_counts(text, uuid, text);
CREATE FUNCTION public.match_list_counts(p_scope text, p_profile_id uuid DEFAULT NULL::uuid, p_source text DEFAULT NULL::text)
 RETURNS TABLE(list text, "count24h" integer, "count7d" integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH lists AS (
  SELECT l.list, l.ord
    FROM unnest(CASE p_scope
                  WHEN 'posts' THEN ARRAY['matches', 'held', 'review', 'disqualified', 'junk']
                  WHEN 'board' THEN ARRAY['matches', 'review']
                  WHEN 'indeed' THEN ARRAY['matches', 'review']
                  ELSE ARRAY[]::text[]
                END) WITH ORDINALITY l(list, ord)
),
-- Every list's rows in one call, so each posts Matches key is placed once.
r AS MATERIALIZED (
  SELECT r.list, r."jobId", r."in24h"
    FROM public.match_list_rows(p_scope, ARRAY(SELECT l.list FROM lists l), p_profile_id, p_source) r
)
SELECT l.list,
       (count(r."jobId") FILTER (WHERE r."in24h"))::integer,
       count(r."jobId")::integer
  FROM lists l
  LEFT JOIN r ON r.list = l.list
 GROUP BY l.list, l.ord
 ORDER BY l.ord
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_counts(text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_list_counts(text, uuid, text) TO authenticated;`;

const matchListSources = String.raw`CREATE OR REPLACE FUNCTION public.match_list_sources(p_scope text, p_list text, p_profile_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(source text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT DISTINCT CASE WHEN c.channel IN ('LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY')
                     THEN 'LINKEDIN_JOB_BOARD' ELSE c.channel END
  FROM public.match_list_filtered(p_scope, p_list, p_profile_id, NULL) k
 CROSS JOIN LATERAL unnest(k.channels) c(channel)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_sources(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_list_sources(text, text, uuid) TO authenticated;`;

// "emailReason" for the posts reads, as in 20261209T1310_held_copies.
const emailReason = String.raw`CASE WHEN eb.code = 'not_qualified' THEN NULL
            WHEN eb.code = 'not_sure' AND public.email_profile_for(me.uid, j.id) IS NULL THEN NULL
            ELSE eb.code END`;

const postListExtras = String.raw`DROP FUNCTION IF EXISTS public.post_list_extras(uuid[]);
CREATE FUNCTION public.post_list_extras(p_job_ids uuid[])
 RETURNS TABLE("jobId" uuid, "emailPending" boolean, "emailReason" text, "applyKinds" text[], "authorName" text, "authorUrl" text, "authorKey" text, rescued boolean, covering jsonb, "handLive" boolean)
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
       CASE WHEN eb.code = 'covered' THEN public.email_covering(me.uid, j.id) END,
       EXISTS (SELECT 1 FROM public.email_sends s
                WHERE s."userId" = me.uid AND s."jobId" = j.id
                  AND s.source = 'hand' AND s.status IN ('pending', 'sending'))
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

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;
  override get operations() {
    return [
      rawSql({
        id: 'functions.held_list',
        invariantId: 'held-list',
        label:
          'post_list_place, match_list_rows, match_list_filtered, match_list_page, match_list_counts, match_list_sources, post_list_extras: the Held posts list',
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
          { description: 'create post_list_place', sql: postListPlace },
          {
            description:
              'create match_list_rows: posts Held, blocked addresses to Disqualified',
            sql: matchListRows,
          },
          {
            description: 'replace match_list_filtered: read match_list_rows',
            sql: matchListFiltered,
          },
          {
            description: 'replace match_list_page: a trailing blockedAddress',
            sql: matchListPage,
          },
          {
            description:
              'replace match_list_counts: posts held, one match_list_rows call',
            sql: matchListCounts,
          },
          {
            description: 'replace match_list_sources: read match_list_filtered',
            sql: matchListSources,
          },
          {
            description: 'replace post_list_extras: a trailing handLive',
            sql: postListExtras,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
