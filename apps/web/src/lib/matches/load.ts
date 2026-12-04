import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import { loadError } from '@/lib/setup/load';
import type { MatchRow } from './group';

type Client = SupabaseClient<Database>;

/**
 * Which list to read, by effective outcome: the matches (a review row the user moved to
 * Matches included), or the review rows the user has not decided on.
 */
export type ListOutcome = 'qualified' | 'review' | 'rejected';

export type MatchKind = 'job' | 'post_role' | null;

/**
 * One job's full rows with that outcome, one per profile, regardless of age. A null
 * outcome reads every outcome and `seenOnly: false` also reads a job no channel the profile
 * has on found (Applications shows a decided job whatever the engine or the switches say).
 */
export async function loadMatch(
  supabase: Client,
  jobId: string,
  outcome: ListOutcome | null = 'qualified',
  kind: MatchKind = 'job',
  seenOnly = true,
): Promise<MatchRow[]> {
  const r = await supabase.rpc('match_details', {
    p_job_id: jobId,
    p_seen_only: seenOnly,
    // The generated args type has no null, but the function takes null as "any outcome".
    p_outcome: outcome as string,
    p_kind: kind as string,
  });
  if (r.error) throw loadError('match read', r.error);
  return r.data ?? [];
}
