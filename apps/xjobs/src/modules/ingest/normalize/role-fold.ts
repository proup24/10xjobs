import { createHash } from 'node:crypto';
import type { NormalizedRecord } from './record';

/** A listing the fold rule looks at: its linked job's key and its record. */
export interface FoldSource {
  rawItemId: string;
  /**
   * The key of the job the source is linked to (linkJob's effective key), so
   * sources already joined stay one component.
   */
  jobKey: string;
  /** Kind 'job' only; other kinds are not foldable. */
  record: NormalizedRecord;
}

/** Shortest description, in characters after whitespace folding, that can fold. */
export const MIN_FOLD_TEXT = 200;

const NOT_A_PLACE = /^(remote|hybrid|on-?site)$/i;

const fold = (value: string | null): string =>
  (value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

const sha = (parts: readonly unknown[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);

/**
 * The place words one listing names: the comma-separated parts of its
 * location, the same parts without "Greater" and a trailing area word, and its
 * city and state. Parts under two characters and work-arrangement words are
 * dropped.
 */
export function ownPlaceWords(record: NormalizedRecord): string[] {
  const parts = (record.location ?? '').split(',').map((p) => p.trim());
  const candidates = [
    ...parts,
    ...parts.map((p) =>
      p
        .replace(/^Greater\s+/i, '')
        .replace(/\s+(Metropolitan Area|Metroplex|Bay Area|Area)$/i, '')
        .trim(),
    ),
    record.city?.trim() ?? '',
    record.state?.trim() ?? '',
  ];
  const seen = new Set<string>();
  const words: string[] = [];
  for (const word of candidates) {
    const key = word.toLowerCase();
    if (word.length < 2 || NOT_A_PLACE.test(word) || seen.has(key)) continue;
    seen.add(key);
    words.push(word);
  }
  return words;
}

/**
 * Blanks whole-word matches with a NUL, which never appears in text, so a
 * literal '#' (C#, markdown) cannot collide. The longest words go first, so
 * "New York City" wins over "New York".
 */
function blank(text: string, words: readonly string[]): string {
  const sorted = [...new Set(words.map((w) => fold(w)).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  if (sorted.length === 0) return text;
  const alternatives = sorted
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  return text.replace(
    new RegExp(
      `(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`,
      'giu',
    ),
    '\u0000',
  );
}

/**
 * Listings with the same block key can be one role posted in several places.
 * Null when the record cannot fold: not a job, no or a blank company, or a description
 * too short to compare.
 */
export function foldBlockKey(record: NormalizedRecord): string | null {
  if (record.kind !== 'job' || fold(record.companyName) === '') return null;
  if (fold(record.descriptionText).length < MIN_FOLD_TEXT) return null;
  const salary = record.salary;
  return sha([
    fold(record.companyName),
    blank(fold(record.title), ownPlaceWords(record)),
    salary?.min ?? null,
    salary?.max ?? null,
    salary?.currency ?? null,
    salary?.period ?? null,
    record.workplaceType,
    fold(record.employmentType),
    fold(record.contractType),
    fold(record.experienceLevel),
  ]);
}

/** The folded title and description with `words` blanked. */
export function foldFingerprint(
  record: NormalizedRecord,
  words: readonly string[],
): string {
  return sha([
    blank(fold(record.title), words),
    blank(fold(record.descriptionText), words),
  ]);
}

/**
 * Components: sources sharing a jobKey, or sharing a block and a fingerprint
 * (computed with the whole block's place words). Raw item ids, each sorted;
 * the list sorted by first id. It assumes complete blocks: the block's place
 * words come only from its input, so a partial block gives a different answer.
 */
export function foldComponents(sources: readonly FoldSource[]): string[][] {
  const parent = sources.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number): void => {
    parent[find(a)] = find(b);
  };

  const byJobKey = new Map<string, number>();
  const blocks = new Map<string, number[]>();
  sources.forEach((source, i) => {
    const first = byJobKey.get(source.jobKey);
    if (first === undefined) byJobKey.set(source.jobKey, i);
    else union(first, i);
    const block = foldBlockKey(source.record);
    if (block === null) return;
    const members = blocks.get(block);
    if (members) members.push(i);
    else blocks.set(block, [i]);
  });

  for (const members of blocks.values()) {
    const words = members.flatMap((i) => ownPlaceWords(sources[i].record));
    const byFingerprint = new Map<string, number>();
    for (const i of members) {
      const fp = foldFingerprint(sources[i].record, words);
      const first = byFingerprint.get(fp);
      if (first === undefined) byFingerprint.set(fp, i);
      else union(first, i);
    }
  }

  const groups = new Map<number, string[]>();
  sources.forEach((source, i) => {
    const root = find(i);
    const group = groups.get(root);
    if (group) group.push(source.rawItemId);
    else groups.set(root, [source.rawItemId]);
  });
  return [...groups.values()]
    .map((ids) => ids.sort())
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}
