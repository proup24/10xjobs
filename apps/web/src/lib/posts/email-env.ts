import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import type { EmailEnv } from '@/lib/posts/email-reason';
import { loadSendingStatus } from '@/lib/sending/status';

type Client = SupabaseClient<Database>;

const WEEK_MS = 7 * 24 * 3600_000;

/**
 * What the page needs to word why a post is not emailed, loaded once: Gmail and the kill switch
 * from the engine (null when it cannot be read), and the user's counted sends of the last week
 * (sent, or failed and maybe sent) from `email_sends`, newest first. A failed read of either
 * leaves that part empty: the reason words then say less, never wrong things.
 */
export async function loadEmailEnv(
  supabase: Client,
  userId: string,
  now: Date,
): Promise<EmailEnv> {
  const since = new Date(now.getTime() - WEEK_MS).toISOString();
  const [status, sends] = await Promise.all([
    loadSendingStatus(),
    supabase
      .from('email_sends')
      .select('toNormalized, sentAt, claimedAt, status, maybeSent')
      .eq('userId', userId)
      .or('status.eq.sent,and(status.eq.failed,maybeSent.eq.true)')
      .gte('createdAt', since)
      .limit(200),
  ]);
  if (sends.error) console.error('email sends read failed', sends.error.code);
  const counted = (sends.data ?? [])
    .map((s) => ({
      toNormalized: s.toNormalized,
      sentAt: s.sentAt ?? s.claimedAt,
    }))
    .filter((s): s is { toNormalized: string; sentAt: string } => !!s.sentAt)
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt));
  return {
    gmail: status?.gmail.status ?? null,
    sendingOn: status ? status.sendingOn : null,
    noResume: status?.noResume ?? [],
    sends: counted,
  };
}
