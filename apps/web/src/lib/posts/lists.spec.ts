// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { matchRow } from '@/components/matches/test-fixtures';
import { failedReasons, pickFailedReason, toListRow } from './lists';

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
