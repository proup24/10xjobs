import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EMAIL_HOLD_CODES,
  HAND_RETRY_REASONS,
  handRetry,
  isEmailHold,
  emailContextFor,
  emailReasonText,
  emailRow,
  fitBlock,
  reviewedRule,
  sendFitText,
  NO_EMAIL_ENV,
  coveredText,
  parseCovering,
  type Covering,
  waitingText,
} from './email-reason';

const SQL_MIGRATION = resolve(
  __dirname,
  '../../../../../libs/database/src/migrations/app/20261202T1611_drop_burst_guard/migration.ts',
);

describe('emailReasonText', () => {
  it.each([
    ['too_old', 'Too old to email'],
    ['address_today', 'Address already emailed today'],
    ['address_week', 'Address emailed 5 times this week'],
    ['daily_cap', 'Daily email limit reached'],
    ['sending_off', 'Sending is off for everyone'],
    ['paused', 'Sending paused'],
    ['no_gmail', 'Gmail disconnected'],
    ['missing_name', 'Add your name'],
    ['missing_linkedin', 'Add your LinkedIn link'],
    ['blocked_author', 'Author blocked'],
    ['blocked_address', 'Address blocked'],
    ['covered', 'Already emailed about this ad'],
    ['webhook_sent', 'Sent to your webhook'],
    ['old_extraction', 'Read by an older version; not emailed'],
    ['group_pending', 'Another post of this listing is being emailed'],
    ['not_sure', 'Unsure hiring post: email it yourself'],
  ])('%s', (code, text) => {
    expect(emailReasonText(code, {})).toBe(text);
  });

  it('burst has no fixed text', () => {
    expect(emailReasonText('burst', {})).not.toBe('Sending paused itself');
    expect(isEmailHold('burst')).toBe(false);
  });

  it.each([
    'not_qualified',
    'no_email',
    'rescued',
    'group_decided',
    'something_new',
  ])('%s says nothing', (code) => {
    expect(emailReasonText(code, { gmail: 'connected' })).toBeNull();
  });

  it('not_switched_on depends on Gmail and whether sending was ever on', () => {
    expect(
      emailReasonText('not_switched_on', { gmail: 'none', everOn: true }),
    ).toBe('Not emailing yet: connect Gmail');
    expect(
      emailReasonText('not_switched_on', {
        gmail: 'connected',
        everOn: false,
        sendingOn: false,
      }),
    ).toBe('Sending is off for everyone');
    // Once on, a role seen before stays "before", even with the switch off now.
    for (const sendingOn of [true, false])
      expect(
        emailReasonText('not_switched_on', {
          gmail: 'connected',
          everOn: true,
          sendingOn,
        }),
      ).toBe('Seen before sending was switched on');
    expect(
      emailReasonText('not_switched_on', { gmail: 'connected', everOn: null }),
    ).toBeNull();
    expect(emailReasonText('not_switched_on', { gmail: null })).toBeNull();
  });

  it("email_settled words the role's own send", () => {
    const t = (settled: { status: string; maybeSent: boolean } | undefined) =>
      emailReasonText('email_settled', { settled });
    expect(t({ status: 'failed', maybeSent: true })).toBe(
      'May have been sent, check Gmail',
    );
    expect(t({ status: 'failed', maybeSent: false })).toBe(
      'Email failed, not sent',
    );
    expect(t({ status: 'skipped', maybeSent: false })).toBe('Not emailed');
    expect(t({ status: 'cancelled', maybeSent: false })).toBe('Not emailed');
    expect(t({ status: 'sent', maybeSent: false })).toBeNull();
    expect(t(undefined)).toBeNull();
  });

  it('email_settled words a domain with no mail server', () => {
    const t = (status: string, reason: string) =>
      emailReasonText('email_settled', {
        settled: { status, maybeSent: false, reason },
      });
    expect(t('held', 'no_mail_server')).toBe(
      "Email held: the address's domain has no mail server",
    );
    expect(t('skipped', 'no_mail_server')).toBe(
      "Not emailed: the address's domain has no mail server",
    );
    expect(t('skipped', 'other')).toBe('Not emailed');
  });

  it('email_settled words each hold reason, and never shows an unknown code', () => {
    const t = (reason: string | null) =>
      emailReasonText('email_settled', {
        settled: { status: 'held', maybeSent: false, reason },
      });
    expect(t('needs_answers')).toBe(
      'Email held: the post asks a question to answer first',
    );
    expect(t('check_failed')).toBe(
      'Email held: the written email failed a check',
    );
    expect(t('wrong_language')).toBe(
      'Email held: the email came out in the wrong language',
    );
    expect(t('translation_failed')).toBe(
      "Email held: your template couldn't be translated",
    );
    expect(t('draft_failed')).toBe("Email held: the email couldn't be written");
    expect(t('some_future_code')).toBe('Email held');
    expect(t(null)).toBe('Email held');
  });

  it("emailContextFor passes a held reason and the role's question quotes", () => {
    const e = {
      ...NO_EMAIL_ENV,
      settled: [
        {
          jobId: 'j7',
          status: 'held',
          maybeSent: false,
          reason: 'needs_answers',
        },
      ],
      questions: [
        { jobId: 'j7', quote: 'Why us?' },
        { jobId: 'j8', quote: 'Other' },
        { jobId: 'j7', quote: 'Salary?' },
      ],
    };
    const ctx = emailContextFor(e, {
      jobId: 'j7',
      profileIds: [],
      profileLabels: {},
    });
    expect(ctx.settled).toEqual({
      status: 'held',
      maybeSent: false,
      reason: 'needs_answers',
    });
    expect(ctx.questions).toEqual(['Why us?', 'Salary?']);
  });

  it('shows at most 3 distinct quotes, cut at 160 characters, and counts the rest', () => {
    const long = 'x'.repeat(200);
    const e = {
      ...NO_EMAIL_ENV,
      settled: [
        {
          jobId: 'j',
          status: 'held',
          maybeSent: false,
          reason: 'needs_answers',
        },
      ],
      questions: [long, 'A', 'A', 'B', 'C', 'D'].map((quote) => ({
        jobId: 'j',
        quote,
      })),
    };
    const ctx = emailContextFor(e, {
      jobId: 'j',
      profileIds: [],
      profileLabels: {},
    });
    expect(ctx.questions).toEqual(['x'.repeat(160) + '…', 'A', 'B']);
    expect(ctx.questionTitles).toEqual([long, 'A', 'B']);
    expect(ctx.questionsMore).toBe(2);
  });

  it('same_role names the date; no_resume names the profile', () => {
    expect(emailReasonText('same_role', {})).toBe(
      'Same role emailed to this address recently',
    );
    expect(emailReasonText('same_role', { sentOn: 'Nov 9' })).toBe(
      'Same role emailed to this address on Nov 9',
    );
    expect(emailReasonText('no_resume', { profileLabel: 'Go' })).toBe(
      'Go has no resume',
    );
    expect(emailReasonText('no_resume', {})).toBe('A profile has no resume');
  });
});

