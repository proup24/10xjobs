#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/14fc5b9a4ef2273bd8449645d180e330fce694e08e79865a81f0bfcbcdd292b9/contract';
import endContract from '../../snapshots/14fc5b9a4ef2273bd8449645d180e330fce694e08e79865a81f0bfcbcdd292b9/contract.json' with { type: 'json' };
import startContract from '../../snapshots/14fc5b9a4ef2273bd8449645d180e330fce694e08e79865a81f0bfcbcdd292b9/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// Recent / Top sort and a week tab of older jobs (spec 2026-12-16-recent-top-sort-week-tab):
// match_list_page takes p_sort ('recent' newest posted first, the default, or 'top' tier order),
// and its '7d' window is now the jobs older than 24 hours. The counts functions are unchanged.
// The contract does not change, so the `db` ref keeps its hash and gains the invariant.

const matchListPage = String.raw`DROP FUNCTION IF EXISTS public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer, smallint, smallint);
CREATE FUNCTION public.match_list_page(p_scope text, p_list text, p_window text, p_profile_id uuid DEFAULT NULL::uuid, p_source text DEFAULT NULL::text, p_after_k1 timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_k2 timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_job uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20, p_after_tier smallint DEFAULT NULL::smallint, p_after_missing smallint DEFAULT NULL::smallint, p_sort text DEFAULT 'recent'::text)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "rescueOrigin" text, "profileIds" uuid[], "blockedAddress" boolean, tier smallint, "tierReason" text, missing smallint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT s."jobId", s.k1, s.k2, s."rescueOrigin", s."profileIds", s."blockedAddress", s.tier, s."tierReason", s.missing
  FROM (
    -- Under 'recent' every row has no tier and no missing count (9, 99), so the one ORDER BY below
    -- is k1 DESC, k2 DESC, jobId; under 'top' the row's own tier and missing count lead it.
    SELECT k."jobId", k.k1, k.k2, k."rescueOrigin", k."profileIds", k."blockedAddress",
           -- Under 'recent' the row's tier is 9, so the web cannot tell a tier-1 reason from a tier-2 or
           -- tier-3 one: keep the reason only for the real tiers 2 and 3 (the cards' labels).
           (CASE WHEN p_sort = 'top' OR k.tier IN (2, 3) THEN k."tierReason" END) AS "tierReason",
           (CASE WHEN p_sort = 'top' THEN k.tier ELSE 9 END)::smallint AS tier,
           (CASE WHEN p_sort = 'top' THEN k.missing ELSE 99 END)::smallint AS missing
      FROM public.match_list_filtered(p_scope, p_list, p_profile_id, p_source) k
     WHERE p_window IN ('24h', '7d')
       AND p_sort IN ('recent', 'top')
       -- 24h is the jobs of the last 24 hours; 7d is the older ones of the week.
       AND (CASE WHEN p_window = '24h' THEN k."in24h" ELSE NOT k."in24h" END)
  ) s
 -- After the cursor, in (tier, missing, k1 DESC, k2 DESC, jobId) order: a tie on the tier, the
 -- missing count and both keys continues with the next job id. A cursor with no tier or no
 -- missing count is a list's with none (9, 99).
 WHERE (p_after_k1 IS NULL
        OR (s.tier, s.missing) > (COALESCE(p_after_tier, 9), COALESCE(p_after_missing, 99))
        OR ((s.tier, s.missing) = (COALESCE(p_after_tier, 9), COALESCE(p_after_missing, 99))
            AND ((s.k1, s.k2) < (p_after_k1, p_after_k2)
                 OR ((s.k1, s.k2) = (p_after_k1, p_after_k2) AND s."jobId" > p_after_job))))
 ORDER BY s.tier, s.missing, s.k1 DESC, s.k2 DESC, s."jobId"
 LIMIT LEAST(COALESCE(p_limit, 20), 100)
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer, smallint, smallint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_list_page(text, text, text, uuid, text, timestamptz, timestamptz, uuid, integer, smallint, smallint, text) TO authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.match_list_page_sort',
        invariantId: 'list-sort-week-page',
        label:
          'match_list_page: p_sort (recent default; tier reasons only for tiers 2 and 3 under recent) and 7d is older than 24 hours',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'job_matches',
          },
        },
        precheck: [],
        execute: [
          {
            description:
              'match_list_page: p_sort (recent default; tier reasons only for tiers 2 and 3 under recent) and 7d is older than 24 hours',
            sql: matchListPage,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
