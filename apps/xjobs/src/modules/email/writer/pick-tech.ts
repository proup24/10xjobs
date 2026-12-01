type Requirement = {
  technology: { code: string | null; text: string };
  kind: 'main' | 'must' | 'nice';
  importance: number;
};

/**
 * The (at most two) technologies the fit line must name: the post's main and
 * must technologies that the profile also lists, by importance then mastery.
 * Returns labels.
 */
export function pickTech(
  requirements: Requirement[],
  skills: { technology: string; mastery: number }[],
  labels: Map<string, string>,
): string[] {
  const mastery = new Map<string, number>();
  for (const s of skills) {
    mastery.set(
      s.technology,
      Math.max(mastery.get(s.technology) ?? 0, s.mastery),
    );
  }
  const importance = new Map<string, number>();
  for (const r of requirements) {
    const code = r.technology.code;
    if (code === null || r.kind === 'nice' || !mastery.has(code)) continue;
    importance.set(code, Math.max(importance.get(code) ?? 0, r.importance));
  }
  return [...importance.keys()]
    .sort(
      (a, b) =>
        importance.get(b)! - importance.get(a)! ||
        mastery.get(b)! - mastery.get(a)! ||
        (a < b ? -1 : a > b ? 1 : 0),
    )
    .slice(0, 2)
    .map((code) => labels.get(code) ?? code);
}