describe('waitingText', () => {
  it('prefixes a hold code and skips a never-code', () => {
    expect(waitingText('daily_cap', {})).toBe(
      'Waiting: Daily email limit reached',
    );
    expect(waitingText('too_old', {})).toBeNull();
    expect(waitingText(null, {})).toBeNull();
  });
});

describe('hold codes', () => {
  it('match email_block_is_hold in the migration', () => {
    const source = readFileSync(SQL_MIGRATION, 'utf8');
    const body =
      /FUNCTION public\.email_block_is_hold[\s\S]*?code IN \(([^)]*)\)/.exec(
        source,
      )?.[1];
    expect(body).toBeDefined();
    const sql = [...(body as string).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect([...EMAIL_HOLD_CODES].sort()).toEqual(sql.sort());
  });
});

const RETRY_MIGRATION = resolve(
  __dirname,
  '../../../../../libs/database/src/migrations/app/20261210T1200_hand_send_retry/migration.ts',
);

describe('hand retry reasons', () => {
  it('match email_hand_retry in the migration', () => {
    const source = readFileSync(RETRY_MIGRATION, 'utf8');
    const body =
      /FUNCTION public\.email_hand_retry[\s\S]*?s\.reason IN \(([^)]*)\)/.exec(
        source,
      )?.[1];
    expect(body).toBeDefined();
    const sql = [...(body as string).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect([...HAND_RETRY_REASONS]).toEqual(sql);
  });

  it('handRetry opens on a cancelled row and each listed skip', () => {
    expect(handRetry({ status: 'cancelled', maybeSent: false })).toBe(true);
    for (const reason of HAND_RETRY_REASONS)
      expect(handRetry({ status: 'skipped', maybeSent: false, reason })).toBe(
        true,
      );
  });

  it('handRetry stays closed otherwise', () => {
    expect(
      handRetry({
        status: 'skipped',
        maybeSent: false,
        reason: 'blocked_address',
      }),
    ).toBe(false);
    expect(handRetry({ status: 'sent', maybeSent: false })).toBe(false);
    expect(handRetry(undefined)).toBe(false);
  });
});

