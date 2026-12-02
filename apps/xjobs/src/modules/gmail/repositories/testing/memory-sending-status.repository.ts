import {
  type SendingStatusInputs,
  SendingStatusRepository,
} from '../sending-status.repository';

/** In-memory fake: set `byUser` per test; a user with no entry has no rows. */
export class MemorySendingStatusRepository extends SendingStatusRepository {
  readonly byUser = new Map<string, Partial<SendingStatusInputs>>();

  async read(userId: string): Promise<SendingStatusInputs> {
    const s = this.byUser.get(userId) ?? {};
    return {
      paused: s.paused ?? false,
      pausedReason: s.pausedReason ?? null,
      templates: s.templates ?? [],
      name: s.name ?? null,
      hasLinkedin: s.hasLinkedin ?? false,
      noResume: s.noResume ?? [],
      everOn: s.everOn ?? false,
    };
  }
}
