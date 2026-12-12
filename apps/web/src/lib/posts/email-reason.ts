import { normalizeAddress } from '@xjobs/email';
import { z } from 'zod';
import { sendFit, type SendFit } from '@xjobs/database/matches';
import { shortDate } from '@/lib/matches/freshness';
import { appViewHref } from '@/lib/applications/view-state';
import { postsViewStateHref, type PostsViewState } from './view-state';

/** What the page knows about sending, loaded once per page (never per row). */
export type EmailReasonContext = {
  /** The user's Gmail connection; null when the status could not be read. */
  gmail?: 'none' | 'connected' | 'expired' | 'revoked' | null;
  /** The engine's kill switch; null when unknown. */
  sendingOn?: boolean | null;
  /** The kill switch was ever on (`not_switched_on`); null when unknown. */
  everOn?: boolean | null;
  /** The date of the user's matching sent email (`same_role`), already formatted. */
  sentOn?: string;
  /** The label of the first of the role's profiles without a resume (`no_resume`). */
  profileLabel?: string;
  /** The role's own settled send (`email_settled`), when the page read it. */
  settled?: { status: string; maybeSent: boolean; reason?: string | null };
  /** The quotes of the post's saved questions (a held email), newest first. */
  questions?: string[];
  /** The same quotes uncut, for a tooltip. */
  questionTitles?: string[];
  /** How many more saved questions there are than `questions` shows. */
  questionsMore?: number;
};

/** The most quotes a row shows, and the longest one (the UI also truncates). */
export const MAX_QUOTES = 3;
const MAX_QUOTE_CHARS = 160;
const cutQuote = (q: string): string =>
  q.length > MAX_QUOTE_CHARS ? `${q.slice(0, MAX_QUOTE_CHARS)}…` : q;

const HELD_REASONS: Record<string, string> = {
  needs_answers: 'Email held: the post asks a question to answer first',
  check_failed: 'Email held: the written email failed a check',
  wrong_language: 'Email held: the email came out in the wrong language',
  translation_failed: "Email held: your template couldn't be translated",
  draft_failed: "Email held: the email couldn't be written",
  no_mail_server: "Email held: the address's domain has no mail server",
};

/**
 * The codes `email_block_is_hold` (latest in the drop_burst_guard migration) answers true for: a
 * role with one of them is Email pending and may still go. A test keeps this list in step with
 * the SQL.
 */
export const EMAIL_HOLD_CODES: readonly string[] = [
  'sending_off',
  'paused',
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
  no_gmail: 'Gmail disconnected',
  missing_name: 'Add your name',
  missing_linkedin: 'Add your LinkedIn link',
  blocked_author: 'Author blocked',
  blocked_address: 'Address blocked',
  covered: 'Already emailed about this ad',
  webhook_sent: 'Sent to your webhook',
  old_extraction: 'Read by an older version; not emailed',
  group_pending: 'Another post of this listing is being emailed',
  location_unconfirmed:
    "Not emailed automatically: the location isn't confirmed for you",
  lead_stack_uncovered:
    "Not emailed automatically: its main technology isn't in your skills",
  not_sure: 'Unsure hiring post: email it yourself',
};

/** The email that covers a role (`email_covering`), as the posts page reads it. */
export type Covering = {
  id: string;
  jobId: string;
  postJobId: string;
  kind: 'sibling' | 'copy';
  status: 'sent' | 'queued' | 'held';
  at: string;
  title: string | null;
  address: string;
  authorName: string | null;
};

const CoveringRow = z.object({
  id: z.string(),
  jobId: z.string(),
  postJobId: z.string(),
  kind: z.enum(['sibling', 'copy']),
  status: z.enum(['sent', 'queued', 'held']),
  at: z.string(),
  title: z.string().nullable(),
  address: z.string(),
  authorName: z.string().nullable(),
});

/** Reads a `covering` value from the database; null when absent or not shaped as one. */
export function parseCovering(v: unknown): Covering | null {
  const r = CoveringRow.safeParse(v);
  return r.success ? r.data : null;
}

/** The row and detail line for a role covered by another email. */
export function coveredText(c: Covering): string {
  const date = shortDate(new Date(c.at));
  if (c.kind === 'copy') {
    const who = c.authorName ? `${c.authorName}'s post` : 'another post';
    const tail =
      c.status === 'sent'
        ? `emailed ${date}`
        : c.status === 'queued'
          ? 'being emailed'
          : 'being held for you to review';
    return `Same ad as ${who}, ${tail}`;
  }
  const t = c.title ? `: ${c.title}` : '';
  if (c.status === 'sent')
    return `Other role of a post you emailed${t}, ${date}`;
  return c.status === 'queued'
    ? `Other role of a post being emailed${t}`
    : `Other role of a post held for you to review${t}`;
}

