#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/14fc5b9a4ef2273bd8449645d180e330fce694e08e79865a81f0bfcbcdd292b9/contract';
import endContract from '../../snapshots/14fc5b9a4ef2273bd8449645d180e330fce694e08e79865a81f0bfcbcdd292b9/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/877ea0d0e319803423f138834c8bd57a7070b7e0659533a7c994b5fca2152f2b/contract';
import startContract from '../../snapshots/877ea0d0e319803423f138834c8bd57a7070b7e0659533a7c994b5fca2152f2b/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'job_matches',
        column: col('fitSources', 'uuid[]', { codecRef: { codecId: 'pg/uuid@1', many: true } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'job_matches',
        column: col('placeFirstSeenAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'job_matches',
        column: col('placePostedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'job_matches',
        constraint: 'job_matches_fitSources_elem_not_null_47121b62',
        expression: sql`array_position("fitSources", NULL) IS NULL`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
