import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkDraft } from './check-draft';
import type { WriterOutput } from './slots';

const fx = (n: string) => readFileSync(join(__dirname, 'fixtures', n), 'utf8');
const base: WriterOutput = {
  company: null,
  titleAsPosted: null,
  requiredSubject: null,
  fit: null,
  questions: [],
};
const run = (
  out: Partial<WriterOutput>,
  post = 'en-company.txt',
  ctx: { tech?: string[]; extractedTitle?: string } = {},
) =>
  checkDraft(
    { ...base, ...out },
    {
      postText: fx(post),
      extractedTitle: ctx.extractedTitle ?? 'Backend Engineer',
      tech: ctx.tech ?? ['TypeScript', 'Postgres'],
    },
  );

describe('checkDraft', () => {
  it('refuses a company that carries the post markdown markers', () => {
    const ctx = {
      postText: '**Company:** Joblet-AI',
      extractedTitle: 'Backend Engineer',
      tech: [],
    };
    const r = checkDraft({ ...base, company: '**Joblet-AI**' }, ctx);
    expect(r.slots.company).toBeNull();
    // Control: the same name without markers is kept.
    expect(
      checkDraft({ ...base, company: 'Joblet-AI' }, ctx).slots.company,
    ).toBe('Joblet-AI');
  });

  it('keeps a company found in the post', () => {
    const r = run({ company: 'Northwind Labs' });
    expect(r.slots.company).toBe('Northwind Labs');
    expect(r.hold).toBeNull();
  });

  it('drops a company not in the post', () => {
    const r = run({ company: 'Globex' });
    expect(r.slots.company).toBeNull();
    expect(r.hold).toBeNull();
  });

  it('uses the title as posted, else falls back to the extracted title', () => {
    expect(run({ titleAsPosted: 'Senior Backend Engineer' }).slots.title).toBe(
      'Senior Backend Engineer',
    );
    expect(run({ titleAsPosted: 'Staff Wizard' }).slots.title).toBe(
      'Backend Engineer',
    );
    expect(run({}).slots.title).toBe('Backend Engineer');
  });

  it("falls back when the title as posted is another role's (Backend vs Frontend)", () => {
    const post =
      'We are hiring a Senior Backend Engineer and a Frontend Engineer.';
    const check = (titleAsPosted: string, extractedTitle: string) =>
      checkDraft(
        { ...base, titleAsPosted },
        { postText: post, extractedTitle, tech: [] },
      ).slots.title;
    expect(check('Frontend Engineer', 'Senior Backend Engineer')).toBe(
      'Senior Backend Engineer',
    );
    // Seniority words aside, the extracted title's role words are all there.
    expect(check('Senior Backend Engineer', 'Lead Backend Engineer')).toBe(
      'Senior Backend Engineer',
    );
  });

  it('caps the title and the company to one short line', () => {
    const long = 'Backend Engineer '.repeat(10).trim();
    const post = `Acme hires a ${long}. Acme\nLabs`;
    const r = checkDraft(
      { ...base, titleAsPosted: long, company: 'x'.repeat(81) },
      {
        postText: `${post} ${'x'.repeat(81)}`,
        extractedTitle: 'Backend Engineer',
        tech: [],
      },
    );
    expect(r.slots.title).toBe('Backend Engineer');
    expect(r.slots.company).toBeNull();
    expect(
      checkDraft(
        { ...base, company: 'Acme\nLabs' },
        {
          postText: post,
          extractedTitle: 'Backend Engineer',
          tech: [],
        },
      ).slots.company,
    ).toBeNull();
  });

  it('holds needs_answers on a required question', () => {
    const r = run(
      {
        questions: [
          { quote: 'salary expectations', required: 'yes', why: 'asked' },
        ],
      },
      'required-questions.txt',
    );
    expect(r.hold).toBe('needs_answers');
    expect(r.questions).toHaveLength(1);
  });

  it('does not hold on an optional question', () => {
    const r = run(
      {
        questions: [
          { quote: 'salary expectations', required: 'unsure', why: 'asked' },
        ],
      },
      'required-questions.txt',
    );
    expect(r.hold).toBeNull();
  });

  it('downgrades an unquoted question', () => {
    const r = run({
      questions: [{ quote: 'Not in the post', required: 'yes', why: 'x' }],
    });
    expect(r.questions[0]!.required).toBe('unsure');
    expect(r.hold).toBeNull();
  });

  it('holds needs_answers on a {?} blank and saves it as a required question', () => {
    const quote =
      '"Dev - [Your name] - [years of experience] - [expected salary]"';
    const r = run(
      {
        requiredSubject: {
          quote,
          template: '"Dev - {name} - {years} - {?expected salary}"',
        },
      },
      'required-subject.txt',
    );
    expect(r.hold).toBe('needs_answers');
    // Stored without its quotation marks: the subject line itself.
    expect(r.slots.requiredSubject).toEqual({
      quote: quote.slice(1, -1),
      template: 'Dev - {name} - {years} - {?expected salary}',
    });
    expect(r.questions).toContainEqual({
      quote: quote.slice(1, -1),
      required: 'yes',
      why: 'subject blank: expected salary',
    });
  });

  it('accepts a required subject with only known placeholders', () => {
    const r = run(
      {
        requiredSubject: {
          quote: 'Dev - [Your name] - [years of experience]',
          template: 'Dev - {name} - {years}',
        },
      },
      'required-subject.txt',
    );
    expect(r.hold).toBeNull();
    expect(r.slots.requiredSubject?.template).toBe('Dev - {name} - {years}');
  });

  it('holds check_failed when the subject quote is not in the post', () => {
    const r = run({
      requiredSubject: { quote: 'Invented subject', template: '{name}' },
    });
    expect(r.hold).toBe('check_failed');
    expect(r.slots.requiredSubject).toBeNull();
  });

  it('holds check_failed when the template changes the quote wording', () => {
    const r = run(
      {
        requiredSubject: {
          quote: 'Dev - [Your name] - [years of experience]',
          template: 'Engineer - {name} - {years}',
        },
      },
      'required-subject.txt',
    );
    expect(r.hold).toBe('check_failed');
  });

  it('check_failed beats needs_answers', () => {
    const r = run({
      requiredSubject: { quote: 'Invented subject', template: '{name}' },
      questions: [{ quote: 'Send your CV', required: 'yes', why: 'x' }],
    });
    expect(r.hold).toBe('check_failed');
  });

  it('keeps the picked tech on the draft', () => {
    const r = run({ fit: 'I build TypeScript and Postgres services.' });
    expect(r.slots.tech).toEqual(['TypeScript', 'Postgres']);
  });

  // The fit line is the writer's, unchecked (owner, 2026-12-02): no vocabulary,
  // years or shape check holds it.
  it.each([
    // 2026-12-02 on dev: the position is a vocabulary term ("Fullstack").
    'As a Fullstack Engineer with 3 years of experience, I can bring React to your SFCC Full Stack Developer role.',
    'I know TypeScript, Postgres and Kafka.',
    'I know TypeScript well.',
    '9 years of TypeScript and Postgres, React 18 and a team of 5.',
    'My skills in dashboards and tests fit the role.',
    'I know TypeScript and Postgres at ___ <b>well</b> [x].',
    'TypeScript and Postgres.\nMore.',
    `TypeScript and Postgres ${'x'.repeat(300)}`,
  ])('keeps the fit as written: %s', (fit) => {
    const r = run({ fit });
    expect(r.hold).toBeNull();
    expect(r.slots.fit).toBe(fit);
  });

  it('allows a null fit', () => {
    expect(run({ fit: null }).hold).toBeNull();
  });

  it('holds check_failed when the template drops the quote wording', () => {
    const quote = 'Dev - [Your name] - [years of experience]';
    for (const template of ['Dev', '{name}']) {
      const r = run(
        { requiredSubject: { quote, template } },
        'required-subject.txt',
      );
      expect(r.hold).toBe('check_failed');
    }
  });

  it('holds check_failed when the subject keeps its introducing words', () => {
    const r = run(
      {
        requiredSubject: {
          quote:
            'with the subject "Dev - [Your name] - [years of experience] - [expected salary]"',
          template:
            'with the subject "Dev - {name} - {years} - {?expected salary}"',
        },
      },
      'required-subject.txt',
    );
    expect(r.hold).toBe('check_failed');
    expect(r.slots.requiredSubject).toBeNull();
  });

  it.each([
    ['curly quotes', '\u201c', '\u201d'],
    ['guillemets', '\u00ab ', ' \u00bb'],
  ])('strips one pair of enclosing %s', (_label, open, close) => {
    const inner = 'Application - [Your Name] - Backend';
    const r = checkDraft(
      {
        ...base,
        requiredSubject: {
          quote: `${open}${inner}${close}`,
          template: `${open}Application - {name} - Backend${close}`,
        },
      },
      {
        postText: `Objet : ${open}${inner}${close}`,
        extractedTitle: 'T',
        tech: [],
      },
    );
    expect(r.hold).toBeNull();
    expect(r.slots.requiredSubject).toEqual({
      quote: inner,
      template: 'Application - {name} - Backend',
    });
  });

  it('holds check_failed when the template drops a blank', () => {
    const r = run(
      {
        requiredSubject: {
          quote: 'Dev - [Your name] - [expected salary]',
          template: 'Dev - {name} - ',
        },
      },
      'required-subject.txt',
    );
    expect(r.hold).toBe('check_failed');
  });

  it('holds check_failed when the blanks are out of place', () => {
    const r = run(
      {
        requiredSubject: {
          quote: 'Dev - [Your name] - [years of experience]',
          template: 'Dev - {name} {years} - ',
        },
      },
      'required-subject.txt',
    );
    expect(r.hold).toBe('check_failed');
  });

  it('accepts an all-blank subject', () => {
    const r = checkDraft(
      {
        ...base,
        requiredSubject: { quote: '[Your name]', template: '{name}' },
      },
      {
        postText: 'Use [Your name] as the title of your email.',
        extractedTitle: 'T',
        tech: [],
      },
    );
    expect(r.hold).toBeNull();
  });

  it('accepts a capitalised bracketed blank between en dashes', () => {
    const post = 'Subject: Application – [Your Name] – Backend';
    const r = checkDraft(
      {
        ...base,
        requiredSubject: {
          quote: 'Application – [Your Name] – Backend',
          template: 'Application – {name} – Backend',
        },
      },
      { postText: post, extractedTitle: 'T', tech: [] },
    );
    expect(r.hold).toBeNull();
  });

  it('normalises a blank fit to null', () => {
    const r = run({ fit: '   ' });
    expect(r.slots.fit).toBeNull();
    expect(r.hold).toBeNull();
  });
});
