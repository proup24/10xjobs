import { describe, expect, it } from 'vitest';
import { fixtureHiringPost } from '../../schema/fixture-post.testing';
import type { PostDocument } from '../../schema/post-extraction';
import type { PostGoldenCase, PostGoldenRole } from './golden-posts';
import {
  type RoleKindRead,
  missedChecks,
  readOf,
  retryPasses,
} from './role-kind-retry';
import { scorePost } from './score-posts';

function labelRole(title: string, roleKind: string): PostGoldenRole {
  return {
    title,
    applyKinds: [],
    contactEmail: null,
    facts: { roleKind },
    reviewed: true,
    roleKindCheck: true,
  };
}

const CASE: PostGoldenCase = {
  rawItemId: 'raw-1',
  sources: [],
  verdict: { value: 'hiring', reason: 'hiring', reviewed: true },
  roles: [
    labelRole('Backend Engineer', 'backend'),
    labelRole('Senior Backend Engineer', 'backend'),
  ],
  note: null,
};

/** The fixture post with each role's kind set; `only` keeps just the first role. */
function post(kinds: [string, string], only = false): PostDocument {
  const doc = fixtureHiringPost();
  const roles = doc.roles.map((r, i) => ({
    ...r,
    facts: {
      ...r.facts,
      position: {
        ...r.facts.position,
        value: { ...r.facts.position.value!, roleKind: kinds[i] },
      },
    },
  })) as PostDocument['roles'];
  return { ...doc, roles: only ? roles.slice(0, 1) : roles };
}

const score = (doc: PostDocument) =>
  scorePost(CASE, { doc }, { index: 4 }) as ReturnType<typeof scorePost>;

describe('missedChecks', () => {
  it('returns the role whose kind misreads, not the one that matches', () => {
    const missed = missedChecks(score(post(['tech_lead', 'backend'])));
    expect(missed.map((m) => m.caseId)).toEqual(['4:backend-engineer']);
    expect(missed[0]).toMatchObject({ want: 'backend', got: 'tech_lead' });
  });

  it('returns [] when every checked role matches', () => {
    expect(missedChecks(score(post(['backend', 'backend'])))).toEqual([]);
  });

  it('returns [] for a failed generation', () => {
    expect(
      missedChecks(scorePost(CASE, { failed: ['x'] }, { index: 4 })),
    ).toEqual([]);
  });
});

describe('readOf', () => {
  it('gives a misread role its kind and confidence', () => {
    expect(
      readOf(score(post(['tech_lead', 'backend'])), '4:backend-engineer', 2),
    ).toEqual({
      read: 2,
      got: 'tech_lead',
      confidence: 'sure',
      pass: false,
      failed: null,
    });
  });

  it('passes a role read right', () => {
    expect(
      readOf(score(post(['backend', 'backend'])), '4:backend-engineer', 3),
    ).toMatchObject({ read: 3, got: 'backend', pass: true });
  });

  it('fails a checked role the read did not extract', () => {
    expect(
      readOf(
        score(post(['backend', 'backend'], true)),
        '4:senior-backend-engineer',
        2,
      ),
    ).toEqual({
      read: 2,
      got: null,
      confidence: null,
      pass: false,
      failed: null,
    });
  });

  it('carries the errors of a generation that never validated', () => {
    expect(
      readOf(
        scorePost(CASE, { failed: ['x'] }, { index: 4 }),
        '4:backend-engineer',
        3,
      ),
    ).toEqual({
      read: 3,
      got: null,
      confidence: null,
      pass: false,
      failed: ['x'],
    });
  });
});

describe('retryPasses', () => {
  const r = (read: 2 | 3, pass: boolean): RoleKindRead => ({
    read,
    got: null,
    confidence: null,
    pass,
    failed: null,
  });

  it('passes only when reads 2 and 3 are both right', () => {
    expect(
      retryPasses({ reads: [r(2, true), r(3, true)], notRun: false }),
    ).toBe(true);
  });

  it('fails when the second retry misses', () => {
    expect(
      retryPasses({ reads: [r(2, true), r(3, false)], notRun: false }),
    ).toBe(false);
  });

  it('fails when the first retry misses and the second was never needed', () => {
    expect(retryPasses({ reads: [r(2, false)], notRun: false })).toBe(false);
  });

  it('fails when a retry was stopped by a limit', () => {
    expect(retryPasses({ reads: [r(2, true)], notRun: true })).toBe(false);
    expect(retryPasses({ reads: [], notRun: true })).toBe(false);
  });
});
