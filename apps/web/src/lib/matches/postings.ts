import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import { UUID } from '@/lib/setup/answers';

type Row = Database['public']['Functions']['job_postings']['Returns'][number];

/**
 * One posting (a place) behind a job. The generated row type says these five are non-null,
 * but they are nullable in Postgres, so they are widened here. `fits`: the posting is one of
 * the places that fit one of the caller's qualified or review matches.
 */
export type JobPosting = Omit<
  Row,
  'title' | 'location' | 'postedAt' | 'postingUrl' | 'applyUrl'
> & {
  title: string | null;
  location: string | null;
  postedAt: string | null;
  postingUrl: string | null;
  applyUrl: string | null;
};

/**
 * The postings that fit first, then the rest, each group in the order given (the database's).
 * A database from before `fits`, `applyUrl` and `closed` (the web deploys first) leaves them
 * out: none fits, no apply link, open.
 */
export function fittingFirst(rows: Partial<JobPosting>[]): JobPosting[] {
  const all = rows.map(
    (r) =>
      ({
        ...r,
        applyUrl: r.applyUrl ?? null,
        closed: r.closed === true,
        fits: r.fits === true,
      }) as JobPosting,
  );
  return [...all.filter((p) => p.fits), ...all.filter((p) => !p.fits)];
}

/**
 * The postings merged into a job (one row when it has a single posting), fitting first. Empty without a
 * job, for a malformed id (the uuid argument would refuse it) and on a read error, which is
 * logged and never thrown: a failed read hides the section and doesn't break the page.
 */
export async function loadPostings(
  supabase: SupabaseClient<Database>,
  jobId: string | null,
): Promise<JobPosting[]> {
  if (!jobId || !UUID.test(jobId)) return [];
  const r = await supabase.rpc('job_postings', { p_job_id: jobId });
  if (r.error) {
    console.error('job postings read failed', r.error.code);
    return [];
  }
  return fittingFirst(r.data ?? []);
}
