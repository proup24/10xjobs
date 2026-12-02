import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import {
  gmailNotice,
  gmailRefusal,
  loadSendingSettings,
  orderProfiles,
} from './sending';

const clientReading = (data: unknown) =>
  ({
    from: () => ({
      select: () => ({
        maybeSingle: () => Promise.resolve({ data, error: null }),
      }),
    }),
  }) as unknown as SupabaseClient<Database>;

describe('orderProfiles', () => {
  it('puts the stored order first, then the rest oldest first', () => {
    expect(orderProfiles(['a', 'b', 'c', 'd'], ['c', 'a'])).toEqual([
      'c',
      'a',
      'b',
      'd',
    ]);
  });

  it('drops stored ids that are gone, and repeats', () => {
    expect(orderProfiles(['a', 'b'], ['x', 'b', 'b'])).toEqual(['b', 'a']);
  });

  it('with no stored order keeps the given (oldest first) order', () => {
    expect(orderProfiles(['a', 'b'], [])).toEqual(['a', 'b']);
  });
});

describe('gmailRefusal', () => {
  it('keeps a known refusal and maps anything else to google_refused', () => {
    expect(gmailRefusal('send_not_granted')).toBe('send_not_granted');
    expect(gmailRefusal('something new')).toBe('google_refused');
  });
});

describe('gmailNotice', () => {
  it('has no notice for an unknown value', () => {
    expect(gmailNotice('javascript:alert(1)')).toBeNull();
    expect(gmailNotice(undefined)).toBeNull();
  });
});

describe('loadSendingSettings', () => {
  it('defaults to sending on with no pause date for a user with no row', async () => {
    expect(await loadSendingSettings(clientReading(null))).toMatchObject({
      paused: false,
      pausedAt: null,
    });
  });

  it('a burst reason from the database shows as a pause with its date', async () => {
    const s = await loadSendingSettings(
      clientReading({
        dailyCap: 50,
        paused: true,
        pausedReason: 'burst',
        pausedAt: '2026-12-02T14:04:43.000Z',
        profileOrder: null,
        otherLanguages: 'translate',
      }),
    );
    expect(s.paused).toBe(true);
    expect(s.pausedAt).toBe('2026-12-02T14:04:43.000Z');
    expect(s).not.toHaveProperty('pausedReason');
  });
});
