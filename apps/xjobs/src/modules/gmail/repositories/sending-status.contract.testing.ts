import { expect, it } from 'vitest';
import type { SendingStatusRepository } from './sending-status.repository';

/** What a Postgres or memory implementation must do; each case seeds through `seed`. */
export interface SendingStatusSeed {
  /** The kill switch was ever on (email_runtime.firstOnAt set); the row is global. */
  everOn?: boolean;
  settings?: {
    paused: boolean;
    pausedReason: 'user' | null;
  };
  templates?: Array<{ subject: string; body: string; language?: string }>;
  name?: string | null;
  linkedin?: boolean;
  /** Extra LinkedIn contacts: [value, isPrimary, ageDays]; the primary-first rule reads them. */
  contacts?: Array<{ value: string; isPrimary: boolean; ageDays: number }>;
  /** Published profiles without a resume, with or without a pending email; and one with a resume. */
  profiles?: Array<{
    position: string;
    state: 'published' | 'draft';
    resume: boolean;
    pending: boolean;
  }>;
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
      noResume: [],
      everOn: false,
    });
  });

  it('reads whether sending was ever switched on', async () => {
    const on = await seed({ everOn: true });
    expect((await getRepo().read(on)).everOn).toBe(true);
    const never = await seed({ everOn: false });
    expect((await getRepo().read(never)).everOn).toBe(false);
  });

  it('reads settings, templates, name and a linkedin contact', async () => {
    const userId = await seed({
      settings: { paused: true, pausedReason: 'user' },
      templates: [{ subject: 'Hi {role}', body: 'Bye {name}' }],
      name: 'Sam',
      linkedin: true,
    });
    expect(await getRepo().read(userId)).toEqual({
      paused: true,
      pausedReason: 'user',
      templates: [{ subject: 'Hi {role}', body: 'Bye {name}' }],
      name: 'Sam',
      hasLinkedin: true,
      noResume: [],
      everOn: false,
    });
  });

  it('reads only the English templates', async () => {
    const userId = await seed({
      templates: [
        { subject: 'Hi {role}', body: 'Bye {name}' },
        { subject: 'Salut {role}', body: 'Lien: {linkedin}', language: 'fr' },
      ],
    });
    expect((await getRepo().read(userId)).templates).toEqual([
      { subject: 'Hi {role}', body: 'Bye {name}' },
    ]);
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

  it('reads the primary LinkedIn contact first, else the oldest', async () => {
    const blankPrimary = await seed({
      contacts: [
        { value: '   ', isPrimary: true, ageDays: 1 },
        { value: 'https://linkedin.com/in/old', isPrimary: false, ageDays: 9 },
      ],
    });
    expect((await getRepo().read(blankPrimary)).hasLinkedin).toBe(false);
    const blankOldest = await seed({
      contacts: [
        { value: '', isPrimary: false, ageDays: 9 },
        { value: 'https://linkedin.com/in/new', isPrimary: false, ageDays: 1 },
      ],
    });
    expect((await getRepo().read(blankOldest)).hasLinkedin).toBe(false);
    const primaryWins = await seed({
      contacts: [
        { value: ' ', isPrimary: false, ageDays: 9 },
        { value: 'https://linkedin.com/in/me', isPrimary: true, ageDays: 1 },
      ],
    });
    expect((await getRepo().read(primaryWins)).hasLinkedin).toBe(true);
  });

  it('lists published profiles without a resume that a pending email waits on', async () => {
    const userId = await seed({
      profiles: [
        {
          position: 'backend_engineer',
          state: 'published',
          resume: false,
          pending: true,
        },
        {
          position: 'frontend_engineer',
          state: 'published',
          resume: false,
          pending: false,
        },
        {
          position: 'fullstack_engineer',
          state: 'published',
          resume: true,
          pending: true,
        },
        {
          position: 'mobile_engineer',
          state: 'draft',
          resume: false,
          pending: true,
        },
      ],
    });
    const rows = (await getRepo().read(userId)).noResume;
    expect(rows).toHaveLength(1);
    expect(rows[0].profileId).toEqual(expect.any(String));
    expect(rows[0].label).toEqual(expect.any(String));
  });
}
