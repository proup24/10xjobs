import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EMAIL_HOLD_CODES,
  emailContextFor,
  emailReasonText,
  waitingText,
} from './email-reason';

const SQL_MIGRATION = resolve(
  __dirname,
  '../../../../../libs/database/src/migrations/app/20261130T0210_post_email_block/migration.ts',
);

describe('emailReasonText', () => {
  it.each([
    ['too_old', 'Too old to email'],
    ['address_today', 'Address already emailed today'],
    ['address_week', 'Address emailed 5 times this week'],
    ['daily_cap', 'Daily email limit reached'],
    ['sending_off', 'Sending is off for everyone'],
    ['paused', 'Sending paused'],
    ['burst', 'Sending paused itself'],
    ['no_gmail', 'Gmail disconnected'],
    ['missing_name', 'Add your name'],
    ['missing_linkedin', 'Add your LinkedIn link'],
    ['blocked_author', 'Author blocked'],
    ['blocked_address', 'Address blocked'],
    ['post_emailed', 'Another role of this post was emailed'],
    ['webhook_sent', 'Sent to your webhook'],
    ['old_extraction', 'Read by an older version; not emailed'],
    ['group_pending', 'Another post of this listing is being emailed'],
  ])('%s', (code, text) => {
    expect(emailReasonText(code, {})).toBe(text);
  });

  it.each([
    'not_sure',
    'not_qualified',
    'no_email',
    'rescued',
    'group_decided',
    'email_settled',
    'something_new',
  ])('%s says nothing', (code) => {
    expect(emailReasonText(code, { gmail: 'connected' })).toBeNull();
  });

  it('not_switched_on depends on Gmail and the kill switch', () => {
    expect(emailReasonText('not_switched_on', { gmail: 'none' })).toBe(
      'Not emailing yet: connect Gmail',
    );
    expect(
      emailReasonText('not_switched_on', {
        gmail: 'connected',
        sendingOn: false,
      }),
    ).toBe('Sending is off for everyone');
    expect(
      emailReasonText('not_switched_on', {
        gmail: 'connected',
        sendingOn: true,
      }),
    ).toBe('Seen before sending was switched on');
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

describe('emailContextFor', () => {
  const env = {
    gmail: 'connected' as const,
    sendingOn: true,
    noResume: [{ profileId: 'p2', label: 'Rust' }],
    sends: [
      { toNormalized: 'b@x.test', sentAt: '2026-11-20T10:00:00Z' },
      { toNormalized: 'a@x.test', sentAt: '2026-11-18T10:00:00Z' },
    ],
  };
  it('uses the first profile label, else the held one', () => {
    expect(
      emailContextFor(env, { profileIds: ['p1'], profileLabels: { p1: 'Go' } })
        .profileLabel,
    ).toBe('Go');
    expect(
      emailContextFor(env, { profileIds: ['p2'], profileLabels: {} })
        .profileLabel,
    ).toBe('Rust');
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
