/**
 * The characters a `{name}` or `{linkedin}` value is trimmed of, as a regex character class
 * body. Exactly the SQL `ws` class post_email_block trims with (a spec compares the two), so a
 * value SQL calls blank is blank here and the other way round.
 */
export const BLANK_CHARS = String.raw`\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff`;

const EDGES = new RegExp(`^[${BLANK_CHARS}]+|[${BLANK_CHARS}]+$`, 'gu');

/** The value without leading and trailing BLANK_CHARS. */
export function trimBlank(value: string): string {
  return value.replace(EDGES, '');
}

/** Null, undefined, or only BLANK_CHARS. */
export function isBlank(value: string | null | undefined): boolean {
  return trimBlank(value ?? '') === '';
}
