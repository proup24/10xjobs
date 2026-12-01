import { TEMPLATE_CASES } from './template.cases.js';
import {
  DEFAULT_TEMPLATE,
  renderTemplate,
  requiredPlaceholders,
  usedPlaceholders,
  validateTemplate,
} from './template.js';

describe('DEFAULT_TEMPLATE', () => {
  it('has the agreed text', () => {
    expect(DEFAULT_TEMPLATE.subject).toBe(
      'Application to {role}[[ at {company}]]',
    );
    expect(DEFAULT_TEMPLATE.body).toBe(
      [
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
      'company',
      'fit',
      'linkedin',
      'name',
    ]);
  });
});

describe('requiredPlaceholders', () => {
  it('skips optional parts', () => {
    expect(requiredPlaceholders(DEFAULT_TEMPLATE)).toEqual([
      'role',
      'linkedin',
      'name',
    ]);
  });
});

describe('refusals', () => {
  const fine = { subject: 'S', body: 'B' };
  it('refuses {fit} outside [[ ]]', () => {
    expect(validateTemplate({ ...fine, body: '{fit}' })).toEqual({
      ok: false,
      field: 'body',
      message: '{fit} must sit inside [[ ]].',
    });
  });
  it('refuses nested [[', () => {
    expect(validateTemplate({ ...fine, body: '[[{role}[[{name}]]]]' }).ok).toBe(
      false,
    );
  });
  it('refuses an unbalanced ]]', () => {
    expect(validateTemplate({ ...fine, body: '{role}]]' }).ok).toBe(false);
  });
  it('refuses an optional part with no placeholder', () => {
    expect(validateTemplate({ ...fine, body: '[[hello]]' }).ok).toBe(false);
  });
});

describe('renderTemplate', () => {
  const values = {
    role: 'Engineer',
    name: 'Sam',
    linkedin: 'https://li/sam',
    company: 'Acme',
    fit: 'I build backends.',
  };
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
  it('renders the default with company and fit', () => {
    const r = renderTemplate(DEFAULT_TEMPLATE, values);
    expect(r.subject).toBe('Application to Engineer at Acme');
    expect(r.body).toContain('the Engineer position at Acme you posted');
    expect(r.body).toContain(
      'I build backends. Based on your needs, I believe I can bring real value to Acme.',
    );
  });
  it('drops the company part when company is blank', () => {
    const r = renderTemplate(DEFAULT_TEMPLATE, {
      ...values,
      role: 'Backend Engineer',
      company: '',
    });
    expect(r.subject).toBe('Application to Backend Engineer');
    expect(r.body).toContain('position you posted on LinkedIn.');
    expect(r.body).toContain('\nI build backends.\n');
  });
  it('keeps no leading space when the first part of a line is dropped', () => {
    const r = renderTemplate(DEFAULT_TEMPLATE, { ...values, fit: '' });
    expect(r.body).toContain(
      '\n\nBased on your needs, I believe I can bring real value to Acme.\n',
    );
  });
  it("keeps the user's own spacing outside the dropped part", () => {
    const t = { subject: 'S', body: '  Indented  [[ at {company}]]  line,  x' };
    expect(renderTemplate(t, { ...values, company: '' }).body).toBe(
      '  Indented line,  x',
    );
    expect(renderTemplate(t, values).body).toBe(
      '  Indented   at Acme  line,  x',
    );
  });
  it('drops a line left empty', () => {
    const r = renderTemplate(DEFAULT_TEMPLATE, {
      ...values,
      company: '',
      fit: '  ',
    });
    expect(r.body).toContain('LinkedIn.\n\nI have attached');
    expect(r.body).not.toMatch(/^\s+$/m);
  });
  it('treats CRLF like LF so a dropped line is tidied', () => {
    const r = renderTemplate(
      { subject: 'S', body: 'a\r\n[[{fit}]] \r\n\r\n\r\nb' },
      { role: 'R', name: 'N', linkedin: 'L', company: 'C', fit: '' },
    );
    expect(r.body).toBe('a\n\nb');
  });
});
