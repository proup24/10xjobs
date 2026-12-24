import type { Confidence } from '../../schema';
import type { RoleKindCheckResult } from '../role-kind-check';
import type { PostScore } from './score-posts';

/** How many more times a post is read when a checked role kind missed on its first read. */
export const ROLE_KIND_RETRIES = 2;

/** One retry read of one checked role. */
export interface RoleKindRead {
  read: 1 | 2 | 3;
  got: string | null;
  confidence: Confidence | null;
  pass: boolean;
  /** The generation's errors when this read never validated. */
  failed: string[] | null;
}

/** The retries of one checked role that its first read missed. */
export interface RoleKindRetry {
  index: number;
  caseId: string;
  want: string;
  reads: RoleKindRead[];
  /** A retry this role needed was stopped by a limit before it ran. */
  notRun: boolean;
  pass: boolean;
}

/** The checked roles a generated first read missed; [] for a failed generation (it fails the run anyway). */
export function missedChecks(score: PostScore): RoleKindCheckResult[] {
  if (score.failed) return [];
  return score.roleFacts.flatMap((f) =>
    f.roleKindCheck && !f.roleKindCheck.pass ? [f.roleKindCheck] : [],
  );
}

/** One read's result for `caseId` from a read scored with scorePost (a failed generation: got null, pass false). */
export function readOf(
  score: PostScore,
  caseId: string,
  read: 1 | 2 | 3,
): RoleKindRead {
  const check = score.roleFacts.find(
    (f) => f.roleKindCheck?.caseId === caseId,
  )?.roleKindCheck;
  return {
    read,
    got: check?.got ?? null,
    confidence: check?.confidence ?? null,
    pass: check?.pass ?? false,
    failed: score.failed,
  };
}

/**
 * True only when reads 2 and 3 both exist and passed and no retry was stopped
 * by a limit. Read 1 is the miss that caused the retry and is ignored.
 */
export function retryPasses(
  retry: Pick<RoleKindRetry, 'reads' | 'notRun'>,
): boolean {
  if (retry.notRun) return false;
  return ([2, 3] as const).every((n) =>
    retry.reads.some((r) => r.read === n && r.pass),
  );
}
