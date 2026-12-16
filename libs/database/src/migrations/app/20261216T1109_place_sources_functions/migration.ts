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
// (place-sources-fold-copies) in ../refs/db.json decides whether it runs. Advancing the `db` ref
// writes `invariants: []`; re-add every earlier invariant and this one.
//
// The column "placeSources" is added by 20261216T1025_place_sources.
//
// Same role, other places (spec 2026-12-16-same-role-other-places-design, "Decisions on a fold"):
// a `dismissed` decision with reason `location` carries over a fold, and steps aside when the
// matcher qualifies a profile of that user through a place the user never saw.
// - job_decisions_place_sources (BEFORE INSERT OR UPDATE OF status, reason): sets "placeSources"
//   to the job's current source raw item ids (the places the user saw when deciding). A merge
//   that moves a decision (ingest's moveDecisions, copyDecisionsBack) carries its list instead:
//   it sets the transaction-local setting xjobs.carry_place_sources to 'on' around the move, and
//   the trigger then keeps the row's list as written. A user cannot set it through the API
//   (PostgREST exposes no set_config), and the list only ever affects the user's own decision.
// - drop_unseen_location_dismissal(p_match): for a `qualified` match, deletes its user's
//   `dismissed` / `location` decision on the job when a fitting source (the match's
//   "fitSources"; null means every place fits, so every current source of the job) is a fold
//   copy (its version's own key names a job merged with "mergeReason" 'fold' into this job's
//   merge chain, as fold.writer.ts ownKeys keys a moved copy) and is not in "placeSources", or,
//   with "placeSources" null (a decision from before this migration), was linked to the job
//   (normalized_job_sources."linkedAt") after the decision's "decidedAt". A second source of
//   the same posting (a key merge, a trial twin, another channel) never counts as unseen.
//   On an update that leaves status and reason as they were, the trigger keeps the old list.
//   Returns whether it deleted. Engine only (no grants); the matcher calls it for every qualified
//   row before the email and webhook calls, in the same transaction.
// Both are SECURITY DEFINER with an empty search_path: they read normalized_job_sources (engine
// only, RLS with no policies), and the trigger runs on the users' own inserts and updates.

const placeSourcesTrigger = String.raw`CREATE OR REPLACE FUNCTION public.job_decisions_place_sources() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- A merge moving a decision carries the places its user saw.
  IF current_setting('xjobs.carry_place_sources', true) = 'on' THEN
    RETURN NEW;
  END IF;
  -- An update that sends status and reason unchanged (a note edit) decides nothing again.
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.reason IS NOT DISTINCT FROM OLD.reason THEN
    NEW."placeSources" := OLD."placeSources";
    RETURN NEW;
  END IF;
  NEW."placeSources" := ARRAY(
    SELECT s."rawItemId" FROM public.normalized_job_sources s
     WHERE s."jobId" = NEW."jobId"
     ORDER BY s."rawItemId");
  RETURN NEW;
END
$$;
REVOKE EXECUTE ON FUNCTION public.job_decisions_place_sources() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS job_decisions_place_sources ON public.job_decisions;
CREATE TRIGGER job_decisions_place_sources BEFORE INSERT OR UPDATE OF status, reason ON public.job_decisions
  FOR EACH ROW EXECUTE FUNCTION public.job_decisions_place_sources();`;

const dropDismissal = String.raw`CREATE OR REPLACE FUNCTION public.drop_unseen_location_dismissal(p_match uuid) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
WITH m AS (
  SELECT m."userId", m."jobId",
         -- Null "fitSources": every place fits (or the job has one), so every current source.
         COALESCE(m."fitSources",
                  ARRAY(SELECT s."rawItemId" FROM public.normalized_job_sources s
                         WHERE s."jobId" = m."jobId")) AS fit
    FROM public.job_matches m
   WHERE m.id = p_match AND m.outcome = 'qualified'
),
gone AS (
  DELETE FROM public.job_decisions d
   USING m
   WHERE d."userId" = m."userId" AND d."jobId" = m."jobId"
     AND d.status = 'dismissed' AND d.reason = 'location'
     AND EXISTS (
       SELECT 1
         FROM unnest(m.fit) f(id)
         JOIN public.normalized_job_sources s ON s."rawItemId" = f.id AND s."jobId" = m."jobId"
         JOIN public.normalized_versions v ON v.id = s."normalizedVersionId"
         -- A fold copy: its own key names a job the role fold merged, whose merge chain
         -- (at most 10 steps, as webhook_enqueue_match) ends on this job. A source of the
         -- same posting (its key, or a twin's) is never a place the user did not see.
         JOIN public.normalized_jobs k ON k."jobKey" = v."jobKey"
        WHERE k.id <> m."jobId" AND k.status = 'merged' AND k."mergeReason" = 'fold'
          AND EXISTS (
            WITH RECURSIVE chain (id, next, depth) AS (
              SELECT k.id, k."mergedIntoId", 0
              UNION ALL
              SELECT n.id, n."mergedIntoId", c.depth + 1
                FROM chain c JOIN public.normalized_jobs n ON n.id = c.next
               WHERE c.depth < 10)
            SELECT 1 FROM chain WHERE chain.next = m."jobId")
          AND CASE
                WHEN d."placeSources" IS NOT NULL THEN NOT (f.id = ANY (d."placeSources"))
                -- A decision from before the list: a copy linked after it is unseen.
                ELSE s."linkedAt" > d."decidedAt"
              END)
  RETURNING d.id
)
SELECT EXISTS (SELECT 1 FROM gone)
$$;
REVOKE EXECUTE ON FUNCTION public.drop_unseen_location_dismissal(uuid) FROM PUBLIC, anon, authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.place_sources_dismissals',
        invariantId: 'place-sources-fold-copies',
        label:
          'job_decisions_place_sources trigger and drop_unseen_location_dismissal',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'job_decisions',
          },
        },
        precheck: [],
        execute: [
          {
            description: 'job_decisions_place_sources and its trigger',
            sql: placeSourcesTrigger,
          },
          {
            description: 'drop_unseen_location_dismissal',
            sql: dropDismissal,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
