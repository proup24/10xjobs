#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/55b801a1cac1bb7d13cf7f17e77f8608c36360b481748608b099a738c30ec75f/contract';
import startContract from '../../snapshots/55b801a1cac1bb7d13cf7f17e77f8608c36360b481748608b099a738c30ec75f/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/bd0137de187d23682f3e25929e1c54d388d8786871dc6cd78b779cd60ec96c64/contract';
import endContract from '../../snapshots/bd0137de187d23682f3e25929e1c54d388d8786871dc6cd78b779cd60ec96c64/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  sql,
} from '@prisma/orm-postgres/migration';

// The column only; the trigger that fills it and drop_unseen_location_dismissal are in
// 20261216T1109_place_sources_functions.

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'job_decisions',
        column: col('placeSources', 'uuid[]', {
          codecRef: { codecId: 'pg/uuid@1', many: true },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'job_decisions',
        constraint: 'job_decisions_placeSources_elem_not_null_4b91a97c',
        expression: sql`array_position("placeSources", NULL) IS NULL`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
