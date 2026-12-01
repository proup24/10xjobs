import { DEFAULT_TEMPLATE, type Template } from './template.js';

const ok = (name: string, template: Template) => ({
  name,
  template,
  ok: true as const,
});
const bad = (name: string, template: Template, field: 'subject' | 'body') => ({
  name,
  template,
  ok: false as const,
  field,
});

const fine: Template = { subject: 'Hello', body: 'Body' };

export const TEMPLATE_CASES: Array<{
  name: string;
  template: Template;
  ok: boolean;
  field?: 'subject' | 'body';
}> = [
  ok('default template', DEFAULT_TEMPLATE),
  ok('all placeholders', {
    subject: '{role} {name} {linkedin} {company}',
    body: '{role} {name} {linkedin} {company} [[{fit}]]',
  }),
  ok('no placeholders', fine),
  bad(
    'capitalised placeholder in subject',
    { ...fine, subject: '{Role}' },
    'subject',
  ),
  bad('capitalised placeholder in body', { ...fine, body: '{Role}' }, 'body'),
  bad('spaced placeholder', { ...fine, body: '{ role }' }, 'body'),
  bad('unknown placeholder', { ...fine, body: 'Hi {city}' }, 'body'),
  bad(
    'unknown placeholder in subject',
    { ...fine, subject: '{city}' },
    'subject',
  ),
  ok('company outside an optional part', { ...fine, body: 'Hi {company}' }),
  ok('fit inside an optional part', { ...fine, body: '[[{fit}]]' }),
  bad('fit outside an optional part', { ...fine, body: 'Hi {fit}' }, 'body'),
  bad(
    'fit in the subject outside [[ ]]',
    { ...fine, subject: '{fit}' },
    'subject',
  ),
  ok('optional part in the subject', {
    ...fine,
    subject: '{role}[[ at {company}]]',
  }),
  bad('nested [[', { ...fine, body: '[[a {role} [[b {name}]]]]' }, 'body'),
  bad('unbalanced ]]', { ...fine, body: '{role}]]' }, 'body'),
  bad(
    'optional part over two lines',
    { ...fine, body: '[[Hi {name},\nthanks]]' },
    'body',
  ),
  bad('unclosed [[', { ...fine, body: '[[{role}' }, 'body'),
  bad(
    'optional part without a placeholder',
    { ...fine, body: '[[plain]]' },
    'body',
  ),
  bad('empty optional part', { ...fine, subject: '{role}[[]]' }, 'subject'),
  bad('stray ] inside a part', { ...fine, body: '[[a]b {company}]]' }, 'body'),
  bad(
    'a third [ against a part',
    { ...fine, body: '[[[x {company}]]' },
    'body',
  ),
  bad(
    'a third ] against a part',
    { ...fine, body: '[[x {company}]]]' },
    'body',
  ),
  ok('single brackets in plain text', { ...fine, body: '[remote] {role}' }),
  bad('brace in an optional part', { ...fine, body: '[[{role} {x}]]' }, 'body'),
  bad('unclosed brace', { ...fine, body: '{role' }, 'body'),
  bad('stray closing brace', { ...fine, subject: 'role}' }, 'subject'),
  bad('doubled braces', { ...fine, body: '{{role}}' }, 'body'),
  bad('empty subject', { ...fine, subject: '' }, 'subject'),
  bad('whitespace subject', { ...fine, subject: '  \t' }, 'subject'),
  bad('empty body', { ...fine, body: '' }, 'body'),
  bad('whitespace body', { ...fine, body: ' \n ' }, 'body'),
  ok('subject at 200', { ...fine, subject: 'a'.repeat(200) }),
  bad('subject over 200', { ...fine, subject: 'a'.repeat(201) }, 'subject'),
  ok('body at 5000', { ...fine, body: 'a'.repeat(5000) }),
  bad('body over 5000', { ...fine, body: 'a'.repeat(5001) }, 'body'),
  bad('subject with newline', { ...fine, subject: 'a\nb' }, 'subject'),
  // Parity with SQL: JS trim strips U+FEFF (BOM) but not U+0085 (NEL).
  bad('BOM-only subject', { ...fine, subject: '\uFEFF' }, 'subject'),
  bad('BOM-only body', { ...fine, body: '\uFEFF \u3000' }, 'body'),
  ok('NEL-only subject', { ...fine, subject: '\u0085' }),
  ok('NEL-only body', { ...fine, body: '\u0085' }),
];