describe('emailContextFor', () => {
  const env = {
    gmail: 'connected' as const,
    sendingOn: true,
    everOn: true,
    noResume: [
      { profileId: 'p2', label: 'Rust' },
      { profileId: 'p3', label: 'Ops' },
    ],
    sends: [
      { toNormalized: 'b@x.test', sentAt: '2026-11-20T10:00:00Z' },
      { toNormalized: 'a@x.test', sentAt: '2026-11-18T10:00:00Z' },
    ],
    settled: [
      { jobId: 'j1', status: 'skipped', maybeSent: false },
      { jobId: 'j1', status: 'failed', maybeSent: true },
      { jobId: 'j2', status: 'failed', maybeSent: false },
    ],
    questions: [],
  };
  it("names the first of the role's profiles that has no resume", () => {
    const label = (profileIds: string[], profileLabels = {}) =>
      emailContextFor(env, { profileIds, profileLabels }).profileLabel;
    // The first profile has a resume: the second, which has none, is named.
    expect(label(['p1', 'p2'], { p1: 'Go', p2: 'Rust web' })).toBe('Rust web');
    expect(label(['p1', 'p3', 'p2'])).toBe('Ops');
    // None of the role's profiles is on the list: no name.
    expect(label(['p1'], { p1: 'Go' })).toBeUndefined();
    expect(label([])).toBeUndefined();
  });
  it("passes on everOn and the role's own send, the most telling one first", () => {
    const o = { profileIds: [], profileLabels: {} };
    expect(emailContextFor(env, o).everOn).toBe(true);
    expect(emailContextFor(env, { ...o, jobId: 'j1' }).settled).toEqual({
      status: 'failed',
      maybeSent: true,
    });
    expect(emailContextFor(env, { ...o, jobId: 'j2' }).settled).toEqual({
      status: 'failed',
      maybeSent: false,
    });
    expect(emailContextFor(env, { ...o, jobId: 'j9' }).settled).toBeUndefined();
    expect(emailContextFor(env, o).settled).toBeUndefined();
  });
  it('gives a date only for a known address, matched as the SQL normalizes it', () => {
    const o = { profileIds: [], profileLabels: {} };
    expect(emailContextFor(env, { ...o, address: ' A@x.test ' }).sentOn).toBe(
      'Nov 18',
    );
    expect(
      emailContextFor(env, { ...o, address: 'a+jobs@X.test' }).sentOn,
    ).toBe('Nov 18');
    expect(emailContextFor(env, o).sentOn).toBeUndefined();
    expect(
      emailContextFor(env, { ...o, address: 'c@x.test' }).sentOn,
    ).toBeUndefined();
  });
});

describe('post send fit words', () => {
  const LOC = "Not emailed automatically: the location isn't confirmed for you";
  const STACK =
    "Not emailed automatically: its main technology isn't in your skills";
  it('words the two fit codes', () => {
    expect(emailReasonText('location_unconfirmed')).toBe(LOC);
    expect(emailReasonText('lead_stack_uncovered')).toBe(STACK);
  });
  it('words a settled skipped row with a fit reason', () => {
    const settled = (reason: string) => ({
      settled: { status: 'skipped', maybeSent: false, reason },
    });
    expect(
      emailReasonText('email_settled', settled('lead_stack_uncovered')),
    ).toBe(STACK);
    expect(
      emailReasonText('email_settled', settled('location_unconfirmed')),
    ).toBe(LOC);
    expect(emailReasonText('email_settled', settled('too_old'))).toBe(
      'Not emailed',
    );
  });
  it('is not a hold', () => {
    expect(waitingText('location_unconfirmed', {})).toBeNull();
    expect(isEmailHold('lead_stack_uncovered')).toBe(false);
  });
  it('fitBlock names the fit code', () => {
    expect(fitBlock('lead_stack_uncovered')).toBe('lead_stack_uncovered');
    const s = (status: string) => ({
      status,
      maybeSent: false,
      reason: 'location_unconfirmed',
    });
    expect(fitBlock('email_settled', s('skipped'))).toBe(
      'location_unconfirmed',
    );
    expect(fitBlock('email_settled', s('sent'))).toBeNull();
    expect(fitBlock('too_old')).toBeNull();
    expect(fitBlock(null)).toBeNull();
  });
});

