import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import { withCatalog } from './support/pg.js';
import { seedProfile } from './support/fixtures.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

afterAll(cleanupTestUsers);

const MIGRATION = join(
  __dirname,
  '../../../libs/database/src/migrations/app/20261212T0449_stack_profile_skills/ops.json',
);

const STACK_MISSING = join(
  __dirname,
  '../../../libs/database/src/migrations/app/20261213T0048_stack_missing/ops.json',
);

/** One data op's SQL, read from the migration so the test runs what ships. */
function opSql(id: string, migration = MIGRATION): string {
  const ops = JSON.parse(readFileSync(migration, 'utf8')) as {
    id: string;
    execute: { sql: string }[];
  }[];
  const op = ops.find((o) => o.id === id);
  if (!op) throw new Error(`op ${id} not found`);
  return op.execute[0].sql;
}

/** Runs fn in a transaction that is always rolled back. */
async function rolledBack(fn: (db: pg.Client) => Promise<void>) {
  await withCatalog(async (db) => {
    await db.query('BEGIN');
    try {
      await fn(db);
    } finally {
      await db.query('ROLLBACK');
    }
  });
}

type Skill = { technology: string; isMain: boolean };

async function skillsOf(db: pg.Client, profileId: string): Promise<Skill[]> {
  const { rows } = await db.query(
    `SELECT technology, "isMain" FROM public.profile_skills
      WHERE "profileId" = $1 ORDER BY technology`,
    [profileId],
  );
  return rows as Skill[];
}

async function matchVersion(db: pg.Client, profileId: string) {
  const { rows } = await db.query(
    `SELECT "matchVersion" FROM public.profiles WHERE id = $1`,
    [profileId],
  );
  return rows[0].matchVersion as number;
}

describe('flat profile skills', () => {
  let a: TestUser;

  beforeAll(async () => {
    a = await createTestUser();
  });

  it('the merge collapses copies of a technology and the seed marks the main stack', async () => {
    const merged = await seedProfile(a.id);
    const mixed = await seedProfile(a.id);
    const noFamily = await seedProfile(a.id);
    await rolledBack(async (db) => {
      // Back to the pre-migration shape: (profileId, technology) may repeat across domains.
      const { rows } = await db.query(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = 'public.profile_skills'::regclass AND contype = 'u'`,
      );
      for (const r of rows)
        await db.query(
          `ALTER TABLE public.profile_skills DROP CONSTRAINT "${r.conname}"`,
        );
      const insert = (profileId: string, technology: string, isMain: boolean) =>
        db.query(
          `INSERT INTO public.profile_skills (id, "userId", "profileId", technology, "isMain")
           VALUES (gen_random_uuid(), $1, $2, $3, $4)`,
          [a.id, profileId, technology, isMain],
        );
      // react as frontend and as fullstack; docker twice, one copy already main.
      await insert(merged, 'react', false);
      await insert(merged, 'react', false);
      await insert(merged, 'docker', true);
      await insert(merged, 'docker', false);
      await insert(mixed, 'typescript', false);
      await insert(mixed, 'docker', false);
      await insert(noFamily, 'docker', false);
      await insert(noFamily, 'aws', false);
      const before = await Promise.all(
        [merged, mixed, noFamily].map((p) => matchVersion(db, p)),
      );

      await db.query(opSql('data.profile_skills_merge_seed'));

      expect(await skillsOf(db, merged)).toEqual([
        { technology: 'docker', isMain: true },
        { technology: 'react', isMain: true },
      ]);
      // typescript has a language family (js_ts); docker has none.
      expect(await skillsOf(db, mixed)).toEqual([
        { technology: 'docker', isMain: false },
        { technology: 'typescript', isMain: true },
      ]);
      // Nothing would be main: every skill is.
      expect(await skillsOf(db, noFamily)).toEqual([
        { technology: 'aws', isMain: true },
        { technology: 'docker', isMain: true },
      ]);
      // Each profile is bumped exactly once, not once per changed row.
      const after = await Promise.all(
        [merged, mixed, noFamily].map((p) => matchVersion(db, p)),
      );
      expect(after).toEqual(before.map((v) => v + 1));
    });
  });

  it('a vendor_platform family is not a language family; a language with no family is main', async () => {
    const profile = await seedProfile(a.id);
    await rolledBack(async (db) => {
      await db.query(
        `INSERT INTO public.profile_skills (id, "userId", "profileId", technology)
         VALUES (gen_random_uuid(), $1, $2, 'salesforce'),
                (gen_random_uuid(), $1, $2, 'python'),
                (gen_random_uuid(), $1, $2, 'django'),
                (gen_random_uuid(), $1, $2, 'scala')`,
        [a.id, profile],
      );
      await db.query(opSql('data.profile_skills_merge_seed'));
      expect(await skillsOf(db, profile)).toEqual([
        { technology: 'django', isMain: true },
        { technology: 'python', isMain: true },
        { technology: 'salesforce', isMain: false },
        // A language with no family.
        { technology: 'scala', isMain: true },
      ]);
    });
  });

  it('replace_profile_skills stores technology and isMain', async () => {
    const profile = await seedProfile(a.id);
    const { error } = await a.client.rpc('replace_profile_skills', {
      p_profile_id: profile,
      p_skills: [{ technology: 'go', isMain: true }],
    });
    expect(error).toBeNull();
    const { data, error: readError } = await admin()
      .from('profile_skills')
      .select('technology, isMain')
      .eq('profileId', profile);
    expect(readError).toBeNull();
    expect(data).toEqual([{ technology: 'go', isMain: true }]);
  });

  it('replace_profile_skills: an omitted isMain is false', async () => {
    const profile = await seedProfile(a.id);
    const { error } = await a.client.rpc('replace_profile_skills', {
      p_profile_id: profile,
      p_skills: [{ technology: 'rust' }],
    });
    expect(error).toBeNull();
    const { data } = await admin()
      .from('profile_skills')
      .select('technology, isMain')
      .eq('profileId', profile);
    expect(data).toEqual([{ technology: 'rust', isMain: false }]);
  });

  it('a technology appears once per profile', async () => {
    const profile = await seedProfile(a.id);
    const { error } = await a.client.rpc('replace_profile_skills', {
      p_profile_id: profile,
      p_skills: [
        { technology: 'go', isMain: true },
        { technology: 'go', isMain: false },
      ],
    });
    expect(error?.code).toBe('23505');
  });

  it('the RPCs no longer name mastery, importance or domain', async () => {
    await withCatalog(async (db) => {
      const { rows } = await db.query(
        `SELECT p.proname, pg_get_functiondef(p.oid) AS def
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname IN ('replace_profile_skills', 'create_profile_from_setup', 'create_profile_from_draft')`,
      );
      expect(rows).toHaveLength(3);
      for (const r of rows) {
        expect(r.def).not.toMatch(/mastery|importance|domain/);
        expect(r.def).toContain('isMain');
      }
    });
  });

  it('profile_skills has no mastery, importance or domain column', async () => {
    await withCatalog(async (db) => {
      const { rows } = await db.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'profile_skills'
          ORDER BY column_name`,
      );
      expect(rows.map((r) => r.column_name)).toEqual([
        'createdAt',
        'id',
        'isMain',
        'profileId',
        'technology',
        'updatedAt',
        'userId',
      ]);
    });
  });
});

