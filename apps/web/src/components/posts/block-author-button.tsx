'use client';

import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  blockAuthorAction,
  unblockAuthorAction,
} from '@/app/(app)/preferences/actions';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { SaveResult } from '@/lib/setup/save-result';

/**
 * A block moves the author's posts (the engine, later): read the posts lists, counts
 * and details again.
 */
const invalidatePosts = (qc: QueryClient) =>
  qc.invalidateQueries({
    predicate: ({ queryKey: k }) =>
      (k[0] === 'list' || k[0] === 'counts' || k[0] === 'job') &&
      k[1] === 'posts',
  });

/** A block also dismisses the user's undecided matches from that author: the Applications lists. */
const invalidateApplications = (qc: QueryClient) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: ['apps'] }),
    qc.invalidateQueries({ queryKey: ['appCounts'] }),
  ]);

const failed = (result?: SaveResult) =>
  toast.error(
    result?.status === 'invalid' && result.errors._form
      ? result.errors._form
      : "Couldn't save. Try again.",
  );

/** Blocks a post's author or sharer after a confirmation; their posts move to Disqualified. */
export function BlockAuthorButton({
  authorKey,
  name,
  profileUrl,
}: {
  authorKey: string;
  /** The author's name; null when the post names none (the button says "LinkedIn member"). */
  name: string | null;
  profileUrl: string | null;
}) {
  const qc = useQueryClient();
  const shown = name ?? 'LinkedIn member';
  return (
    <ConfirmDialog
      title={`Block ${shown}?`}
      description="Their posts are marked Not for me now and are never emailed. They move to Disqualified later, which can take an hour."
      confirmLabel="Block"
      onConfirm={async () => {
        let result: SaveResult;
        try {
          result = await blockAuthorAction({
            authorKey,
            ...(name ? { name } : {}),
            ...(profileUrl ? { profileUrl } : {}),
          });
        } catch {
          failed();
          return;
        }
        if (result.status === 'saved') {
          toast.success(`Blocked ${shown}`);
          void invalidatePosts(qc);
          void invalidateApplications(qc);
        } else failed(result);
      }}
      trigger={
        <Button variant="outline" size="sm" aria-label={`Block ${shown}`}>
          Block
        </Button>
      }
    />
  );
}

/** Unblocks an author whose post was disqualified for being blocked. */
export function UnblockAuthorButton({
  authorKey,
  name,
}: {
  authorKey: string;
  name: string;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function unblock() {
    setBusy(true);
    try {
      const result = await unblockAuthorAction(authorKey);
      if (result.status === 'saved') void invalidatePosts(qc);
      else failed(result);
    } catch {
      failed();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="outline" loading={busy} onClick={() => void unblock()}>
      {`Unblock ${name}`}
    </Button>
  );
}
