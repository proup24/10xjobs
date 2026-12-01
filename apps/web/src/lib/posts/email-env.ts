import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import type { EmailEnv } from '@/lib/posts/email-reason';
import { loadSendingStatus } from '@/lib/sending/status';

type Client = SupabaseClient<Database>;

const WEEK_MS = 7 * 24 * 3600_000;

/** The statuses `post_email_block` calls settled (`email_settled`). */
const SETTLED = ['sent', 'failed', 'skipped', 'cancelled'];

/** The most held auto rows read, whatever their age: a held post stays in Matches until acted on. */
const HELD_LIMIT = 200;

/** The most question quotes read for the held roles of the page. */
const QUESTION_LIMIT = 500;

/**
 * What the page needs to word why a post is not emailed, loaded once: Gmail, the kill switch and
 * whether it was ever on from the engine (null when it cannot be read), and the user's settled
 * sends of the last week from `email_sends`, newest first, in one read: the counted ones (sent,
 * or failed and maybe sent) date `same_role`, and each role's own send words `email_settled`. A
 * failed read of either leaves that part empty: the reason words then say less, never wrong
 * things.
 */
export async function loadEmailEnv(
  supabase: Client,
  userId: string,
  now: Date,
): Promise<EmailEnv> {
  const since = new Date(now.getTime() - WEEK_MS).toISOString();
  const [status, sends, heldSends] = await Promise.all([
    loadSendingStatus(),
    supabase
      .from('email_sends')
      .select(
        'jobId, toNormalized, sentAt, claimedAt, status, maybeSent, reason',
      )
      .eq('userId', userId)
      .in('status', SETTLED)
      .gte('createdAt', since)
      .order('createdAt', { ascending: false })
      .limit(200),
    supabase
      .from('email_sends')
      .select(
        'jobId, toNormalized, sentAt, claimedAt, status, maybeSent, reason',
      )
      .eq('userId', userId)
      .eq('status', 'held')
      .eq('source', 'auto')
      .order('createdAt', { ascending: false })
      .limit(HELD_LIMIT),
  ]);
  if (heldSends.error)
    console.error('held email sends read failed', heldSends.error.code);
  if (sends.error) console.error('email sends read failed', sends.error.code);
  // Held rows have no age window; a role keeps its newest held row.
  const seenHeld = new Set<string>();
  const heldRows = (heldSends.data ?? []).filter(
    (h) => !seenHeld.has(h.jobId) && seenHeld.add(h.jobId),
  );
  const rows = [...(sends.data ?? []), ...heldRows];
  // The saved questions of the held roles, in one read as the user (RLS), never one per row.
  const heldJobs = [
    ...new Set(rows.filter((s) => s.status === 'held').map((s) => s.jobId)),
  ];
  const questions = heldJobs.length
    ? await supabase
        .from('email_questions')
        .select('postJobId, quote')
        .eq('userId', userId)
        .in('postJobId', heldJobs)
        .order('createdAt', { ascending: true })
        .limit(QUESTION_LIMIT)
    : null;
  if (questions?.error)
    console.error('email questions read failed', questions.error.code);
  const counted = rows
    .filter(
      (s) => s.status === 'sent' || (s.status === 'failed' && s.maybeSent),
    )
    .map((s) => ({
      toNormalized: s.toNormalized,
      sentAt: s.sentAt ?? s.claimedAt,
    }))
    .filter((s): s is { toNormalized: string; sentAt: string } => !!s.sentAt)
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt));
  return {
    gmail: status?.gmail.status ?? null,
    sendingOn: status ? status.sendingOn : null,
    // An engine older than everOn leaves it out: unknown, so the words say less.
    everOn: typeof status?.everOn === 'boolean' ? status.everOn : null,
    noResume: status?.noResume ?? [],
    sends: counted,
    settled: rows.map((s) => ({
      jobId: s.jobId,
      status: s.status,
      maybeSent: s.maybeSent,
      reason: s.reason,
    })),
    questions: (questions?.data ?? []).map((q) => ({
      jobId: q.postJobId,
      quote: q.quote,
    })),
  };
}