/** Where the detail's link to a covering role goes: Applications once sent, else Held. */
export function coveringHref(c: Covering, state: PostsViewState): string {
  return c.status === 'sent'
    ? appViewHref({ status: 'applied', job: c.jobId })
    : postsViewStateHref({ ...state, list: 'held', job: c.jobId });
}

/**
 * Skip reasons that say nothing about the job itself; a role whose newest settled row is one of
 * these (or a cancelled row) can be emailed by hand again. Mirrors `email_hand_retry`.
 */
export const HAND_RETRY_REASONS = [
  'old_extraction',
  'sending_off',
  'paused',
  'no_gmail',
  'no_resume',
  'daily_cap',
  'address_today',
  'address_week',
  'too_old',
] as const;

export function handRetry(settled: EmailReasonContext['settled']): boolean {
  if (!settled) return false;
  if (settled.status === 'cancelled') return true;
  return (
    settled.status === 'skipped' &&
    (HAND_RETRY_REASONS as readonly string[]).includes(settled.reason ?? '')
  );
}

/** The codes of a role the send fit holds back: not holds, the user may email it by hand. */
export const FIT_CODES = [
  'location_unconfirmed',
  'lead_stack_uncovered',
] as const;
export type FitCode = (typeof FIT_CODES)[number];

const asFit = (c: string | null | undefined): FitCode | null =>
  FIT_CODES.find((f) => f === c) ?? null;

/**
 * The fit code behind a role's send block: the code itself, or, for `email_settled`, the reason
 * of its skipped send (a row skipped at deploy). Null otherwise.
 */
export function fitBlock(
  code: string | null | undefined,
  settled?: EmailReasonContext['settled'],
): FitCode | null {
  if (code === 'email_settled')
    return settled?.status === 'skipped' ? asFit(settled.reason) : null;
  return asFit(code);
}

/**
 * Why a post role is not emailed, as words, from a `post_email_block` code. Null when the page
 * already says why (not_qualified, no_email, rescued, group_decided, and email_settled
 * for a sent email, which Applications shows) and for any code this does not know: a raw code
 * is never shown.
 */
