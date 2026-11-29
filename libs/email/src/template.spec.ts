import { TEMPLATE_CASES } from './template.cases.js';
import {
  DEFAULT_TEMPLATE,
  renderTemplate,
  usedPlaceholders,
  validateTemplate,
} from './template.js';

describe('DEFAULT_TEMPLATE', () => {
  it('has the agreed text', () => {
    expect(DEFAULT_TEMPLATE.subject).toBe('Application to {role}');
    expect(DEFAULT_TEMPLATE.body).toBe(
      [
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
    );
  });
});

describe('validateTemplate', () => {
  it.each(TEMPLATE_CASES)('$name', ({ template, ok, field }) => {
    const result = validateTemplate(template);
    expect(result.ok).toBe(ok);
    if (!result.ok) {
      expect(result.field).toBe(field);
      expect(result.message).toBeTruthy();
    }
  });
});

describe('usedPlaceholders', () => {
  it('lists the default template placeholders once, in first-use order', () => {
    expect(usedPlaceholders(DEFAULT_TEMPLATE)).toEqual([
      'role',
      'linkedin',
      'name',
    ]);
  });
});

describe('renderTemplate', () => {
  const values = { role: 'Engineer', name: 'Sam', linkedin: 'https://li/sam' };
  it('replaces every occurrence in both fields', () => {
    expect(
      renderTemplate(
        { subject: '{role} {role}', body: '{name}/{name} {linkedin}' },
        values,
      ),
    ).toEqual({
      subject: 'Engineer Engineer',
      body: 'Sam/Sam https://li/sam',
    });
  });
  it('leaves text without braces unchanged', () => {
    const t = { subject: 'Hi', body: 'Plain' };
    expect(renderTemplate(t, values)).toEqual(t);
  });
  it('does not re-expand placeholder-looking values', () => {
    expect(
      renderTemplate(
        { subject: '{role} {name}', body: 'x' },
        { ...values, role: '{name}' },
      ).subject,
    ).toBe('{name} Sam');
  });
});
