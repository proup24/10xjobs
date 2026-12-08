#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract';
import startContract from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/e89374584671c9ea6bf4793cd9bb302080eba9925a18ad05ae3ebb34b0688574/contract';
import endContract from '../../snapshots/e89374584671c9ea6bf4793cd9bb302080eba9925a18ad05ae3ebb34b0688574/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, fn, primaryKey, rawSql, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      // The pgvector pack installs `vector` in public; Supabase keeps extensions in its own
      // schema (advisor extension_in_public). Move it when that schema exists, and make sure this
      // session still resolves the unqualified vector(384) type below (Supabase roles already
      // have `extensions` in their search_path; this covers a session that does not).
      rawSql({
        id: 'extensions.vector_in_extensions_schema',
        label: 'Move pgvector to the extensions schema',
        operationClass: 'additive',
        target: {
          id: 'postgres',
          details: { schema: 'public', objectType: 'dependency', name: 'vector' },
        },
        precheck: [],
        execute: [
          {
            description: 'move the vector extension to extensions and keep it on the search_path',
            sql: `DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions')
     AND EXISTS (SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'vector' AND n.nspname <> 'extensions') THEN
    ALTER EXTENSION vector SET SCHEMA extensions;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'vector' AND n.nspname = 'extensions')
     AND NOT ('extensions' = ANY (current_schemas(false))) THEN
    PERFORM set_config('search_path', current_setting('search_path') || ', extensions', false);
  END IF;
END $$;`,
          },
        ],
        postcheck: [],
      }),
      this.createTable({
        schema: 'public',
        table: 'job_embeddings',
        columns: [
          col('chunkIndex', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('jobId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('jobUpdatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('model', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('textHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('vector', 'vector(384)', {
            notNull: true,
            codecRef: { codecId: 'pg/vector@1', typeParams: { length: 384 } },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'job_relevance',
        columns: [
          col('bestProfileId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
          col('bestScore', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
          col('historyScore', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
          col('jobId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('model', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('scoredAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('textScore', 'float8', { codecRef: { codecId: 'pg/float8@1' } }),
        ],
        constraints: [primaryKey(['jobId', 'model'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'profile_embeddings',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('matchVersion', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('model', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('profileId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('textHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('vector', 'vector(384)', {
            notNull: true,
            codecRef: { codecId: 'pg/vector@1', typeParams: { length: 384 } },
          }),
        ],
        constraints: [primaryKey(['profileId', 'model'])],
      }),
      this.addUnique({
        schema: 'public',
        table: 'job_embeddings',
        constraint: 'job_embeddings_jobId_model_chunkIndex_key',
        columns: ['jobId', 'model', 'chunkIndex'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'job_embeddings',
        index: 'job_embeddings_jobId_idx_623c8f77',
        columns: ['jobId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'job_embeddings',
        index: 'job_embeddings_model_jobId_idx_849b8a1d',
        columns: ['model', 'jobId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'job_relevance',
        index: 'job_relevance_jobId_idx_623c8f77',
        columns: ['jobId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'profile_embeddings',
        index: 'profile_embeddings_profileId_idx_d9cdfcaf',
        columns: ['profileId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'job_embeddings',
        foreignKey: {
          name: 'job_embeddings_jobId_fkey',
          columns: ['jobId'],
          references: { schema: 'public', table: 'normalized_jobs', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'job_relevance',
        foreignKey: {
          name: 'job_relevance_jobId_fkey',
          columns: ['jobId'],
          references: { schema: 'public', table: 'normalized_jobs', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'profile_embeddings',
        foreignKey: {
          name: 'profile_embeddings_profileId_fkey',
          columns: ['profileId'],
          references: { schema: 'public', table: 'profiles', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.enableRowLevelSecurity({ schema: 'public', table: 'job_embeddings' }),
      this.enableRowLevelSecurity({ schema: 'public', table: 'job_relevance' }),
      this.enableRowLevelSecurity({ schema: 'public', table: 'profile_embeddings' }),
      // The PSL cannot express an index method, an opclass or a partial HNSW index, so it is raw.
      // pgvector may sit in public or in Supabase's extensions schema; the block qualifies the
      // opclass with whichever schema the extension is in, so it resolves in both.
      rawSql({
        id: 'indexes.job_embeddings_vector_hnsw',
        label: 'HNSW cosine index on the whole-job vectors',
        operationClass: 'additive',
        target: {
          id: 'postgres',
          details: { schema: 'public', objectType: 'index', name: 'job_embeddings_vector_hnsw' },
        },
        precheck: [],
        execute: [
          {
            description: 'create the partial HNSW index with the vector_cosine_ops opclass',
            sql: `DO $$
DECLARE ext_schema text;
BEGIN
  SELECT n.nspname INTO ext_schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'vector';
  IF ext_schema IS NULL THEN RAISE EXCEPTION 'pgvector is not installed'; END IF;
  EXECUTE format('CREATE INDEX job_embeddings_vector_hnsw ON public.job_embeddings USING hnsw (vector %I.vector_cosine_ops) WHERE "chunkIndex" = -1', ext_schema);
END $$;`,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
