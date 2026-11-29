/**
 * Normalizes an email address: trims, lowercases and strips a "+tag" from the
 * local part. Returns null when the shape is not one address with a non-empty
 * local part and a dotted domain. Mirrored in SQL; both run ADDRESS_CASES.
 */
export function normalizeAddress(input: string): string | null {
  const trimmed = input.trim().toLowerCase();
  const parts = trimmed.split('@');
  if (parts.length !== 2) return null;
  const [local, domain] = parts as [string, string];
  if (/\s/.test(local) || /\s/.test(domain)) return null;
  const stripped = local.split('+')[0] ?? '';
  if (stripped === '') return null;
  if (!domain.includes('.')) return null;
  return `${stripped}@${domain}`;
}
