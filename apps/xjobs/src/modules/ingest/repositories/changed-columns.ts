/** The jsonb columns of `normalized_jobs` that `remerge` writes. */
export const JOB_JSON_COLUMNS: ReadonlySet<string> = new Set([
  'fieldSources',
  'postSources',
  'places',
]);

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(source)
        .sort()
        .map((key) => [key, sortKeys(source[key])]),
    );
  }
  return value;
}

/** JSON round trip (drops undefined properties), then keys sorted. */
function canonicalJson(value: unknown): string | undefined {
  const text = JSON.stringify(value);
  if (text === undefined) return undefined;
  return JSON.stringify(sortKeys(JSON.parse(text)));
}

function sameValue(stored: unknown, next: unknown): boolean {
  if (next instanceof Date) {
    return stored instanceof Date && stored.getTime() === next.getTime();
  }
  if (next === null) return stored === null;
  if (
    typeof next === 'string' ||
    typeof next === 'number' ||
    typeof next === 'boolean'
  ) {
    return stored === next;
  }
  if (Array.isArray(next)) {
    return (
      Array.isArray(stored) &&
      stored.length === next.length &&
      next.every((item, i) => sameValue(stored[i], item))
    );
  }
  return false;
}

/**
 * The entries of `next` whose value differs from `stored`'s. A key whose
 * `next` value is `undefined` is not sent. When in doubt a value counts as
 * changed: a wrong "unchanged" would lose data.
 */
export function changedColumns<T extends Record<string, unknown>>(
  stored: T,
  next: Partial<T>,
  jsonColumns: ReadonlySet<string>,
): Partial<T> {
  const changed: Partial<T> = {};
  for (const key of Object.keys(next) as (keyof T & string)[]) {
    const value = next[key];
    if (value === undefined) continue;
    let same: boolean;
    if (jsonColumns.has(key)) {
      const a = canonicalJson(stored[key]);
      const b = canonicalJson(value);
      same = a !== undefined && a === b;
    } else {
      same = sameValue(stored[key], value);
    }
    if (!same) changed[key] = value;
  }
  return changed;
}
