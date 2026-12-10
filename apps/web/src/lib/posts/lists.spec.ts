// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { matchRow } from '@/components/matches/test-fixtures';
import type { PostDetails } from './load';
import {
  failedReasons,
  pickFailedReason,
  reviewDestination,
  toListRow,
} from './lists';

const role = (over: Parameters<typeof matchRow>[0]) =>
  matchRow({ kind: 'post_role', ...over });
describe('failedReasons', () => {
  it("keeps each row's first failed check, by job and profile", () => {
    const rows = [
      role({
        jobId: 'a',
        profileId: 'p1',
        checks: [
          { outcome: 'pass', reason: 'ok' },
          { outcome: 'fail', reason: 'one' },
          { outcome: 'fail', reason: 'later' },
        ],
      }),
      role({
        jobId: 'a',
        profileId: 'p2',
        checks: [{ outcome: 'fail', reason: 'two' }],
      }),
      role({ jobId: 'b', checks: null }),
    ];
    expect(failedReasons(rows)).toEqual({ a: { p1: 'one', p2: 'two' } });
  });
});

describe('pickFailedReason', () => {
  it("prefers the profile's own reason, else the first", () => {
    const by = { p1: 'one', p2: 'two' };
    expect(pickFailedReason(by, 'p2')).toBe('two');
    expect(pickFailedReason(by, 'all')).toBe('one');
    expect(pickFailedReason(undefined, 'all')).toBeNull();
  });
});

describe('toListRow', () => {
  it('drops checks, description and conflicts, and keeps only the arrangement facts', () => {
    const r = toListRow(
      role({
        checks: [{ outcome: 'fail', reason: 'x' }],
        descriptionText: 'long',
        conflicts: [{}],
      }),
    );
    expect(r.checks).toBeNull();
    expect(r.descriptionText).toBeNull();
    expect(r.conflicts).toBeNull();
    expect(Object.keys(r.facts as object).sort()).toEqual([
      'arrangement',
      'openings',
    ]);
    expect((r.facts as { openings: object[] }).openings[0]).toEqual({
      arrangements: [{ code: 'remote', label: 'Remote' }],
    });
  });

  it('keeps null facts null', () => {
    expect(toListRow(role({ facts: null })).facts).toBeNull();
  });
});

describe('reviewDestination', () => {
  const d = (email: unknown, value: string, confidence: string) =>
    ({
      howToApply: { kinds: ['email'], email, links: [] },
      verdict: { value, reason: 'hiring', confidence },
    }) as unknown as PostDetails;

  it('is held_sure for a sure hiring post with an email', () => {
    expect(reviewDestination(d('Jo@Acme.com', 'hiring', 'sure'))).toBe(
      'held_sure',
    );
  });

  it('is held_unsure for an unsure hiring post with an email', () => {
    expect(reviewDestination(d('jo@acme.com', 'hiring', 'unsure'))).toBe(
      'held_unsure',
    );
  });

  it('is matches without a usable address', () => {
    expect(reviewDestination(d(null, 'hiring', 'sure'))).toBe('matches');
    expect(reviewDestination(d('not an address', 'hiring', 'sure'))).toBe(
      'matches',
    );
  });

  it('is matches when the verdict is not hiring', () => {
    expect(reviewDestination(d('jo@acme.com', 'not_hiring', 'sure'))).toBe(
      'matches',
    );
  });

  it('is matches for no details', () => {
    expect(reviewDestination(null)).toBe('matches');
  });
});
