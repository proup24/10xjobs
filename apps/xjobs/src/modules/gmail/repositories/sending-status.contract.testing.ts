import { expect, it } from 'vitest';
import type { SendingStatusRepository } from './sending-status.repository';

/** What a Postgres or memory implementation must do; each case seeds through `seed`. */
export interface SendingStatusSeed {
  settings?: { paused: boolean; pausedReason: 'user' | 'burst' | null };
  templates?: Array<{ subject: string; body: string }>;
  name?: string | null;
  linkedin?: boolean;
}

export function sendingStatusContract(
  getRepo: () => SendingStatusRepository,
  seed: (s: SendingStatusSeed) => Promise<string>,
): void {
  it('reads defaults for a user with no rows', async () => {
    const userId = await seed({});
    expect(await getRepo().read(userId)).toEqual({
      paused: false,
      pausedReason: null,
      templates: [],
      name: null,
      hasLinkedin: false,
    });
  });

  it('reads settings, templates, name and a linkedin contact', async () => {
    const userId = await seed({
      settings: { paused: true, pausedReason: 'burst' },
      templates: [{ subject: 'Hi {role}', body: 'Bye {name}' }],
      name: 'Sam',
      linkedin: true,
    });
    expect(await getRepo().read(userId)).toEqual({
      paused: true,
      pausedReason: 'burst',
      templates: [{ subject: 'Hi {role}', body: 'Bye {name}' }],
      name: 'Sam',
      hasLinkedin: true,
    });
  });

  it("does not read another user's rows", async () => {
    await seed({
      settings: { paused: true, pausedReason: 'user' },
      name: 'Other',
      linkedin: true,
    });
    const userId = await seed({});
    expect(await getRepo().read(userId)).toMatchObject({
      paused: false,
      name: null,
      hasLinkedin: false,
    });
  });
}
