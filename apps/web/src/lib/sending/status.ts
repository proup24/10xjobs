import { cache } from 'react';
import type { SendingStatusView } from '@xjobs/engine-client';
import { engineClient } from '@/lib/engine/server';

/**
 * The sending status for the banner and the posts page's reason words. Never throws: anything
 * but ok means no banner. Cached per request, so the layout and the page share one engine call.
 */
export const loadSendingStatus = cache(
  async (): Promise<SendingStatusView | null> => {
    try {
      const r = await (await engineClient()).sendingStatus();
      return r.kind === 'ok' ? r.data : null;
    } catch {
      return null;
    }
  },
);
