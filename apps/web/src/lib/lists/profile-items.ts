type Profile = { id: string; label: string; state: 'draft' | 'published' };

/**
 * The profile select's options: "All profiles" first with two or more published, then every
 * profile, a draft marked as one. Null (no select) with a single profile.
 */
export function profileItems(
  profiles: Profile[],
): { value: string; label: string }[] | null {
  if (profiles.length <= 1) return null;
  const published = profiles.filter((p) => p.state === 'published');
  return [
    ...(published.length >= 2 ? [{ value: 'all', label: 'All profiles' }] : []),
    ...profiles.map((p) => ({
      value: p.id,
      label: p.state === 'draft' ? `${p.label} (Draft)` : p.label,
    })),
  ];
}

/** Each profile's label by id. */
export const profileLabels = (profiles: Profile[]): Record<string, string> =>
  Object.fromEntries(profiles.map((p) => [p.id, p.label]));

/** A count as the tabs show it: `–` until it is read. */
export const countText = (n: number | undefined): number | string => n ?? '–';
