import { describe, expect, it } from 'vitest';
import { withCatalog } from './support/pg.js';

const FIRST_SEEN = '2026-12-03T10:00:00Z';

const effective = (
  postedAt: string | null,
  publishedAt: string | null,
): Promise<string> =>
  withCatalog(async (c) => {
    const { rows } = await c.query<{ at: Date }>(
      `SELECT public.effective_posted_at($1::timestamptz, $2::text, $3::timestamptz) AS at`,
      [postedAt, publishedAt, FIRST_SEEN],
    );
    return rows[0].at.toISOString();
  });

describe('effective_posted_at', () => {
  it('postedAt wins', async () => {
    expect(await effective('2026-12-02T08:30:00Z', '2026-12-01T15:00:00')).toBe(
      '2026-12-02T08:30:00.000Z',
    );
  });

  it('publishedAt date at 00:00 UTC when postedAt is null', async () => {
    expect(await effective(null, '2026-12-01T15:00:00')).toBe(
      '2026-12-01T00:00:00.000Z',
    );
  });

  it('firstSeenAt when both are null', async () => {
    expect(await effective(null, null)).toBe('2026-12-03T10:00:00.000Z');
  });

  it('a malformed publishedAt falls back to firstSeenAt', async () => {
    expect(await effective(null, 'last week')).toBe('2026-12-03T10:00:00.000Z');
  });

  it('an impossible publishedAt date never raises', async () => {
    expect(await effective(null, '2026-02-30')).toBe(
      '2026-03-02T00:00:00.000Z',
    );
  });

  it('a publishedAt with month 13 falls back to firstSeenAt', async () => {
    expect(await effective(null, '2026-13-01')).toBe(
      '2026-12-03T10:00:00.000Z',
    );
  });
});
