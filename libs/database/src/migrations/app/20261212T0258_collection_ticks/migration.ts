#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/5ca542d0d882c3ebe771dd5d7289cae9605df10121d0753fbb5df3980062f0c9/contract';
import startContract from '../../snapshots/5ca542d0d882c3ebe771dd5d7289cae9605df10121d0753fbb5df3980062f0c9/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/cfe712852e82366cd81ab7458b7adcea0611b1344bd7ea15f294c4069008bd4a/contract';
import endContract from '../../snapshots/cfe712852e82366cd81ab7458b7adcea0611b1344bd7ea15f294c4069008bd4a/contract.json' with { type: 'json' };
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
