#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/3917c93cedd58cdf6155b3d20139a66b03df9ae02c0b5b551f3d6a9934cbe80b/contract';
import endContract from '../../snapshots/3917c93cedd58cdf6155b3d20139a66b03df9ae02c0b5b551f3d6a9934cbe80b/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract';
import startContract from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// NOTE: advancing the `db` ref in ../refs/db.json writes `invariants: []`; re-add every earlier
// invariant and the one of this migration (block-author-labels-triggers).
//
// Blocking a LinkedIn post author dismisses the user's undecided matches from that author (spec
// 2026-12-04-block-author-labels-design). The planned check changes come first (reason
// 'blocked_author', source 'block'); then the two triggers. They use the existing
// public.post_author_keys(jsonb) (20261127T1619_post_reads), which already returns the lowercased,
// deduplicated key of each sources[].author and sources[].original.author, as the engine's
// postAuthors (matcher.repository.ts) does (it also lists an empty key, which no block matches). A job
// that already has a decision is never changed by a block; an unblock deletes only source
// 'block' rows, and only on jobs with no remaining blocked author of that user.

const labelFunction = String.raw`CREATE OR REPLACE FUNCTION public.label_blocked_author_jobs() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.job_decisions ("userId", "jobId", status, reason, source, "matchSnapshot")
  SELECT NEW."userId", m."jobId", 'dismissed', 'blocked_author', 'block',
         jsonb_agg(jsonb_build_object('profileId', m."profileId", 'outcome', m.outcome,
                   'matcherVersion', m."matcherVersion", 'checks', m.checks))
  FROM public.job_matches m
  JOIN public.normalized_jobs j ON j.id = m."jobId" AND j.kind = 'post_role'
  JOIN public.normalized_jobs pj ON pj.id = j."parentJobId"
  WHERE m."userId" = NEW."userId"
    AND NEW."authorKey" = ANY (public.post_author_keys(pj."postSources"))
  GROUP BY m."jobId"
  ON CONFLICT ("userId", "jobId") DO NOTHING;
  RETURN NULL;
END
$$;
REVOKE EXECUTE ON FUNCTION public.label_blocked_author_jobs() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS label_blocked_author_jobs ON public.blocked_authors;
CREATE TRIGGER label_blocked_author_jobs AFTER INSERT ON public.blocked_authors
  FOR EACH ROW EXECUTE FUNCTION public.label_blocked_author_jobs();`;

const unlabelFunction = String.raw`CREATE OR REPLACE FUNCTION public.unlabel_blocked_author_jobs() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.job_decisions d
  USING public.normalized_jobs j, public.normalized_jobs pj
  WHERE d."userId" = OLD."userId" AND d.source = 'block'
    AND j.id = d."jobId" AND j.kind = 'post_role'
    AND pj.id = j."parentJobId"
    AND OLD."authorKey" = ANY (public.post_author_keys(pj."postSources"))
    AND NOT EXISTS (
      SELECT 1 FROM public.blocked_authors b
      WHERE b."userId" = OLD."userId"
        AND b."authorKey" = ANY (public.post_author_keys(pj."postSources")));
  RETURN NULL;
END
$$;
REVOKE EXECUTE ON FUNCTION public.unlabel_blocked_author_jobs() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS unlabel_blocked_author_jobs ON public.blocked_authors;
CREATE TRIGGER unlabel_blocked_author_jobs AFTER DELETE ON public.blocked_authors
  FOR EACH ROW EXECUTE FUNCTION public.unlabel_blocked_author_jobs();`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'job_decisions',
        constraint: 'job_decisions_reason_f322f92c',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'job_decisions',
        constraint: 'job_decisions_source_687a1c8c',
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'job_decisions',
        constraint: 'job_decisions_reason_4667154e',
        expression: sql`reason IS NULL OR reason IN ('role','seniority','location','stack','salary','contract','languages','work_authorization','company','other','blocked_author')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'job_decisions',
        constraint: 'job_decisions_source_59e77594',
        expression: sql`source IN ('app','webhook','email','block')`,
      }),
      rawSql({
        id: 'triggers.blocked_author_labels',
        invariantId: 'block-author-labels-triggers',
        label:
          'blocked_authors: an insert dismisses the undecided matches, a delete removes those dismissals',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'blocked_authors',
          },
        },
        precheck: [],
        execute: [
          {
            description: 'label_blocked_author_jobs and its trigger',
            sql: labelFunction,
          },
          {
            description: 'unlabel_blocked_author_jobs and its trigger',
            sql: unlabelFunction,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
