#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/877ea0d0e319803423f138834c8bd57a7070b7e0659533a7c994b5fca2152f2b/contract';
import endContract from '../../snapshots/877ea0d0e319803423f138834c8bd57a7070b7e0659533a7c994b5fca2152f2b/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/c308242543f05660cea57485425317f7d1033b3ce78c0d44e9d571fb10ec7f9a/contract';
import startContract from '../../snapshots/c308242543f05660cea57485425317f7d1033b3ce78c0d44e9d571fb10ec7f9a/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'normalized_jobs',
        column: col('places', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