describe('held copies words', () => {
  const base: Covering = {
    id: 'e1',
    jobId: 'j1',
    postJobId: 'p1',
    kind: 'copy',
    status: 'sent',
    at: '2026-11-09T10:00:00Z',
    title: 'Backend Engineer',
    address: 'jobs@acme.test',
    authorName: 'Ada',
  };

  it('words a copy for each status', () => {
    expect(coveredText(base)).toBe("Same ad as Ada's post, emailed Nov 9");
    expect(coveredText({ ...base, status: 'queued' })).toBe(
      "Same ad as Ada's post, being emailed",
    );
    expect(coveredText({ ...base, status: 'held' })).toBe(
      "Same ad as Ada's post, being held for you to review",
    );
  });

  it('a copy with no author says another post', () => {
    expect(coveredText({ ...base, authorName: null })).toBe(
      'Same ad as another post, emailed Nov 9',
    );
  });

  it('words a sibling for each status', () => {
    const s: Covering = { ...base, kind: 'sibling' };
    expect(coveredText(s)).toBe(
      'Other role of a post you emailed: Backend Engineer, Nov 9',
    );
    expect(coveredText({ ...s, status: 'queued' })).toBe(
      'Other role of a post being emailed: Backend Engineer',
    );
    expect(coveredText({ ...s, status: 'held' })).toBe(
      'Other role of a post held for you to review: Backend Engineer',
    );
  });

  it('parseCovering reads a covering and nulls bad input', () => {
    expect(parseCovering(base)).toEqual(base);
    expect(parseCovering({ ...base, title: null, authorName: null })).not.toBe(
      null,
    );
    expect(parseCovering(null)).toBeNull();
    expect(parseCovering({ ...base, kind: 'other' })).toBeNull();
    expect(parseCovering({ id: 'x' })).toBeNull();
  });

  it('covered is not a hold and the old codes are gone', () => {
    expect(isEmailHold('covered')).toBe(false);
    expect(emailReasonText('post_emailed')).toBeNull();
    expect(emailReasonText('post_held')).toBeNull();
  });
});

describe('sendFitText', () => {
  const label = (c: string) =>
    ({ csharp: 'C#', dotnet: '.NET', react: 'React', go: 'Go' })[c] ?? c;
  const H = 'Not emailed automatically:';
  const miss = (missing: string[]) =>
    sendFitText({ code: 'lead_stack_uncovered', missing }, label);
  it('names the missing skills', () => {
    expect(miss(['csharp', 'dotnet'])).toBe(
      `${H} C# and .NET aren't in your skills`,
    );
    expect(miss(['react'])).toBe(`${H} React isn't in your skills`);
    expect(miss(['csharp', 'dotnet', 'react'])).toBe(
      `${H} C#, .NET and React aren't in your skills`,
    );
  });
  it('labels each technology of a grouped unit', () => {
    expect(miss(['csharp or dotnet'])).toBe(
      `${H} C# or .NET isn't in your skills`,
    );
  });
  it('keeps the old words with nothing to name', () => {
    expect(miss([])).toBe(`${H} its main technology isn't in your skills`);
  });
  it('words the location cases', () => {
    expect(
      sendFitText({ code: 'location_unconfirmed', why: 'no_place' }, label),
    ).toBe(`${H} the post doesn't say where the job is`);
    expect(
      sendFitText({ code: 'location_unconfirmed', why: 'other' }, label),
    ).toBe(`${H} the location isn't confirmed for you`);
  });
  it('a tier-3 hold reuses the location reason', () => {
    expect(
      sendFitText(
        {
          code: 'location_unconfirmed',
          why: 'also_ok',
          reason: 'US only, the form may ask for work authorization',
        },
        label,
      ),
    ).toBe(`${H} US only, the form may ask for work authorization`);
  });
  it('an unrecognised region names it', () => {
    expect(
      sendFitText(
        {
          code: 'location_unconfirmed',
          why: 'unrecognised',
          reason: 'region not recognised: XX, YY',
        },
        label,
      ),
    ).toBe(`${H} the region it hires in (XX, YY) wasn't recognised`);
  });
});

describe('emailRow and reviewedRule', () => {
  const q = { outcome: 'qualified' };
  const accepted = {
    outcome: 'review',
    reviewChoice: 'qualified',
    reviewRule: 'location',
  };
  const undecided = { outcome: 'review', reviewRule: 'stack' };
  it('picks the first qualified or accepted row', () => {
    expect(emailRow([undecided, accepted, q])).toBe(accepted);
    expect(emailRow([undecided, q])).toBe(q);
    expect(emailRow([undecided])).toBeUndefined();
  });
  it('waives the rule only for an accepted review', () => {
    expect(reviewedRule(q)).toBeNull();
    expect(reviewedRule(accepted)).toBe('location');
    expect(reviewedRule(undecided)).toBeNull();
  });
});

describe('emailRow ordering', () => {
  const loc = (outcome: string) => ({
    rule: 'location',
    outcome,
    detail: { tier: 1, openings: [] },
  });
  const stack = {
    rule: 'stack',
    outcome: 'pass',
    detail: {
      mains: [{ unit: 'go', covered: true, mainCovered: true }],
      requiredCovered: 1,
    },
  };
  it('prefers a row that fits over an earlier one the fit holds', () => {
    const held = { outcome: 'qualified', checks: [loc('unknown'), stack] };
    const fits = { outcome: 'qualified', checks: [loc('pass'), stack] };
    expect(emailRow([held, fits])).toBe(fits);
    expect(emailRow([held])).toBe(held);
  });
});
