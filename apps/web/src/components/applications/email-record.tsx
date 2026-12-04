'use client';

import { Suspense, use, useState } from 'react';
import { toast } from 'sonner';
import { blockAddress } from '@/app/(app)/preferences/sending/actions';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  gmailThreadUrl,
  isGmailThreadId,
  type EmailRecord,
} from '@/lib/applications/emails';
import { timeAgo } from '@/lib/matches/freshness';

const BLOCK_FAILED = "Couldn't block this address. Try again.";

/** The "Open in Gmail" link, opened as the account the page's promise names; none without one. */
function GmailLink({
  threadId,
  gmailFrom,
}: {
  threadId: string;
  gmailFrom: Promise<string | null>;
}) {
  const fromAddress = use(gmailFrom);
  if (!fromAddress) return null;
  return (
    <a
      href={gmailThreadUrl(fromAddress, threadId)}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonVariants({ variant: 'outline' })}
    >
      Open in Gmail
    </a>
  );
}

/**
 * The email sent for an application: who it went to, when, what it said, and a way to stop.
 * The Gmail link waits on its own for `gmailFrom` (the connected address, still being read);
 * without it, the email's own `fromAddress` is used.
 */
export function EmailRecordSection({
  email,
  blocked: alreadyBlocked,
  now,
  gmailFrom,
}: {
  email: EmailRecord;
  /** True when the address is already on the user's blocked list. */
  blocked: boolean;
  now: Date;
  /** The connected Gmail address as the server's promise; null in it when it can't be read. */
  gmailFrom?: Promise<string | null>;
}) {
  const [blocked, setBlocked] = useState(alreadyBlocked);
  const [pending, setPending] = useState(false);
  const stamp = email.maybeSent ? email.claimedAt : email.sentAt;

  const block = async () => {
    setPending(true);
    try {
      const result = await blockAddress(email.toAddress);
      if (result.status === 'saved') setBlocked(true);
      else
        toast.error(
          result.status === 'invalid' && result.errors._form
            ? result.errors._form
            : BLOCK_FAILED,
        );
    } catch {
      toast.error(BLOCK_FAILED);
    } finally {
      setPending(false);
    }
  };

  return (
    <section aria-label="Email" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-title-5">
          {email.maybeSent
            ? 'May have been sent, check Gmail'
            : email.source === 'hand'
              ? 'Sent by hand'
              : 'Emailed'}
        </h3>
        {blocked && <Badge variant="secondary">Blocked</Badge>}
      </div>
      <dl className="flex flex-col gap-2">
        <div className="flex flex-col">
          <dt className="text-muted-foreground">To</dt>
          <dd className="break-words">{email.toAddress}</dd>
        </div>
        {stamp && (
          <div className="flex flex-col">
            <dt className="text-muted-foreground">
              {email.maybeSent ? 'Claimed' : 'Sent'}
            </dt>
            <dd>
              <time dateTime={stamp} title={new Date(stamp).toUTCString()}>
                {timeAgo(new Date(stamp), now)}
              </time>
            </dd>
          </div>
        )}
        {email.subject && (
          <div className="flex flex-col">
            <dt className="text-muted-foreground">Subject</dt>
            <dd className="break-words">{email.subject}</dd>
          </div>
        )}
        {email.attachmentFilename && (
          <div className="flex flex-col">
            <dt className="text-muted-foreground">Attachment</dt>
            <dd className="break-words">{email.attachmentFilename}</dd>
          </div>
        )}
        {email.body && (
          <div className="flex flex-col">
            <dt className="text-muted-foreground">Message</dt>
            <dd className="break-words whitespace-pre-wrap">{email.body}</dd>
          </div>
        )}
      </dl>
      {email.questions.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="text-muted-foreground">Questions in the post</h4>
          <ul className="flex flex-col gap-1">
            {email.questions.map((q, i) => (
              <li key={i} className="break-words">
                {q.quote}
                {q.required === 'yes' && (
                  <Badge variant="secondary" className="ml-2">
                    required
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {isGmailThreadId(email.threadId) && (
          <Suspense fallback={null}>
            <GmailLink
              threadId={email.threadId}
              gmailFrom={gmailFrom ?? Promise.resolve(email.fromAddress)}
            />
          </Suspense>
        )}
        {!blocked && (
          <Button variant="outline" loading={pending} onClick={block}>
            Never email this address
          </Button>
        )}
      </div>
    </section>
  );
}
