import type { SendingStatusView } from '@xjobs/engine-client';
import { formatWeekdayDay } from '@/lib/dates';

/** The text, and the link that fixes it when the user can fix it (sending off for everyone has none). */
export type SendingBannerContent = {
  text: string;
  href?: string;
  action?: string;
};

const SENDING = '/preferences/sending';
const CONTACTS = '/preferences/contacts';
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * What the app-wide banner says, or null when nothing would stop sending. First match wins.
 * A user who never connected Gmail (`none`) is not sending, so they get no banner at all.
 * `labels` are the web's own profile labels by id; the engine's label is the fallback.
 */
export function bannerFor(
  s: SendingStatusView,
  now: Date,
  labels: Record<string, string> = {},
): SendingBannerContent | null {
  if (s.gmail.status === 'none') return null;
  const reconnect = (text: string) => ({
    text,
    href: SENDING,
    action: 'Reconnect',
  });
  if (s.gmail.status === 'revoked') return reconnect('Gmail disconnected.');
  if (s.gmail.status === 'expired')
    return reconnect('Your Gmail connection expired.');
  if (s.gmail.status === 'connected' && s.gmail.expiresAt) {
    const left = new Date(s.gmail.expiresAt).getTime() - now.getTime();
    if (left <= TWO_DAYS_MS)
      return reconnect(
        `Your Gmail connection expires on ${formatWeekdayDay(s.gmail.expiresAt)}.`,
      );
  }
  if (!s.sendingOn) return { text: 'Sending is off for everyone.' };
  if (s.paused && s.pausedReason === 'burst')
    return {
      text: s.burst
        ? `Sending paused itself: ${s.burst.last24h} emails today against a usual ${s.burst.usualDaily}. Check Applications, then resume.`
        : 'Sending paused itself after an unusual number of emails. Check Applications, then resume.',
      href: SENDING,
      action: 'Resume',
    };
  if (s.paused && s.pausedReason === 'user')
    return { text: 'Sending is paused.', href: SENDING, action: 'Resume' };
  const [first, ...rest] = s.noResume;
  if (first) {
    const name = labels[first.profileId] ?? first.label;
    return {
      text: rest.length
        ? `${name} and ${rest.length} more ${rest.length === 1 ? 'profile have' : 'profiles have'} no resume.`
        : `${name} has no resume.`,
      href: `/preferences/profiles/${first.profileId}/resume`,
      action: 'Add resume',
    };
  }
  if (s.missing.includes('name'))
    return {
      text: 'Add your name so emails can be signed.',
      href: CONTACTS,
      action: 'Add',
    };
  if (s.missing.includes('linkedin'))
    return {
      text: 'Add your LinkedIn link for your email template.',
      href: CONTACTS,
      action: 'Add',
    };
  return null;
}
