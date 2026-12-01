import { randomUUID } from 'node:crypto';
import {
  sendingStatusContract,
  type SendingStatusSeed,
} from './sending-status.contract.testing';
import { MemorySendingStatusRepository } from './testing/memory-sending-status.repository';

function counted(
  s: SendingStatusSeed,
  inWindow: (ageHours: number) => boolean,
): number {
  return (s.sends ?? []).filter(
    (e) =>
      (e.status === 'sent' || (e.status === 'failed' && e.maybeSent)) &&
      inWindow(e.ageHours),
  ).length;
}

describe('memory sending status repository', () => {
  const repo = new MemorySendingStatusRepository();
  sendingStatusContract(
    () => repo,
    async (s) => {
      const id = randomUUID();
      repo.byUser.set(id, {
        paused: s.settings?.paused,
        pausedReason: s.settings?.pausedReason,
        templates: s.templates
          ?.filter((t) => (t.language ?? 'en') === 'en')
          .map(({ subject, body }) => ({ subject, body })),
        name: s.name,
        hasLinkedin: s.contacts
          ? ([...s.contacts]
              .sort(
                (a, b) =>
                  Number(b.isPrimary) - Number(a.isPrimary) ||
                  b.ageDays - a.ageDays,
              )[0]
              ?.value.trim() ?? '') !== ''
          : s.linkedin,
        sends: {
          last24h: counted(
            s,
            (h) => h < Math.min(24, s.settings?.resumedHoursAgo ?? 24),
          ),
          prior7d: counted(s, (h) => h >= 24 && h < 24 * 8),
        },
        noResume: (s.profiles ?? [])
          .filter((p) => p.state === 'published' && !p.resume && p.pending)
          .map((p) => ({ profileId: randomUUID(), label: p.position })),
        everOn: s.everOn ?? false,
      });
      return id;
    },
  );
});
