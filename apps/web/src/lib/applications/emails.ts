import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import { loadError } from '@/lib/setup/load';

/** One email the engine sent (or may have sent) for a job, as the Applications page shows it. */
export type EmailRecord = {
  jobId: string;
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
  /** What the post asks of applicants, saved when the email was drafted. */
  questions: EmailQuestion[];
};

/** One question or request the post makes; `required` is as the writer judged it. */
export type EmailQuestion = {
  quote: string;
  required: 'yes' | 'no' | 'unsure';
};

/** What the list row needs of a job's email: that one went, or may have. */
export type EmailMark = { maybeSent: boolean };

/** Sent, or failed and maybe sent: the rows the user may have to look up in Gmail. */
const SENT_OR_MAYBE = 'status.eq.sent,and(status.eq.failed,maybeSent.eq.true)';

/** A Gmail thread id is hex; anything else is never put in a link. */
export const isGmailThreadId = (id: string | null | undefined): id is string =>
  !!id && /^[0-9a-f]+$/i.test(id);

/** The Gmail link to a sent thread, opened as the sending account. */
export const gmailThreadUrl = (fromAddress: string, threadId: string): string =>
  `https://mail.google.com/mail/?authuser=${encodeURIComponent(fromAddress)}#all/${threadId}`;

/**
 * Which of `jobIds` have a sent email (or a send that may have gone out), for the list badges:
 * only jobId and maybeSent, newest first so the newest wins when a job has more than one (as in
 * `loadEmail`). RLS limits the read to the user's own rows.
 */
export async function loadEmailMarks(
  supabase: SupabaseClient<Database>,
  jobIds: string[],
): Promise<Map<string, EmailMark>> {
  const out = new Map<string, EmailMark>();
  if (jobIds.length === 0) return out;
  const r = await supabase
    .from('email_sends')
    .select('jobId, maybeSent')
    .in('jobId', jobIds)
    .or(SENT_OR_MAYBE)
    .order('claimedAt', { ascending: false, nullsFirst: false });
  if (r.error) throw loadError('email sends read', r.error);
  for (const row of r.data ?? [])
    if (!out.has(row.jobId)) out.set(row.jobId, { maybeSent: row.maybeSent });
  return out;
}

/**
 * The open job's newest sent (or maybe-sent) email in full; null when it has none. RLS limits
 * the read to the user's own rows.
 */
export async function loadEmail(
  supabase: SupabaseClient<Database>,
  jobId: string,
  fromAddress: string | null,
): Promise<EmailRecord | null> {
  const r = await supabase
    .from('email_sends')
    .select(
      'id, jobId, source, status, toAddress, sentAt, claimedAt, subject, body, attachmentFilename, gmailThreadId, maybeSent',
    )
    .eq('jobId', jobId)
    .or(SENT_OR_MAYBE)
    .order('claimedAt', { ascending: false, nullsFirst: false })
    .limit(1);
  if (r.error) throw loadError('email send read', r.error);
  const row = r.data?.[0];
  if (!row) return null;
  // The post's questions, read as the user (RLS) by this record's send id: email_questions.postJobId
  // is the POST's id, not the role's. A failed read leaves them out; the email still shows.
  const q = await supabase
    .from('email_questions')
    .select('quote, required')
    .eq('emailSendId', row.id)
    .order('createdAt', { ascending: true });
  if (q.error) console.error('email questions read failed', q.error.code);
  return {
    jobId: row.jobId,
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
    questions: (q.data ?? []).map((x) => ({
      quote: x.quote,
      required:
        x.required === 'yes' || x.required === 'no' ? x.required : 'unsure',
    })),
  };
}
