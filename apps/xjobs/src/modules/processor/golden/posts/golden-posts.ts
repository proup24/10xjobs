import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PostDetail } from '../../../ingest/normalize/record';
import type { ApplyKind, Verdict } from '../../schema/post-extraction';
import type { GoldenFacts } from '../golden';
import type { LocationCheckLabel } from '../location-check';

/**
 * Who confirmed a label: the owner, or Claude's pre-label and Extract
 * agreeing (two Claude readings can share a mistake, so the report also shows
 * the bars on owner-reviewed cases alone).
 */
export type ReviewedBy = 'owner' | 'agreement';

/** What a human (or Claude's draft) says one role of a hiring post is. */
export interface PostGoldenRole {
  title: string;
  /** The employer as labelled; absent when it is a judgment call. Not scored. */
  employer?: string | null;
  applyKinds: ApplyKind[];
  contactEmail: string | null;
  facts: Partial<GoldenFacts>;
  /** A role counts only once a human sets `reviewed: true`. */
  reviewed: boolean;
  /** Who reviewed it; absent means the owner. */
  reviewedBy?: ReviewedBy;
  /** Set to check this role's opening scopes and time zones exactly. */
  locationCheck?: LocationCheckLabel;
  /** Set to require the model to read this role's labelled `roleKind`. */
  roleKindCheck?: true;
}

/** One real LinkedIn post and the labels Extract is scored against. */
export interface PostGoldenCase {
  /** The raw item id of the sample row this case was built from. */
  rawItemId: string;
  /** The post as Extract sees it (one entry per post object). */
  sources: PostDetail[];
  /** A verdict counts only once a human sets `reviewed: true`. */
  verdict: {
    value: Verdict;
    reason: string;
    reviewed: boolean;
    /** Who reviewed it; absent means the owner. */
    reviewedBy?: ReviewedBy;
  };
  roles: PostGoldenRole[];
  /**
   * Owner-approved: a genuinely ambiguous post. It is still run and scored,
   * but stays out of the `hiringKept` and role fact bars (never out of
   * `wrongSends` or `contactEmailExact`); the report lists it apart.
   */
  borderline?: true;
  /** The owner's note, or the pre-label description for an unreviewed case. */
  note: string | null;
}

export const POST_GOLDEN_FILE = join(__dirname, 'cases.json');

/** Every post golden case, in sample order. */
export function loadPostGolden(
  file: string = POST_GOLDEN_FILE,
): PostGoldenCase[] {
  return JSON.parse(readFileSync(file, 'utf8')) as PostGoldenCase[];
}
