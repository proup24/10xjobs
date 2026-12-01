export const PLACEHOLDERS = [
  'role',
  'name',
  'linkedin',
  'company',
  'fit',
] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

export type Template = { subject: string; body: string };

export const SUBJECT_MAX = 200;
export const BODY_MAX = 5000;

export const DEFAULT_TEMPLATE: Template = {
  subject: 'Application to {role}[[ at {company}]]',
  body: [
    'Hi there,',
    '',
    'Reaching out regarding the {role} position[[ at {company}]] you posted on LinkedIn.',
    '',
    '[[{fit}]] [[Based on your needs, I believe I can bring real value to {company}.]]',
    '',
    'I have attached my resume to this email, find me on LinkedIn and feel free to connect: {linkedin}',
    '',
    "I'd love to chat with you and your team about the role!",
    '',
    'Best,',
    '{name}',
  ].join('\n'),
};

const TOKEN = /\{(role|name|linkedin|company|fit)\}/g;
const OPTIONAL = /\[\[([^[\]]*)\]\]/g;
const BRACKETS = /\[\[|\]\]/g;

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
  let open = false;
  let openAt = 0;
  for (const m of text.matchAll(BRACKETS)) {
    if (m[0] === ']]' && open && /[\r\n]/.test(text.slice(openAt, m.index))) {
      return {
        ok: false,
        field,
        message: '[[ ]] must open and close on one line.',
      };
    }
    if (m[0] === '[[' ? open : !open) {
      return {
        ok: false,
        field,
        message: `The ${field} has [[ ]] that are nested or do not match.`,
      };
    }
    open = m[0] === '[[';
    openAt = m.index;
  }
  if (open) {
    return {
      ok: false,
      field,
      message: `The ${field} has a [[ without a closing ]].`,
    };
  }
  for (const m of text.matchAll(OPTIONAL)) {
    if (!new RegExp(TOKEN.source).test(m[1])) {
      return {
        ok: false,
        field,
        message: `Each [[ ]] part in the ${field} needs a placeholder.`,
      };
    }
  }
  const outside = text.replace(OPTIONAL, '');
  if (/\{fit\}/.test(outside)) {
    return { ok: false, field, message: '{fit} must sit inside [[ ]].' };
  }
  if (/[{}]/.test(text.replace(TOKEN, ''))) {
    return {
      ok: false,
      field,
      message: `The ${field} has a brace that is not {role}, {name}, {linkedin}, {company} or {fit}.`,
    };
  }
  return { ok: true };
}

export function validateTemplate(t: Template): TemplateValidation {
  const subject = checkField('subject', t.subject, SUBJECT_MAX);
  if (!subject.ok) return subject;
  return checkField('body', t.body, BODY_MAX);
}

function placeholdersIn(text: string): Placeholder[] {
  const found: Placeholder[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const name = m[1] as Placeholder;
    if (!found.includes(name)) found.push(name);
  }
  return found;
}

export function usedPlaceholders(t: Template): Placeholder[] {
  return placeholdersIn(`${t.subject}\n${t.body}`);
}

/** Placeholders outside optional parts: the ones a blank value holds the email for. */
export function requiredPlaceholders(t: Template): Placeholder[] {
  return placeholdersIn(`${t.subject}\n${t.body}`.replace(OPTIONAL, ''));
}

function renderLine(line: string, values: Record<Placeholder, string>): string {
  const fill = (s: string) =>
    s.replace(TOKEN, (_, name: Placeholder) => values[name]);
  let dropped = false;
  const out = line.replace(OPTIONAL, (_, inner: string) => {
    if (placeholdersIn(inner).some((p) => values[p].trim() === '')) {
      dropped = true;
      return '';
    }
    return inner;
  });
  const filled = dropped ? out.replace(/ {2,}/g, ' ').trimStart() : out;
  return fill(filled).replace(/[ \t]+$/, '');
}

export function renderTemplate(
  t: Template,
  values: Record<Placeholder, string>,
): Template {
  // Fill after dropping, so a value holding [[ ]] or {x} is never re-read.
  const render = (s: string) =>
    s
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => renderLine(line, values))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');
  return { subject: render(t.subject).trim(), body: render(t.body) };
}
