#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/14fc5b9a4ef2273bd8449645d180e330fce694e08e79865a81f0bfcbcdd292b9/contract';
import startContract from '../../snapshots/14fc5b9a4ef2273bd8449645d180e330fce694e08e79865a81f0bfcbcdd292b9/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/55b801a1cac1bb7d13cf7f17e77f8608c36360b481748608b099a738c30ec75f/contract';
import endContract from '../../snapshots/55b801a1cac1bb7d13cf7f17e77f8608c36360b481748608b099a738c30ec75f/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'normalized_jobs',
        constraint: 'normalized_jobs_processing_reason_e7149f39',
      }),
      this.addColumn({
        schema: 'public',
        table: 'normalized_jobs',
        column: col('mergeReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'normalized_versions',
        column: col('foldBlockKey', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'normalized_jobs',
        constraint: 'normalized_jobs_merge_reason_e41a349f',
        expression: sql`"mergeReason" IS NULL OR ("mergeReason" IN ('fold') AND status = 'merged')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'normalized_jobs',
        constraint: 'normalized_jobs_processing_reason_4ee8fa71',
        expression: sql`"processingReason" IS NULL OR "processingReason" IN ('new', 'reopened', 'joined', 'folded')`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'normalized_versions',
        index: 'normalized_versions_fold_block_4bf10376',
        columns: ['foldBlockKey'],
        extras: { where: sql`"foldBlockKey" IS NOT NULL` },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
