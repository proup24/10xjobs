#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/bd0137de187d23682f3e25929e1c54d388d8786871dc6cd78b779cd60ec96c64/contract';
import endContract from '../../snapshots/bd0137de187d23682f3e25929e1c54d388d8786871dc6cd78b779cd60ec96c64/contract.json' with { type: 'json' };
import startContract from '../../snapshots/bd0137de187d23682f3e25929e1c54d388d8786871dc6cd78b779cd60ec96c64/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (merged-link-keys) in ../refs/db.json decides whether it runs. Advancing the `db` ref writes
// `invariants: []`; re-add every earlier invariant and this one.
//
// Same role, other places (spec 2026-12-16-same-role-other-places-design): "When the job a link
// key names is `merged`, readers follow `mergedIntoId` to the survivor." A fold leaves the folded
// copy's own key (often its url: apply key) on a merged job, so a hiring post linking that apply
// URL found nothing, and the user's decisions (moved to the survivor) no longer counted for the
// role. Both helpers are 20261126T1900_job_link_group's definitions with only this changed
// (signature, language, volatility, security and grants as before):
// - job_link_group: a listing found by its job key or by a LinkedIn job board source id may be
//   merged; it counts through the root of its merge chain (follow mergedIntoId, at most 10
//   steps, as webhook_enqueue_match), which joins the group when it is an active listing. A
//   merged role still never joins.
// - job_link_keys: a listing's keys also hold the job key of every listing merged into it (at
//   most 10 steps down), so the survivor's group finds a role linking a folded copy's key too.

// The LinkedIn job board channels (harvestapi and the trial actors), whose sources are keyed id:<id>.
const LINKEDIN_JOB_BOARD = `('LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY')`;

const jobLinkKeys = String.raw`CREATE OR REPLACE FUNCTION public.job_link_keys(p_job uuid)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (SELECT CASE WHEN j.kind = 'post_role' THEN j."linkKeys"
  ELSE ARRAY(
    SELECT j."jobKey"
    UNION
    SELECT 'linkedin-job:' || substr(r."sourceKey", 4)
      FROM public.normalized_job_sources s
      JOIN public.raw_items r ON r.id = s."rawItemId"
     WHERE s."jobId" = j.id
       AND r.channel IN ${LINKEDIN_JOB_BOARD}
       AND r."sourceKey" LIKE 'id:%'
    UNION
    -- The key of every listing merged into this one, at most 10 steps down.
    SELECT d."jobKey"
      FROM (WITH RECURSIVE down (id, depth) AS (
              SELECT j.id, 0
              UNION ALL
              SELECT n.id, down.depth + 1
                FROM down JOIN public.normalized_jobs n ON n."mergedIntoId" = down.id
               WHERE down.depth < 10)
            SELECT down.id FROM down WHERE down.depth > 0) x
      JOIN public.normalized_jobs d ON d.id = x.id
     WHERE d.kind = 'job')
  END
  FROM public.normalized_jobs j
 WHERE j.id = p_job);
END
$function$;
REVOKE EXECUTE ON FUNCTION public.job_link_keys(uuid) FROM PUBLIC, anon, authenticated;`;

// Breadth first from p_job, as before. A listing found by key or by source id counts through
// the root of its merge chain; only an active listing root joins. OFFSET 0 keeps each step's
// lookup a single evaluation.
const jobLinkGroup = String.raw`CREATE OR REPLACE FUNCTION public.job_link_group(p_job uuid)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
RETURN QUERY
WITH RECURSIVE g(ids, keys, fresh, depth) AS (
  SELECT ARRAY[p_job], k.keys, k.keys, 0
    FROM (SELECT COALESCE(public.job_link_keys(p_job), '{}'::text[]) AS keys) k
  UNION
  SELECT g.ids || n.ids, g.keys || nk.keys, nk.keys, g.depth + 1
    FROM g
    CROSS JOIN LATERAL (SELECT ARRAY(
      -- The root of each listing's merge chain (itself when it never merged), when that root
      -- is an active listing.
      SELECT rj.id
        FROM (
          -- A listing whose job key is one of the keys.
          SELECT j.id FROM public.normalized_jobs j
           WHERE j."jobKey" = ANY (g.fresh) AND j.kind = 'job'
          UNION
          -- A listing with a LinkedIn job board source whose id is a linkedin-job:<id> key.
          SELECT j.id
            FROM public.raw_items r
            JOIN public.normalized_job_sources s ON s."rawItemId" = r.id
            JOIN public.normalized_jobs j ON j.id = s."jobId"
           WHERE r.channel IN ${LINKEDIN_JOB_BOARD}
             AND r."sourceKey" = ANY (ARRAY(
               SELECT 'id:' || substr(f.key, 14) FROM unnest(g.fresh) f(key)
                WHERE f.key LIKE 'linkedin-job:%'))
             AND j.kind = 'job') c
        CROSS JOIN LATERAL (
          WITH RECURSIVE chain (id, next, depth) AS (
            SELECT n.id, n."mergedIntoId", 0 FROM public.normalized_jobs n WHERE n.id = c.id
            UNION ALL
            SELECT n.id, n."mergedIntoId", ch.depth + 1
              FROM chain ch JOIN public.normalized_jobs n ON n.id = ch.next
             WHERE ch.depth < 10)
          SELECT chain.id FROM chain WHERE chain.next IS NULL) root
        JOIN public.normalized_jobs rj ON rj.id = root.id
       WHERE rj.kind = 'job' AND rj.status = 'active'
      UNION
      -- A role whose links resolve to one of the keys.
      SELECT j.id FROM public.normalized_jobs j
       WHERE j."linkKeys" && g.fresh AND j.kind = 'post_role' AND j.status = 'active'
      EXCEPT
      SELECT unnest(g.ids)) AS ids OFFSET 0) n
    CROSS JOIN LATERAL (SELECT ARRAY(
      SELECT k.key FROM unnest(n.ids) i(id), unnest(public.job_link_keys(i.id)) k(key)
      EXCEPT
      SELECT unnest(g.keys)) AS keys OFFSET 0) nk
   WHERE g.depth < 4 AND cardinality(n.ids) > 0
)
SELECT DISTINCT unnest(g.ids) FROM g;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.job_link_group(uuid) FROM PUBLIC, anon, authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.merged_link_keys',
        invariantId: 'merged-link-keys',
        label: 'job_link_keys and job_link_group follow a merged listing',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'normalized_jobs',
          },
        },
        precheck: [],
        execute: [
          { description: 'job_link_keys', sql: jobLinkKeys },
          { description: 'job_link_group', sql: jobLinkGroup },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
