#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/08095c8e991384c7e4f1c419bb6188515fca0b9d580a5bb5727e2caf1bc31f25/contract';
import endContract from '../../snapshots/08095c8e991384c7e4f1c419bb6188515fca0b9d580a5bb5727e2caf1bc31f25/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/e379961d3cf11e29c7d1b111c062de38ab0c7f5caac737fea8dc254ddf21ab48/contract';
import startContract from '../../snapshots/e379961d3cf11e29c7d1b111c062de38ab0c7f5caac737fea8dc254ddf21ab48/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'collection_ticks',
        columns: [
          col('channel', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('doneQueryIds', 'uuid[]', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1', many: true },
          }),
          col('finishedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('plannedQueryIds', 'uuid[]', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1', many: true },
          }),
          col('tickAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'collection_ticks_channel_check_b2699671',
            sql`"channel" IN ('LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY', 'LINKEDIN_POSTS', 'GREEN_HOUSE', 'ASHBY', 'INDEED')`,
          ),
          checkExpression(
            'collection_ticks_doneQueryIds_elem_not_null_a73de9d6',
            sql`array_position("doneQueryIds", NULL) IS NULL`,
          ),
          checkExpression(
            'collection_ticks_plannedQueryIds_elem_not_null_a899ca4b',
            sql`array_position("plannedQueryIds", NULL) IS NULL`,
          ),
        ],
      }),
      this.addUnique({
        schema: 'public',
        table: 'collection_ticks',
        constraint: 'collection_ticks_channel_tickAt_key',
        columns: ['channel', 'tickAt'],
      }),
      this.enableRowLevelSecurity({ schema: 'public', table: 'collection_ticks' }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
