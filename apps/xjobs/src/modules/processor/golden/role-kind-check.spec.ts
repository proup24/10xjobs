import { describe, expect, it } from 'vitest';
import { fixtureDocument } from '../schema/fixture.testing';
import type { ExtractionDocument } from '../schema';
import type { GoldenCase } from './golden';
import { checkRoleKind, missedRoleKind } from './role-kind-check';

function marked(roleKind: string | undefined, check = true): GoldenCase {
  return {
    id: 'rk1',
    input: { title: 't', description: 'd' },
    expected: roleKind === undefined ? {} : { roleKind },
    drafted: {},
    ...(check ? { roleKindCheck: true as const } : {}),
  };
}

function docWith(roleKind: string): ExtractionDocument {
  const doc = fixtureDocument();
  return {
    ...doc,
    position: {
      ...doc.position,
      value: { ...doc.position.value!, roleKind },
    },
  } as ExtractionDocument;
}

describe('checkRoleKind', () => {
  it('is null for an unmarked case', () => {
    expect(
      checkRoleKind(docWith('tech_lead'), marked('tech_lead', false)),
    ).toBeNull();
  });

  it('is null when the case labels no role kind', () => {
    expect(checkRoleKind(docWith('tech_lead'), marked(undefined))).toBeNull();
  });

  it('passes when roleKind matches', () => {
    expect(checkRoleKind(docWith('tech_lead'), marked('tech_lead'))).toEqual({
      caseId: 'rk1',
      pass: true,
      want: 'tech_lead',
      got: 'tech_lead',
      confidence: 'sure',
    });
  });

  it('fails on a different kind', () => {
    expect(
      checkRoleKind(docWith('fullstack_engineer'), marked('tech_lead')),
    ).toMatchObject({
      pass: false,
      want: 'tech_lead',
      got: 'fullstack_engineer',
    });
  });
});

describe('missedRoleKind', () => {
  it('fails with nothing read', () => {
    expect(missedRoleKind(marked('tech_lead'))).toMatchObject({
      pass: false,
      want: 'tech_lead',
      got: null,
    });
  });

  it('is null for an unmarked case', () => {
    expect(missedRoleKind(marked('tech_lead', false))).toBeNull();
  });
});

describe('confidence', () => {
  it('carries the position confidence of the read', () => {
    const doc = docWith('tech_lead');
    const unsure = {
      ...doc,
      position: { ...doc.position, confidence: 'unsure' },
    } as ExtractionDocument;
    expect(checkRoleKind(unsure, marked('tech_lead'))?.confidence).toBe(
      'unsure',
    );
  });

  it('is null for a role that was not read', () => {
    expect(missedRoleKind(marked('tech_lead'))?.confidence).toBeNull();
  });
});
