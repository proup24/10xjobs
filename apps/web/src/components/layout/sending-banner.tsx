'use client';

import type { SendingStatusView } from '@xjobs/engine-client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { use } from 'react';
import { Button } from '@/components/ui/button';
import { bannerFor } from '@/lib/sending/banner';

/** Shown when the user's setup would stop sending; nothing while the engine is asked or when it can't answer. */
export function SendingBanner({
  sending,
  labels,
}: {
  sending: Promise<SendingStatusView | null>;
  /** The web's profile labels by id; the engine's label is the fallback. */
  labels?: Promise<Record<string, string>>;
}) {
  const onSendingPage = usePathname() === '/preferences/sending';
  const status = use(sending);
  const names = labels ? use(labels) : undefined;
  const banner =
    status && bannerFor(status, new Date(), names, { onSendingPage });
  if (!banner) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-muted px-4 py-2 text-sm text-foreground"
    >
      <span>{banner.text}</span>
      {banner.href && banner.action && (
        <Button
          variant="outline"
          size="sm"
          render={<Link href={banner.href} />}
        >
          {banner.action}
        </Button>
      )}
    </div>
  );
}
