import type { ExtractionDocument } from '../schema';
import type { GoldenCase } from './golden';

export interface RoleKindCheckResult {
  caseId: string;
  pass: boolean;
  want: string;
  got: string | null;
}

/** A marked case's labelled role kind against the one the document reads; null when unmarked or unlabelled. */
export function checkRoleKind(
  doc: ExtractionDocument,
  c: GoldenCase,
): RoleKindCheckResult | null {
  if (!c.roleKindCheck || c.expected.roleKind === undefined) return null;
  const got = doc.position.value?.roleKind ?? null;
  return {
    caseId: c.id,
    pass: got === c.expected.roleKind,
    want: c.expected.roleKind,
    got,
  };
}

/** The result for a marked case whose role was never extracted: a failure with nothing read. */
export function missedRoleKind(c: GoldenCase): RoleKindCheckResult | null {
  if (!c.roleKindCheck || c.expected.roleKind === undefined) return null;
  return { caseId: c.id, pass: false, want: c.expected.roleKind, got: null };
}
