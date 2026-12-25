#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/7859a21d4d12b49d13d394911ffee63a0233a06de52b0871c6c01c279be9ed7d/contract';
import endContract from '../../snapshots/7859a21d4d12b49d13d394911ffee63a0233a06de52b0871c6c01c279be9ed7d/contract.json' with { type: 'json' };
import startContract from '../../snapshots/7859a21d4d12b49d13d394911ffee63a0233a06de52b0871c6c01c279be9ed7d/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// Blocking an author timed out (spec 2026-12-24-block-author-timeout-design): the triggers of
// 20261204T2216_block_author_labels walked the link group of every post role match of the user
// before narrowing to the author. They now start from the author's posts, found through a partial
// GIN index on post_author_keys("postSources"). The link-group helpers stay as they are. No
// EXCEPTION block: a block saves with its labels or not at all.
//
// What the SQL can't show:
// - The lookup is written `post_author_keys(...) @> ARRAY[key]`: a GIN index serves `@>`, never
//   `key = ANY (...)`.
// - The CTEs are MATERIALIZED: inlined, Postgres runs the group walks (job_link_group,
//   link_group_has_author) before the cheap filters and walks every match or decision again.
// - Unblock also checks `linked` (the user's block decisions on roles that have link keys): a
//   listing can join a group after the label was written, and links through a listing may not work
//   in both directions, so the author's roles alone do not reach every label to remove.
//
// The contract does not change, so the `db` ref keeps its hash and gains the invariant.

const authorIndex = String.raw`CREATE INDEX IF NOT EXISTS normalized_jobs_post_author_keys_gin
  ON public.normalized_jobs USING gin (public.post_author_keys("postSources"))
  WHERE kind = 'post';
COMMENT ON FUNCTION public.post_author_keys(jsonb) IS
  'Indexed by normalized_jobs_post_author_keys_gin: a migration that changes this function must also REINDEX it.';`;

const labelFunction = String.raw`CREATE OR REPLACE FUNCTION public.label_blocked_author_jobs() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  WITH author_roles AS MATERIALIZED (
    SELECT r.id, r."linkKeys"
      FROM public.normalized_jobs p
      JOIN public.normalized_jobs r ON r."parentJobId" = p.id AND r.kind = 'post_role'
     WHERE p.kind = 'post'
       AND public.post_author_keys(p."postSources") @> ARRAY[NEW."authorKey"]
  ), candidates AS MATERIALIZED (
    SELECT id FROM author_roles
    UNION
    SELECT g.id FROM author_roles a CROSS JOIN LATERAL public.job_link_group(a.id) g(id)
     WHERE cardinality(a."linkKeys") > 0
  ), labelled AS MATERIALIZED (
    SELECT c.id FROM candidates c
      JOIN public.normalized_jobs j ON j.id = c.id AND j.kind = 'post_role'
     WHERE EXISTS (SELECT 1 FROM public.job_matches m
                    WHERE m."userId" = NEW."userId" AND m."jobId" = c.id)
       AND public.link_group_all_blocked(NEW."userId", c.id)
  )
  INSERT INTO public.job_decisions ("userId", "jobId", status, reason, source, "matchSnapshot")
  SELECT NEW."userId", m."jobId", 'dismissed', 'blocked_author', 'block',
         jsonb_agg(jsonb_build_object('profileId', m."profileId", 'outcome', m.outcome,
                   'matcherVersion', m."matcherVersion", 'checks', m.checks))
    FROM labelled l
    JOIN public.job_matches m ON m."jobId" = l.id AND m."userId" = NEW."userId"
   GROUP BY m."jobId"
  ON CONFLICT ("userId", "jobId") DO NOTHING;
  RETURN NULL;
END
$$;
REVOKE EXECUTE ON FUNCTION public.label_blocked_author_jobs() FROM PUBLIC, anon, authenticated;`;

const unlabelFunction = String.raw`CREATE OR REPLACE FUNCTION public.unlabel_blocked_author_jobs() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  WITH author_roles AS MATERIALIZED (
    SELECT r.id
      FROM public.normalized_jobs p
      JOIN public.normalized_jobs r ON r."parentJobId" = p.id AND r.kind = 'post_role'
     WHERE p.kind = 'post'
       AND public.post_author_keys(p."postSources") @> ARRAY[OLD."authorKey"]
  ), linked AS MATERIALIZED (
    SELECT d.id, d."jobId"
      FROM public.job_decisions d
      JOIN public.normalized_jobs j ON j.id = d."jobId" AND cardinality(j."linkKeys") > 0
     WHERE d."userId" = OLD."userId" AND d.source = 'block'
  ), candidates AS MATERIALIZED (
    SELECT d.id, d."jobId"
      FROM public.job_decisions d JOIN author_roles a ON a.id = d."jobId"
     WHERE d."userId" = OLD."userId" AND d.source = 'block'
    UNION
    SELECT l.id, l."jobId" FROM linked l
     WHERE public.link_group_has_author(l."jobId", OLD."authorKey")
  )
  DELETE FROM public.job_decisions d USING candidates c
   WHERE d.id = c.id AND NOT public.link_group_all_blocked(OLD."userId", c."jobId");
  RETURN NULL;
END
$$;
REVOKE EXECUTE ON FUNCTION public.unlabel_blocked_author_jobs() FROM PUBLIC, anon, authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'indexes.post_author_keys',
        invariantId: 'block-author-index',
        label: 'blocking an author starts from the author’s posts',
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
          {
            description:
              'normalized_jobs_post_author_keys_gin: the posts of an author',
            sql: authorIndex,
          },
          {
            description: 'label_blocked_author_jobs starts from the author',
            sql: labelFunction,
          },
          {
            description: 'unlabel_blocked_author_jobs starts from the author',
            sql: unlabelFunction,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
