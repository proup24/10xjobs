type Requirement = {
  technology: { code: string | null; text: string };
  kind: 'main' | 'must' | 'nice';
  importance: number;
};

/**
 * The (at most two) technologies the fit line must name: the post's main and
 * must technologies that the profile also lists, main before must, then by
 * label; never a nice-to-have. Returns labels.
 */
export function pickTech(
  requirements: Requirement[],
  skills: { technology: string }[],
  labels: Map<string, string>,
): string[] {
  const listed = new Set(skills.map((s) => s.technology));
  const main = new Map<string, boolean>();
  for (const r of requirements) {
    const code = r.technology.code;
    if (code === null || r.kind === 'nice' || !listed.has(code)) continue;
    main.set(code, main.get(code) === true || r.kind === 'main');
  }
  const label = (code: string) => labels.get(code) ?? code;
  return [...main]
    .map(([code, isMain]) => ({ label: label(code), main: isMain }))
    .sort(
      (a, b) =>
        Number(b.main) - Number(a.main) ||
        (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
    )
    .slice(0, 2)
    .map(({ label }) => label);
}
