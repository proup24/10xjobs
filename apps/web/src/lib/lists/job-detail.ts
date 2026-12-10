import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import { loadEmail, type EmailRecord } from '@/lib/applications/emails';
import { publishedRows, type MatchRow } from '@/lib/matches/group';
import { loadMatch } from '@/lib/matches/load';
import { loadPostings, type JobPosting } from '@/lib/matches/postings';
import { loadHandEmail, type HandEmail } from '@/lib/posts/hand-send';
import {
  loadPostDetails,
  loadRescues,
  type PostDetails,
  type RescueRow,
} from '@/lib/posts/load';
import type { PostList } from '@/lib/posts/view-state';
import { UUID } from '@/lib/setup/answers';
import { fetchAppDecision, type DecisionRow } from './fetch';
import type { DetailScope } from './keys';

type Client = SupabaseClient<Database>;

/**
 * The open job as `jobKey(scope, id)` caches it, the same for every list: the job's match rows
 * of every outcome (closed ones left out). A post adds its details, its newest hand email, and
 * the user's rescues that concern it (its own, or a Junk rescue of its post that covers it); a
 * listing (job board, Indeed) adds the postings merged into it. On Applications, the rows are
 * every outcome and kind, seen or not and closed included, with the postings, the user's
 * decision as its Applications row, and the newest sent (or maybe-sent) email in full.
 */
export type JobDetail = {
  rows: MatchRow[];
  details: PostDetails | null;
  handEmail: HandEmail | null;
  rescues: RescueRow[];
  postings: JobPosting[];
  /** Applications: the user's decision; null without one. */
  decision: DecisionRow | null;
  /** Applications: the job's newest sent (or maybe-sent) email; null without one. */
  email: EmailRecord | null;
};

export const NO_JOB_DETAIL: JobDetail = {
  rows: [],
  details: null,
  handEmail: null,
  rescues: [],
  postings: [],
  decision: null,
  email: null,
};

/**
 * Reads one job's detail for a scope, in parallel. A malformed id reads nothing (Postgres would
 * fail on the uuid, 22P02) and gives the empty detail. An Applications email's Gmail link takes
 * the connected address from the page, once the engine answers.
 */
export async function fetchJobDetail(
  supabase: Client,
  userId: string,
  scope: DetailScope,
  jobId: string,
): Promise<JobDetail> {
  if (!UUID.test(jobId)) return NO_JOB_DETAIL;
  if (scope === 'applications') {
    const [decision, rows, postings, email] = await Promise.all([
      fetchAppDecision(supabase, jobId),
      // Every outcome and kind, seen or not: "Why it matched" shows while one row is left.
      loadMatch(supabase, jobId, null, null, false),
      loadPostings(supabase, jobId),
      loadEmail(supabase, jobId),
    ]);
    return { ...NO_JOB_DETAIL, rows, postings, decision, email };
  }
  if (scope !== 'posts') {
    const [rows, postings] = await Promise.all([
      // Every outcome: each list keeps its own below, so one cached read serves them all.
      loadMatch(supabase, jobId, null, 'job'),
      loadPostings(supabase, jobId),
    ]);
    return {
      ...NO_JOB_DETAIL,
      rows: rows.filter((r) => !r.closed),
      postings,
    };
  }
  const [rows, details, handEmail, rescues] = await Promise.all([
    // Every outcome: each list keeps its own below, so one cached read serves them all.
    loadMatch(supabase, jobId, null, 'post_role'),
    loadPostDetails(supabase, jobId),
    loadHandEmail(supabase, userId, jobId),
    loadRescues(supabase),
  ]);
  return {
    rows: rows.filter((r) => !r.closed),
    details,
    handEmail,
    postings: [],
    decision: null,
    email: null,
    rescues: rescues.filter(
      (r) => r.jobId === jobId || r.coveredJobIds?.includes(jobId),
    ),
  };
}

/** A row's outcome once the user's review choice applies, as `match_details` filters it. */
const effective = (r: MatchRow) => r.reviewChoice ?? r.outcome;

/**
 * The open job's rows for a list, published profiles only; null on Junk (a Junk post has no
 * match row to show). On Matches and Held, the qualified rows (a review row moved to Matches
 * included), or all of a rescued job's rows; on Review and Disqualified, the rows that are in
 * that list. A Disqualified role there for its blocked address (`blockedAddress`) has no
 * rejected row: its qualified rows, as the list read them.
 */
export function selectedFor(
  detail: JobDetail,
  jobId: string,
  list: PostList,
  profiles: { id: string; state: 'draft' | 'published' }[],
  blockedAddress = false,
): MatchRow[] | null {
  if (list === 'junk') return null;
  const rows = publishedRows(detail.rows, profiles);
  if (list === 'review') return rows.filter((r) => effective(r) === 'review');
  if (list === 'disqualified')
    return rows.filter(
      (r) => effective(r) === (blockedAddress ? 'qualified' : 'rejected'),
    );
  const rescued = detail.rescues.some((r) => r.jobId === jobId);
  return rescued ? rows : rows.filter((r) => effective(r) === 'qualified');
}