export function emailReasonText(
  code: string,
  ctx: EmailReasonContext = {},
): string | null {
  switch (code) {
    case 'not_switched_on':
      // Once sending was on, a role seen before stays "before" even with the switch off now.
      if (ctx.gmail === 'connected')
        return ctx.everOn === false
          ? 'Sending is off for everyone'
          : ctx.everOn === true
            ? 'Seen before sending was switched on'
            : null;
      return ctx.gmail ? 'Not emailing yet: connect Gmail' : null;
    case 'email_settled': {
      const s = ctx.settled;
      if (!s || s.status === 'sent') return null;
      if (s.status === 'held')
        return Object.hasOwn(HELD_REASONS, s.reason ?? '')
          ? HELD_REASONS[s.reason as string]
          : 'Email held';
      if (s.status === 'failed')
        return s.maybeSent
          ? 'May have been sent, check Gmail'
          : 'Email failed, not sent';
      if (s.status === 'skipped' && fitBlock(code, s))
        return FIXED[s.reason as string];
      if (s.status === 'skipped' && s.reason === 'no_mail_server')
        return "Not emailed: the address's domain has no mail server";
      return s.status === 'skipped' || s.status === 'cancelled'
        ? 'Not emailed'
        : null;
    }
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
  /** The kill switch was ever on; null when the status could not be read. */
  everOn: boolean | null;
  noResume: { profileId: string; label: string }[];
  /** The user's counted sends of the last week (sent, or failed and maybe sent), newest first. */
  sends: { toNormalized: string; sentAt: string }[];
  /** The user's settled sends of the last week (sent, failed, skipped, cancelled), newest first. */
  settled: {
    jobId: string;
    status: string;
    maybeSent: boolean;
    reason?: string | null;
  }[];
  /** The saved questions of the held roles (`email_questions`), newest first. */
  questions: { jobId: string; quote: string }[];
};

export const NO_EMAIL_ENV: EmailEnv = {
  gmail: null,
  sendingOn: null,
  everOn: null,
  noResume: [],
  sends: [],
  settled: [],
  questions: [],
};

/**
 * How much a settled send tells the user, most first: a sent or maybe-sent email must never be
 * hidden behind a later skipped or failed row of the same role.
 */
const settledRank = (s: { status: string; maybeSent: boolean }): number =>
  s.status === 'sent'
    ? 0
    : s.status === 'failed' && s.maybeSent
      ? 1
      : s.status === 'failed'
        ? 2
        : 3;

/**
 * The context for one role: `jobId` is the role's job; `profileIds` are its profiles,
 * first-ranked first; `address` is the role's email when the caller knows it (the detail).
 * Without it no date is shown: a row cannot tell which send blocked it.
 */
export function emailContextFor(
  env: EmailEnv,
  o: {
    jobId?: string | null;
    profileIds: string[];
    profileLabels: Record<string, string>;
    address?: string | null;
  },
): EmailReasonContext {
  // The first of the role's profiles that a held email waits on for a resume.
  const id = o.profileIds.find((p) =>
    env.noResume.some((n) => n.profileId === p),
  );
  const profileLabel = id
    ? (o.profileLabels[id] ??
      env.noResume.find((n) => n.profileId === id)?.label)
    : undefined;
  const to = o.address ? normalizeAddress(o.address) : null;
  // The sends are newest first: the first to this address is the most recent.
  const send = to ? env.sends.find((s) => s.toNormalized === to) : undefined;
  const own = o.jobId ? env.settled.filter((s) => s.jobId === o.jobId) : [];
  // Newest first, then the most telling: a stable sort keeps the newest among equals.
  const settled = [...own].sort((a, b) => settledRank(a) - settledRank(b))[0];
  // Held roles only; the same question repeated by several held rows shows once.
  const quotes =
    settled?.status === 'held' && o.jobId
      ? [
          ...new Set(
            env.questions
              .filter((q) => q.jobId === o.jobId)
              .map((q) => q.quote),
          ),
        ]
      : [];
  return {
    gmail: env.gmail,
    sendingOn: env.sendingOn,
    everOn: env.everOn,
    profileLabel,
    sentOn: send ? shortDate(new Date(send.sentAt)) : undefined,
    settled: settled
      ? {
          status: settled.status,
          maybeSent: settled.maybeSent,
          ...(settled.reason != null && { reason: settled.reason }),
        }
      : undefined,
    questions: quotes.slice(0, MAX_QUOTES).map(cutQuote),
    questionTitles: quotes.slice(0, MAX_QUOTES),
    questionsMore: Math.max(0, quotes.length - MAX_QUOTES),
  };
}

const joinWords = (xs: string[]): string =>
  xs.length < 2
    ? (xs[0] ?? '')
    : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;

/** The words for a role the send fit holds back, naming the skills or the missing place. */
export function sendFitText(
  fit: SendFit,
  techLabel: (code: string) => string,
): string {
  const head = 'Not emailed automatically:';
  if (fit.code === 'location_unconfirmed') {
    switch (fit.why) {
      case 'also_ok':
        return fit.reason
          ? `${head} ${fit.reason}`
          : `${head} the location isn't confirmed for you`;
      case 'unrecognised': {
        const region = fit.reason?.split(':').slice(1).join(':').trim();
        return region
          ? `${head} the region it hires in (${region}) wasn't recognised`
          : `${head} the region it hires in wasn't recognised`;
      }
      case 'no_place':
        return `${head} the post doesn't say where the job is`;
      default:
        return `${head} the location isn't confirmed for you`;
    }
  }
  if (fit.missing.length === 0)
    return `${head} its main technology isn't in your skills`;
  const verb = fit.missing.length === 1 ? "isn't" : "aren't";
  // A unit may group technologies the post accepts either of ("csharp or dotnet").
  const name = (unit: string) => unit.split(' or ').map(techLabel).join(' or ');
  return `${head} ${joinWords(fit.missing.map(name))} ${verb} in your skills`;
}

type ReviewRow = {
  outcome: string;
  reviewChoice?: string | null;
  reviewRule?: string | null;
};

/**
 * The row the email uses: among the rows qualified, or moved from review to Matches, the first
 * that fits (as the engine ranks by fit first), else the first. The rows carry no profile order
 * or creation time, so ties keep the rows' order.
 */
export function emailRow<R extends ReviewRow & { checks?: unknown }>(
  rows: R[],
): R | undefined {
  const cands = rows.filter(
    (r) =>
      r.outcome === 'qualified' ||
      (r.outcome === 'review' && r.reviewChoice === 'qualified'),
  );
  return (
    cands.find((r) => sendFit(r.checks, reviewedRule(r)) === null) ?? cands[0]
  );
}

/** The rule a settled review waives: reviewRule when outcome review and reviewChoice qualified, else null. */
export function reviewedRule(row: ReviewRow): string | null {
  return row.outcome === 'review' && row.reviewChoice === 'qualified'
    ? (row.reviewRule ?? null)
    : null;
}
