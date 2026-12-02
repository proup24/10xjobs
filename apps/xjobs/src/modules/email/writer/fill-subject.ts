export type SubjectValues = {
  name: string;
  position: string;
  years: number;
  notice: string;
  role: string;
  company: string | null;
};

const MAX_SUBJECT = 200;

/** The notice period as the subject states it, by email language. */
export function noticeText(days: number, language: string): string {
  return language === 'fr' ? `${days} jours` : `${days} days`;
}

/**
 * Fills a required-subject template. Null when a value is blank or the result
 * would still look unfilled (a bracket, `___`), run over lines, or be long.
 */
export function fillSubject(template: string, v: SubjectValues): string | null {
  const values: Record<string, string> = {
    name: v.name,
    position: v.position,
    years: String(v.years),
    notice: v.notice,
    role: v.role,
    company: v.company ?? '',
  };
  let blank = false;
  const out = template.replace(
    /\{(name|position|years|notice|role|company)\}/g,
    (_m, key: string) => {
      const value = values[key]!.trim();
      if (value === '') blank = true;
      return value;
    },
  );
  if (blank) return null;
  if (/[[\]{}<>]|___|[\r\n]/.test(out)) return null;
  if (out.length > MAX_SUBJECT) return null;
  return out;
}
