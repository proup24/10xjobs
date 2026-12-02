import type { SendingStatusView } from '@xjobs/engine-client';
import { describe, expect, it } from 'vitest';
import { bannerFor } from './banner';

const now = new Date('2026-12-01T12:00:00.000Z');
const view = (over: Partial<SendingStatusView> = {}): SendingStatusView => ({
  gmail: {
    status: 'connected',
    address: 'me@example.com',
    connectedAt: '2026-11-30T12:00:00.000Z',
    expiresAt: '2026-12-07T12:00:00.000Z',
  },
  paused: false,
  pausedReason: null,
  missing: [],
  sendingOn: true,
  everOn: true,
  burst: null,
  noResume: [],
  ...over,
});
const gmail = (
  status: SendingStatusView['gmail']['status'],
  expiresAt: string | null = null,
) => ({ ...view().gmail, status, expiresAt });

describe('bannerFor', () => {
  it('shows nothing when all is well', () => {
    expect(bannerFor(view(), now)).toBeNull();
  });
  it('shows nothing when Gmail is not connected', () => {
    expect(bannerFor(view({ gmail: gmail('none') }), now)).toBeNull();
  });
  it('shows nothing for a user without Gmail, even when paused or missing data', () => {
    const none = gmail('none');
    expect(
      bannerFor(
        view({ gmail: none, paused: true, pausedReason: 'burst' }),
        now,
      ),
    ).toBeNull();
    expect(
      bannerFor(view({ gmail: none, paused: true, pausedReason: 'user' }), now),
    ).toBeNull();
    expect(bannerFor(view({ gmail: none, missing: ['name'] }), now)).toBeNull();
    expect(
      bannerFor(view({ gmail: none, missing: ['linkedin'] }), now),
    ).toBeNull();
  });
  it('revoked', () => {
    expect(bannerFor(view({ gmail: gmail('revoked') }), now)).toEqual({
      text: 'Gmail disconnected.',
      href: '/preferences/sending',
      action: 'Reconnect',
    });
  });
  it('expired', () => {
    expect(bannerFor(view({ gmail: gmail('expired') }), now)).toEqual({
      text: 'Your Gmail connection expired.',
      href: '/preferences/sending',
      action: 'Reconnect',
    });
  });
  it('expiring within 2 days names the weekday and date', () => {
    expect(
      bannerFor(
        view({ gmail: gmail('connected', '2026-12-04T00:00:00.000Z') }),
        new Date('2026-12-02T00:00:00.000Z'),
      ),
    ).toEqual({
      text: 'Your Gmail connection expires on Friday, 4 Dec 2026.',
      href: '/preferences/sending',
      action: 'Reconnect',
    });
  });
  it('shows at exactly 2 days, not at 2 days and 1 minute', () => {
    const at = (iso: string) =>
      bannerFor(view({ gmail: gmail('connected', iso) }), now);
    expect(at('2026-12-03T12:00:00.000Z')).not.toBeNull();
    expect(at('2026-12-03T12:01:00.000Z')).toBeNull();
  });
  const pauseLine = {
    text: 'Sending is paused.',
    href: '/preferences/sending',
    action: 'Resume',
  };
  it('a user pause reads Sending is paused with Resume', () => {
    expect(
      bannerFor(view({ paused: true, pausedReason: 'user' }), now),
    ).toEqual(pauseLine);
  });
  it('a burst reason reads as a pause', () => {
    expect(
      bannerFor(view({ paused: true, pausedReason: 'burst' }), now),
    ).toEqual(pauseLine);
  });
  it('on the Sending page a paused user gets no banner', () => {
    expect(
      bannerFor(
        view({ paused: true, pausedReason: 'user' }),
        now,
        {},
        {
          onSendingPage: true,
        },
      ),
    ).toBeNull();
  });
  it('on the Sending page an expiring Gmail still shows', () => {
    expect(
      bannerFor(
        view({
          paused: true,
          pausedReason: 'user',
          gmail: gmail('connected', '2026-12-03T12:00:00.000Z'),
        }),
        now,
        {},
        { onSendingPage: true },
      )?.text,
    ).toBe('Your Gmail connection expires on Thursday, 3 Dec 2026.');
  });
  it('on the Sending page a paused user with no name gets the name line', () => {
    expect(
      bannerFor(
        view({ paused: true, pausedReason: 'user', missing: ['name'] }),
        now,
        {},
        { onSendingPage: true },
      )?.text,
    ).toBe('Add your name so emails can be signed.');
  });
  it('on another page a paused user gets the banner', () => {
    expect(
      bannerFor(
        view({ paused: true, pausedReason: 'user' }),
        now,
        {},
        {
          onSendingPage: false,
        },
      ),
    ).toEqual(pauseLine);
  });
  it('sending off for everyone has no action', () => {
    expect(bannerFor(view({ sendingOn: false }), now)).toEqual({
      text: 'Sending is off for everyone.',
    });
  });
  it('sending off still gives way to a Gmail problem, and beats a pause', () => {
    expect(
      bannerFor(view({ sendingOn: false, gmail: gmail('revoked') }), now)?.text,
    ).toBe('Gmail disconnected.');
    expect(
      bannerFor(
        view({ sendingOn: false, paused: true, pausedReason: 'user' }),
        now,
      )?.text,
    ).toBe('Sending is off for everyone.');
  });
  it('sending off shows nothing without Gmail', () => {
    expect(
      bannerFor(view({ sendingOn: false, gmail: gmail('none') }), now),
    ).toBeNull();
  });
  it('no resume names the profile and links to its resume', () => {
    expect(
      bannerFor(
        view({ noResume: [{ profileId: 'p1', label: 'Engine label' }] }),
        now,
        { p1: 'Backend engineer' },
      ),
    ).toEqual({
      text: 'Backend engineer has no resume.',
      href: '/preferences/profiles/p1/resume',
      action: 'Add resume',
    });
  });
  it('no resume falls back to the engine label', () => {
    expect(
      bannerFor(
        view({ noResume: [{ profileId: 'p1', label: 'Backend engineer' }] }),
        now,
      )?.text,
    ).toBe('Backend engineer has no resume.');
  });
  it('several profiles without a resume: names the first, counts the rest', () => {
    expect(
      bannerFor(
        view({
          noResume: [
            { profileId: 'p1', label: 'Backend engineer' },
            { profileId: 'p2', label: 'Data engineer' },
          ],
        }),
        now,
      ),
    ).toEqual({
      text: 'Backend engineer and 1 more profile have no resume.',
      href: '/preferences/profiles/p1/resume',
      action: 'Add resume',
    });
    expect(
      bannerFor(
        view({
          noResume: [
            { profileId: 'p1', label: 'A' },
            { profileId: 'p2', label: 'B' },
            { profileId: 'p3', label: 'C' },
          ],
        }),
        now,
      )?.text,
    ).toBe('A and 2 more profiles have no resume.');
  });
  it('no resume comes after a user pause and before missing name', () => {
    const noResume = [{ profileId: 'p1', label: 'A' }];
    expect(
      bannerFor(view({ noResume, paused: true, pausedReason: 'user' }), now)
        ?.text,
    ).toBe('Sending is paused.');
    expect(bannerFor(view({ noResume, missing: ['name'] }), now)?.text).toBe(
      'A has no resume.',
    );
  });
  it('user pause', () => {
    expect(
      bannerFor(view({ paused: true, pausedReason: 'user' }), now),
    ).toEqual({
      text: 'Sending is paused.',
      href: '/preferences/sending',
      action: 'Resume',
    });
  });
  it('missing name, then linkedin; name wins when both', () => {
    expect(bannerFor(view({ missing: ['name'] }), now)).toEqual({
      text: 'Add your name so emails can be signed.',
      href: '/preferences/contacts',
      action: 'Add',
    });
    expect(bannerFor(view({ missing: ['linkedin'] }), now)).toEqual({
      text: 'Add your LinkedIn link for your email template.',
      href: '/preferences/contacts',
      action: 'Add',
    });
    expect(bannerFor(view({ missing: ['linkedin', 'name'] }), now)?.text).toBe(
      'Add your name so emails can be signed.',
    );
  });
  it('orders: revoked beats paused beats missing', () => {
    expect(
      bannerFor(
        view({
          gmail: gmail('revoked'),
          paused: true,
          pausedReason: 'burst',
          missing: ['name'],
        }),
        now,
      )?.text,
    ).toBe('Gmail disconnected.');
    expect(
      bannerFor(
        view({ paused: true, pausedReason: 'user', missing: ['name'] }),
        now,
      )?.text,
    ).toBe('Sending is paused.');
  });
});
