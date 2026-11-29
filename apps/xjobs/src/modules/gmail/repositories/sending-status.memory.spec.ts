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
        templates: s.templates,
        name: s.name,
        hasLinkedin: s.linkedin,
      });
      return id;
    },
  );
});
