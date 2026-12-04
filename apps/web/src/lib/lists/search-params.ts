/** A page's `searchParams`, as Next passes them. */
export type SearchParams = Record<string, string | string[] | undefined>;

/** The page's search params as `URLSearchParams`: the first value of a repeated key. */
export function toParams(sp: SearchParams): URLSearchParams {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    const first = Array.isArray(v) ? v[0] : v;
    if (first !== undefined) q.set(k, first);
  }
  return q;
}
