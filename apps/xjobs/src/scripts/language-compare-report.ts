/**
 * The pure part of `db:language-compare`: argument parsing, and the grouping of stored
 * posting languages against the current detector, kept apart so specs can import it.
 */
import { isDeepStrictEqual } from 'node:util';
import {
  detectPostingLanguages,
  type PostingLanguages,
} from 'src/modules/facts/rules/posting-language';

export interface CompareRow {
  jobId: string;
  kind: 'job' | 'post_role';
  text: string;
  stored: PostingLanguages;
}

export interface CompareGroup {
  key: string;
  count: number;
  samples: Array<CompareRow & { detected: PostingLanguages }>;
}

/** Groups are ordered by count, descending. */
export interface CompareReport {
  compared: number;
  unchanged: number;
  groups: CompareGroup[];
}

export const LANGUAGE_COMPARE_USAGE =
  'usage: db:language-compare -- [--days <n>] [--out <dir>]';

/** `fr+en`, `not confident`, `none`, or the codes followed by the close calls: `nb (da/nb)`. */
export function languageLabel(l: PostingLanguages): string {
  if (!l.confident) return 'not confident';
  const codes = l.codes.length ? l.codes.join('+') : 'none';
  if (!l.closeCalls.length) return codes;
  return `${codes} (${l.closeCalls.map((c) => c.join('/')).join(', ')})`;
}

/**
 * Detects each row's text again and groups the rows whose result differs from the stored
 * one by `<kind>: <stored> → <detected>`, keeping the first `samplesPerGroup` of each.
 */
export function compareLanguages(
  rows: Iterable<CompareRow>,
  samplesPerGroup = 20,
): CompareReport {
  let compared = 0;
  let unchanged = 0;
  const groups = new Map<string, CompareGroup>();
  for (const row of rows) {
    compared++;
    const detected = detectPostingLanguages(row.text);
    if (isDeepStrictEqual(detected, row.stored)) {
      unchanged++;
      continue;
    }
    const key = `${row.kind}: ${languageLabel(row.stored)} → ${languageLabel(detected)}`;
    const group = groups.get(key) ?? { key, count: 0, samples: [] };
    group.count++;
    if (group.samples.length < samplesPerGroup)
      group.samples.push({ ...row, detected });
    groups.set(key, group);
  }
  return {
    compared,
    unchanged,
    groups: [...groups.values()].sort((a, b) => b.count - a.count),
  };
}

function positiveInt(flag: string, value: string | undefined): number {
  const n = value === undefined || value === '' ? NaN : Number(value);
  if (!Number.isInteger(n) || n <= 0)
    throw new Error(`${flag} needs a positive whole number`);
  return n;
}

export function parseLanguageCompareArgs(rawArgv: readonly string[]): {
  days: number;
  out: string;
} {
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  let days = 14;
  let out = 'tmp/language-compare';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--days') days = positiveInt('--days', argv[++i]);
    else if (arg === '--out') {
      const path = argv[++i];
      if (path === undefined || path === '' || path.startsWith('--'))
        throw new Error('--out needs a path');
      out = path;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return { days, out };
}
