import { randomUUID } from 'node:crypto';
import { sendingStatusContract } from './sending-status.contract.testing';
import { MemorySendingStatusRepository } from './testing/memory-sending-status.repository';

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
        noResume: (s.profiles ?? [])
          .filter((p) => p.state === 'published' && !p.resume && p.pending)
          .map((p) => ({ profileId: randomUUID(), label: p.position })),
        everOn: s.everOn ?? false,
      });
      return id;
    },
  );
});
