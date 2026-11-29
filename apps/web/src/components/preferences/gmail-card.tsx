'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { GmailStatusView } from '@xjobs/engine-client';
import {
  connectGmail,
  disconnectGmail,
} from '@/app/(app)/preferences/sending/actions';
import { notifySaveFailed } from '@/components/setup/step-frame';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { formatDay } from '@/lib/dates';
import { gmailNotice } from '@/lib/preferences/sending';
import { cn } from '@/lib/utils';

const SEND_ONLY = '10xjobs can only send email from your Gmail, never read it.';
const UNAVAILABLE = 'The engine is unavailable. Try again shortly.';

/** The status line for a Gmail connection. */
export function gmailStatusLine(g: GmailStatusView): string {
  const who = g.address;
  switch (g.status) {
    case 'connected':
      return g.expiresAt
        ? `Connected as ${who}, connection expires on ${formatDay(g.expiresAt)}.`
        : `Connected as ${who}.`;
    case 'expired':
      return who
        ? `Your Gmail connection (${who}) expired.`
        : 'Your Gmail connection expired.';
    case 'revoked':
      return who
        ? `Gmail access for ${who} was removed.`
        : 'Gmail access was removed.';
    default:
      return 'Gmail is not connected.';
  }
}

/** The `?gmail=` result after a connect, as a one-line notice; nothing for an unknown value. */
export function GmailNotice({ value }: { value: string | undefined }) {
  const notice = gmailNotice(value);
  if (!notice) return null;
  return (
    <p
      role="status"
      className={cn(
        'text-sm',
        notice.tone === 'success' ? 'text-success' : 'text-destructive',
      )}
    >
      {notice.text}
    </p>
  );
}

/**
 * The Gmail connection: Connect when there is none, otherwise its status with Reconnect
 * and Disconnect. Connect and Reconnect go to Google through the engine's consent link;
 * `gmail` is null when the engine couldn't be read.
 */
export function GmailCard({ gmail }: { gmail: GmailStatusView | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState<'connect' | 'disconnect' | null>(null);

  async function disconnect() {
    setBusy('disconnect');
    try {
      const r = await disconnectGmail();
      if (r.status === 'saved') router.refresh();
      else notifySaveFailed();
    } catch {
      notifySaveFailed();
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        {gmail === null ? (
          <p className="text-muted-foreground">{UNAVAILABLE}</p>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <p className="break-words">{gmailStatusLine(gmail)}</p>
              <p className="text-muted-foreground">{SEND_ONLY}</p>
            </div>
            <form
              action={connectGmail}
              onSubmit={() => setBusy('connect')}
              className="flex flex-wrap gap-2"
            >
              <Button
                type="submit"
                variant={gmail.status === 'connected' ? 'outline' : 'default'}
                loading={busy === 'connect'}
              >
                {gmail.status === 'none' ? 'Connect Gmail' : 'Reconnect'}
              </Button>
              {gmail.status !== 'none' && (
                <Button
                  type="button"
                  variant="outline"
                  loading={busy === 'disconnect'}
                  onClick={() => void disconnect()}
                >
                  Disconnect
                </Button>
              )}
            </form>
          </>
        )}
      </CardContent>
    </Card>
  );
}
