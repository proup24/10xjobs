#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/5ca542d0d882c3ebe771dd5d7289cae9605df10121d0753fbb5df3980062f0c9/contract';
import startContract from '../../snapshots/5ca542d0d882c3ebe771dd5d7289cae9605df10121d0753fbb5df3980062f0c9/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/aaa11b24a3a8c137e6f06f355340d0fe3eef9bf8d51f8301b0117f5f9c4c7bfc/contract';
import endContract from '../../snapshots/aaa11b24a3a8c137e6f06f355340d0fe3eef9bf8d51f8301b0117f5f9c4c7bfc/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'job_matches',
        column: col('locationTier', 'int2', {
          codecRef: { codecId: 'pg/int2@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'job_matches',
        constraint: 'job_matches_location_tier_d84b8c76',
        expression: sql`"locationTier" IS NULL OR "locationTier" BETWEEN 1 AND 4`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
