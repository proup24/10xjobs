import { normalizeAddress } from '@xjobs/email';
import { shortDate } from '@/lib/matches/freshness';

/** What the page knows about sending, loaded once per page (never per row). */
export type EmailReasonContext = {
  /** The user's Gmail connection; null when the status could not be read. */
  gmail?: 'none' | 'connected' | 'expired' | 'revoked' | null;
  /** The engine's kill switch; null when unknown. */
  sendingOn?: boolean | null;
  /** The date of the user's matching sent email (`same_role`), already formatted. */
  sentOn?: string;
  /** The label of the role's first-ranked profile (`no_resume`). */
  profileLabel?: string;
};

/**
 * The codes `email_block_is_hold` (the post_email_block migration) answers true for: a role with
 * one of them is Email pending and may still go. A test keeps this list in step with the SQL.
 */
export const EMAIL_HOLD_CODES: readonly string[] = [
  'sending_off',
  'paused',
  'burst',
  'no_gmail',
  'no_resume',
  'missing_name',
  'missing_linkedin',
  'address_today',
  'address_week',
  'daily_cap',
  'group_pending',
];

export const isEmailHold = (code: string | null | undefined): boolean =>
  code != null && EMAIL_HOLD_CODES.includes(code);

const FIXED: Record<string, string> = {
  too_old: 'Too old to email',
  address_today: 'Address already emailed today',
  address_week: 'Address emailed 5 times this week',
  daily_cap: 'Daily email limit reached',
  sending_off: 'Sending is off for everyone',
  paused: 'Sending paused',
  burst: 'Sending paused itself',
  no_gmail: 'Gmail disconnected',
  missing_name: 'Add your name',
  missing_linkedin: 'Add your LinkedIn link',
  blocked_author: 'Author blocked',
  blocked_address: 'Address blocked',
  post_emailed: 'Another role of this post was emailed',
  webhook_sent: 'Sent to your webhook',
  old_extraction: 'Read by an older version; not emailed',
  group_pending: 'Another post of this listing is being emailed',
};

/**
 * Why a post role is not emailed, as words, from a `post_email_block` code. Null when the page
 * already says why (not_sure, not_qualified, no_email, rescued, group_decided, email_settled)
 * and for any code this does not know: a raw code is never shown.
 */
export function emailReasonText(
  code: string,
  ctx: EmailReasonContext = {},
): string | null {
  switch (code) {
    case 'not_switched_on':
      if (ctx.gmail === 'connected')
        return ctx.sendingOn === false
          ? 'Sending is off for everyone'
          : ctx.sendingOn === true
            ? 'Seen before sending was switched on'
            : null;
      return ctx.gmail ? 'Not emailing yet: connect Gmail' : null;
    case 'same_role':
      return ctx.sentOn
        ? `Same role emailed to this address on ${ctx.sentOn}`
        : 'Same role emailed to this address recently';
    case 'no_resume':
      return ctx.profileLabel
        ? `${ctx.profileLabel} has no resume`
        : 'A profile has no resume';
    default:
      return Object.hasOwn(FIXED, code) ? FIXED[code] : null;
  }
}

/** The reason words under the Email pending badge: "Waiting: ..." for a hold code, else null. */
export function waitingText(
  code: string | null | undefined,
  ctx: EmailReasonContext,
): string | null {
  if (!isEmailHold(code)) return null;
  const t = emailReasonText(code as string, ctx);
  return t ? `Waiting: ${t}` : null;
}

/** The page-wide sending facts the posts page loads once. */
export type EmailEnv = {
  gmail: EmailReasonContext['gmail'];
  sendingOn: boolean | null;
  noResume: { profileId: string; label: string }[];
  /** The user's counted sends of the last week (sent, or failed and maybe sent), newest first. */
  sends: { toNormalized: string; sentAt: string }[];
};

export const NO_EMAIL_ENV: EmailEnv = {
  gmail: null,
  sendingOn: null,
  noResume: [],
  sends: [],
};

/**
 * The context for one role: `profileIds` are its profiles, first-ranked first; `address` is the
 * role's email when the caller knows it (the detail). Without it no date is
 * shown: a row cannot tell which send blocked it.
 */
export function emailContextFor(
  env: EmailEnv,
  o: {
    profileIds: string[];
    profileLabels: Record<string, string>;
    address?: string | null;
  },
): EmailReasonContext {
  const first = o.profileIds[0];
  const held = env.noResume.find((n) => n.profileId === first);
  const profileLabel =
    (first ? o.profileLabels[first] : undefined) ??
    held?.label ??
    env.noResume[0]?.label;
  const to = o.address ? normalizeAddress(o.address) : null;
  // The sends are newest first: the first to this address is the most recent.
  const send = to ? env.sends.find((s) => s.toNormalized === to) : undefined;
  return {
    gmail: env.gmail,
    sendingOn: env.sendingOn,
    profileLabel,
    sentOn: send ? shortDate(new Date(send.sentAt)) : undefined,
  };
}
