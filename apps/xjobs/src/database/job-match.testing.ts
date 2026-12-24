import { randomUUID } from 'node:crypto';
import type { DatabaseClient } from '@xjobs/database';

/** A new user with a published profile that qualified the job; returns the user's id. */
export async function seedJobMatch(
  db: DatabaseClient,
  jobId: string,
  extractionId: string,
): Promise<string> {
  const userId = randomUUID();
  for (const statement of [
    db.raw
      .sql`INSERT INTO auth.users (id, aud, role, email) VALUES (${userId}::uuid, 'authenticated', 'authenticated', ${`${userId}@example.com`})`,
    db.raw
      .sql`INSERT INTO users (id, "createdAt", "updatedAt") VALUES (${userId}::uuid, now(), now()) ON CONFLICT (id) DO NOTHING`,
    // Profiles name their languages from this list; a test database may start empty.
    db.raw
      .sql`INSERT INTO iso_languages (code, label) VALUES ('en', 'English') ON CONFLICT (code) DO NOTHING`,
  ])
    await db.execute(statement.affectedCount().build());
  const profile = await db.orm.public.Profile.create({
    userId,
    position: 'backend_engineer',
    yearsOfExperience: 6,
    timezoneCurrent: 60,
    timezoneMin: -60,
    timezoneMax: 180,
    engagements: ['employee'],
    seniorities: ['senior'],
    noticePeriodDays: 30,
    contractTypes: ['full_time'],
    locations: { remote: [], hybrid: [], onsite: [] },
    languages: [{ lang: 'en', level: 'fluent' }],
    salaryMin: null,
    salaryCurrency: null,
    salaryPeriod: null,
    acceptsAnyCurrency: true,
    acceptedCurrencies: [],
    state: 'published',
    publishedAt: new Date(),
  } as never);
  await db.orm.public.JobMatch.create({
    userId,
    profileId: profile.id,
    jobId,
    extractionId,
    factsHash: 'h1',
    matcherVersion: 1,
    outcome: 'qualified',
    unverified: false,
    reviewRule: null,
    reviewField: null,
    stackMissing: 0,
    checks: [],
    decidedAt: new Date(),
    profileVersion: profile.matchVersion,
    eligibilityVersion: 0,
  } as never);
  return userId;
}
