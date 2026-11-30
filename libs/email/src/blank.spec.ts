import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BLANK_CHARS, isBlank, trimBlank } from './blank.js';

// The SQL `ws` class post_email_block trims {name} and {linkedin} with.
const SQL_MIGRATION = resolve(
  __dirname,
  '../../database/src/migrations/app/20261130T0210_post_email_block/migration.ts',
);

// Every character the SQL class lists (its \u2000-\u200a range expanded).
const SQL_WS = [
  '\t',
  '\n',
  '\v',
  '\f',
  '\r',
  ' ',
  '\u00a0',
  '\u1680',
  ...Array.from({ length: 11 }, (_, i) => String.fromCharCode(0x2000 + i)),
  '\u2028',
  '\u2029',
  '\u202f',
  '\u205f',
  '\u3000',
  '\ufeff',
];

describe('blank values', () => {
  it('uses exactly the SQL ws class', () => {
    const source = readFileSync(SQL_MIGRATION, 'utf8');
    const sql = /const ws = String\.raw`([^`]*)`;/.exec(source)?.[1];
    expect(sql).toBeDefined();
    expect(BLANK_CHARS).toBe(sql);
  });

  it.each([
    ['an ordinary space', ' '],
    ['spaces', '   '],
    ['a no-break space', '\u00a0'],
    ['a byte order mark', '\ufeff'],
    ['an ideographic space', '\u3000'],
    ['a line separator', '\u2028'],
    ['tabs and newlines', '\t\r\n\v\f'],
    ['empty', ''],
  ])('%s is blank', (_, value) => {
    expect(isBlank(value)).toBe(true);
    expect(trimBlank(value)).toBe('');
  });

  it('every character of the SQL class is blank, alone and around a value', () => {
    for (const c of SQL_WS) {
      expect(isBlank(c)).toBe(true);
      expect(trimBlank(`${c}Sam${c}`)).toBe('Sam');
    }
  });

  it('a zero-width space is not in the SQL class, so it is not blank', () => {
    expect(isBlank('\u200b')).toBe(false);
    expect(trimBlank('\u200bSam')).toBe('\u200bSam');
  });

  it('a character outside the class is kept (U+0085, U+180E)', () => {
    expect(isBlank('\u0085')).toBe(false);
    expect(isBlank('\u180e')).toBe(false);
  });

  it('null and undefined are blank; inner spaces are kept', () => {
    expect(isBlank(null)).toBe(true);
    expect(isBlank(undefined)).toBe(true);
    expect(trimBlank('\u00a0Sam  Sender\ufeff')).toBe('Sam  Sender');
  });
});
