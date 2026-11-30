import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import { loadError } from '@/lib/setup/load';

/** One email the engine sent (or may have sent) for a job, as the Applications page shows it. */
export type EmailRecord = {
  source: 'auto' | 'hand';
  toAddress: string;
  /** Null for a maybe-sent row: it may not have gone out. */
  sentAt: string | null;
  claimedAt: string | null;
  subject: string | null;
  body: string | null;
  attachmentFilename: string | null;
  threadId: string | null;
  /** The connected Gmail address; null when it can't be read. */
  fromAddress: string | null;
  maybeSent: boolean;
};

/** The Gmail link to a sent thread, opened as the sending account. */
export const gmailThreadUrl = (fromAddress: string, threadId: string): string =>
  `https://mail.google.com/mail/?authuser=${encodeURIComponent(fromAddress)}#all/${threadId}`;

/**
 * The user's sent emails (and sends that may have gone out) by job, newest first so the
 * newest wins when a job has more than one. RLS limits the read to the user's own rows.
 */
export async function loadEmails(
  supabase: SupabaseClient<Database>,
  fromAddress: string | null,
): Promise<Map<string, EmailRecord>> {
  const r = await supabase
    .from('email_sends')
    .select(
      'jobId, source, status, toAddress, sentAt, claimedAt, subject, body, attachmentFilename, gmailThreadId, maybeSent',
    )
    .or('status.eq.sent,and(status.eq.failed,maybeSent.eq.true)')
    .order('claimedAt', { ascending: false, nullsFirst: false });
  if (r.error) throw loadError('email sends read', r.error);
  const out = new Map<string, EmailRecord>();
  for (const row of r.data ?? []) {
    if (out.has(row.jobId)) continue;
    out.set(row.jobId, {
      source: row.source === 'hand' ? 'hand' : 'auto',
      toAddress: row.toAddress,
      sentAt: row.sentAt,
      claimedAt: row.claimedAt,
      subject: row.subject,
      body: row.body,
      attachmentFilename: row.attachmentFilename,
      threadId: row.gmailThreadId,
      fromAddress,
      maybeSent: row.maybeSent,
    });
  }
  return out;
}