describe('tech_tags language flag and implies', () => {
  const tag = async (db: pg.Client, code: string) => {
    const { rows } = await db.query(
      `SELECT "isLanguage", implies FROM public.tech_tags WHERE code = $1`,
      [code],
    );
    return rows[0] as { isLanguage: boolean; implies: string[] };
  };

  it('the seed marks languages and framework implies', async () => {
    await withCatalog(async (db) => {
      expect((await tag(db, 'python')).isLanguage).toBe(true);
      expect((await tag(db, 'cpp')).isLanguage).toBe(true);
      expect((await tag(db, 'sql')).isLanguage).toBe(false);
      expect((await tag(db, 'html')).isLanguage).toBe(false);
      expect((await tag(db, 'fastapi')).implies).toContain('python');
      expect((await tag(db, 'nestjs')).implies).toEqual(
        expect.arrayContaining(['rest', 'nodejs']),
      );
    });
  });

  it('the migration sets the flag and appends missing implies once', async () => {
    await rolledBack(async (db) => {
      await db.query(`UPDATE public.tech_tags SET "isLanguage" = false`);
      await db.query(
        `UPDATE public.tech_tags SET implies = '{}' WHERE code IN ('fastapi', 'nextjs')`,
      );
      await db.query(
        `UPDATE public.tech_tags SET implies = '{rest}' WHERE code = 'nestjs'`,
      );
      // Twice: the second run changes nothing.
      await db.query(opSql('data.tech_tags_language_implies'));
      await db.query(opSql('data.tech_tags_language_implies'));

      for (const code of ['python', 'typescript', 'go', 'cpp', 'dart'])
        expect((await tag(db, code)).isLanguage).toBe(true);
      for (const code of ['sql', 'html', 'css', 'bash', 'powershell', 'react'])
        expect((await tag(db, code)).isLanguage).toBe(false);
      expect((await tag(db, 'fastapi')).implies).toEqual(['python']);
      expect((await tag(db, 'nextjs')).implies).toEqual(['react']);
      expect((await tag(db, 'nestjs')).implies).toEqual(['rest', 'nodejs']);
    });
  });
});

describe('nestjs implies typescript (20261213T0048_stack_missing)', () => {
  const implies = async (db: pg.Client, code: string) => {
    const { rows } = await db.query(
      `SELECT implies FROM public.tech_tags WHERE code = $1`,
      [code],
    );
    return (rows[0] as { implies: string[] }).implies;
  };
  const op = () =>
    opSql('data.tech_tags_nestjs_implies_typescript', STACK_MISSING);

  it('the seed has nestjs imply typescript, and nextjs does not', async () => {
    await withCatalog(async (db) => {
      expect(await implies(db, 'nestjs')).toContain('typescript');
      expect(await implies(db, 'nextjs')).not.toContain('typescript');
    });
  });

  it('the migration appends typescript once', async () => {
    await rolledBack(async (db) => {
      await db.query(
        `UPDATE public.tech_tags SET implies = '{rest,nodejs}' WHERE code = 'nestjs'`,
      );
      // Twice: the second run changes nothing.
      await db.query(op());
      await db.query(op());
      expect(await implies(db, 'nestjs')).toEqual([
        'rest',
        'nodejs',
        'typescript',
      ]);
      expect(await implies(db, 'nextjs')).not.toContain('typescript');
    });
  });

  it('the migration adds nothing while typescript is not approved', async () => {
    await rolledBack(async (db) => {
      await db.query(
        `UPDATE public.tech_tags SET implies = '{rest,nodejs}' WHERE code = 'nestjs'`,
      );
      await db.query(
        `UPDATE public.tech_tags SET status = 'proposed' WHERE code = 'typescript'`,
      );
      await db.query(op());
      expect(await implies(db, 'nestjs')).toEqual(['rest', 'nodejs']);
    });
  });
});
