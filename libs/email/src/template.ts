export const PLACEHOLDERS = ['role', 'name', 'linkedin'] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

export type Template = { subject: string; body: string };

export const SUBJECT_MAX = 200;
export const BODY_MAX = 5000;

export const DEFAULT_TEMPLATE: Template = {
  subject: 'Application to {role}',
  body: [
    'Hi there,',
    '',
    'Reaching out regarding the {role} position you posted on LinkedIn.',
    '',
    "The role aligns with my expertise as a developer and with what I'm looking for.",
    '',
    'I have attached my resume to this email, find me on LinkedIn and feel free to connect: {linkedin}',
    '',
    "I'd love to chat with you and your team about the role!",
    '',
    'Best,',
    '{name}',
  ].join('\n'),
};

const TOKEN = /\{(role|name|linkedin)\}/g;

export type TemplateValidation =
  | { ok: true }
  | { ok: false; field: 'subject' | 'body'; message: string };

function checkField(
  field: 'subject' | 'body',
  text: string,
  max: number,
): TemplateValidation {
  if (text.trim() === '') {
    return { ok: false, field, message: `The ${field} cannot be empty.` };
  }
  if (text.length > max) {
    return {
      ok: false,
      field,
      message: `The ${field} is over ${max} characters.`,
    };
  }
  if (field === 'subject' && /[\r\n]/.test(text)) {
    return { ok: false, field, message: 'The subject must be one line.' };
  }
  if (/[{}]/.test(text.replace(TOKEN, ''))) {
    return {
      ok: false,
      field,
      message: `The ${field} has a brace that is not {role}, {name} or {linkedin}.`,
    };
  }
  return { ok: true };
}

export function validateTemplate(t: Template): TemplateValidation {
  const subject = checkField('subject', t.subject, SUBJECT_MAX);
  if (!subject.ok) return subject;
  return checkField('body', t.body, BODY_MAX);
}

export function usedPlaceholders(t: Template): Placeholder[] {
  const found: Placeholder[] = [];
  for (const m of `${t.subject}\n${t.body}`.matchAll(TOKEN)) {
    const name = m[1] as Placeholder;
    if (!found.includes(name)) found.push(name);
  }
  return found;
}

export function renderTemplate(
  t: Template,
  values: Record<Placeholder, string>,
): Template {
  const fill = (s: string) =>
    s.replace(TOKEN, (_, name: Placeholder) => values[name]);
  return { subject: fill(t.subject), body: fill(t.body) };
}
