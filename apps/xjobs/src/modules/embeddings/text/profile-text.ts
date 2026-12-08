export interface ProfileTextInput {
  profileId: string;
  matchVersion: number;
  position: string;
  seniorities: string[];
  skills: { technology: string; importance: number; mastery: number }[];
}

/** `<seniorities> <position>. Skills: <technologies by importance, then mastery, desc>`. */
export function profileText(p: ProfileTextInput): string {
  const skills = [...p.skills]
    .sort((a, b) => b.importance - a.importance || b.mastery - a.mastery)
    .map((s) => s.technology)
    .join(', ');
  const title = [...p.seniorities, p.position].join(' ');
  return `${title}. Skills: ${skills}`;
}
