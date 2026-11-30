#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/2ca1f02a659d009525703ba6c1edfec4e23caa93f7535e76f415ca2f8f095f82/contract';
import startContract from '../../snapshots/2ca1f02a659d009525703ba6c1edfec4e23caa93f7535e76f415ca2f8f095f82/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract';
import endContract from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

// Slice 05 part 2 (spec 2026-11-29-send-email-design, "Email table": kept forever while the
// user exists): deleting a profile no longer deletes its email_sends rows. profileId becomes
// nullable with a single-column foreign key to profiles(id) ON DELETE SET NULL (a composite
// (profileId, userId) SET NULL would null userId too); userId keeps its own cascade to the user.
// The rules count a row without a profile like any other; email_claim re-picks the profile of an
// automatic row and skips a hand row whose profile is gone (bad_profile).

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropConstraint({
        schema: 'public',
        table: 'email_sends',
        constraint: 'email_sends_profileId_userId_fkey',
        kind: 'foreignKey',
      }),
      this.dropIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_profileId_userId_idx_2d3ae1fb',
      }),
      this.dropNotNull({
        schema: 'public',
        table: 'email_sends',
        column: 'profileId',
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_profileId_idx_d9cdfcaf',
        columns: ['profileId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_sends',
        foreignKey: {
          name: 'email_sends_profileId_fkey',
          columns: ['profileId'],
          references: { schema: 'public', table: 'profiles', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
