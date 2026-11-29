import type { SendingStatusView } from '@xjobs/engine-client';
import { engineClient } from '@/lib/engine/server';

/** The sending status for the banner. Never throws: anything but ok means no banner. */
export async function loadSendingStatus(): Promise<SendingStatusView | null> {
  try {
    const r = await (await engineClient()).sendingStatus();
    return r.kind === 'ok' ? r.data : null;
  } catch {
    return null;
  }
}
