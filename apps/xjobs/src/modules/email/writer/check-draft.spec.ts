import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkDraft } from './check-draft';
import type { WriterOutput } from './slots';

const fx = (n: string) => readFileSync(join(__dirname, 'fixtures', n), 'utf8');
const techForms = [
  { code: 'ts', forms: ['TypeScript', 'ts'] },
  { code: 'pg', forms: ['Postgres', 'PostgreSQL'] },
  { code: 'go', forms: ['Go', 'Golang'] },
  { code: 'kafka', forms: ['Kafka'] },
  { code: 'node', forms: ['Node.js', 'node'] },
  { code: 'react', forms: ['React'] },
  { code: 'cpp', forms: ['C++'] },
  { code: 'rust', forms: ['Rust'] },
];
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
  ctx: { tech?: string[]; years?: number } = {},
) =>
  checkDraft(
    { ...base, ...out },
    {
      postText: fx(post),
      extractedTitle: 'Extracted Title',
      tech: ctx.tech ?? ['TypeScript', 'Postgres'],
      techForms,
      years: ctx.years ?? 7,
    },
  );

describe('checkDraft', () => {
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
      'Extracted Title',
    );
    expect(run({}).slots.title).toBe('Extracted Title');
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
          template:
            '"Dev - [Your name] - [years of experience] - {?expected salary}"',
        },
      },
      'required-subject.txt',
    );
    expect(r.hold).toBe('needs_answers');
    expect(r.questions).toContainEqual({
      quote,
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
      fit: 'I use Kafka.',
      questions: [{ quote: 'Send your CV', required: 'yes', why: 'x' }],
    });
    expect(r.hold).toBe('check_failed');
  });

  it('accepts a fit naming exactly the picked tech with the right years', () => {
    const r = run({
      fit: 'With 7 years building TypeScript and PostgreSQL services, I fit the payments work.',
    });
    expect(r.hold).toBeNull();
    expect(r.slots.fit).toContain('TypeScript');
    expect(r.slots.tech).toEqual(['TypeScript', 'Postgres']);
  });

  it('holds check_failed when fit names an unpicked tech', () => {
    expect(run({ fit: 'I know TypeScript, Postgres and Kafka.' }).hold).toBe(
      'check_failed',
    );
  });

  it.each([
    'I know TypeScript and Postgres {name}.',
    'I know TypeScript and Postgres [[well]].',
    'I know TypeScript and Postgres <b>well</b>.',
    'I know TypeScript and Postgres at ___.',
    'I know TypeScript and Postgres [x].',
  ])('holds check_failed on a bracket or blank in the fit: %s', (fit) => {
    expect(run({ fit }).hold).toBe('check_failed');
  });

  it('holds check_failed when fit omits a picked tech', () => {
    expect(run({ fit: 'I know TypeScript well.' }).hold).toBe('check_failed');
  });

  it('names no tech at all when none is picked', () => {
    expect(
      run({ fit: 'I build payment backends.' }, 'en-company.txt', { tech: [] })
        .hold,
    ).toBeNull();
    expect(
      run({ fit: 'I build Kafka backends.' }, 'en-company.txt', { tech: [] })
        .hold,
    ).toBe('check_failed');
  });

  it('ignores common words', () => {
    const r = run({
      fit: 'I go further on TypeScript and Postgres, and the rust of old code, I react fast to what rest of the team needs.',
    });
    expect(r.hold).toBeNull();
  });

  it('counts a capitalised stoplist word as a tech', () => {
    expect(run({ fit: 'I write TypeScript, Postgres and Rust.' }).hold).toBe(
      'check_failed',
    );
  });

  it('treats symbol forms as tech and short plain forms as words', () => {
    expect(run({ fit: 'TypeScript, Postgres and C++.' }).hold).toBe(
      'check_failed',
    );
    expect(
      run({ fit: 'TypeScript and Postgres, nothing to do with ts.' }).hold,
    ).toBeNull();
  });

  it('does not take Node.js for a picked or other form by prefix', () => {
    const r = run({ fit: 'Node.js and Postgres.' }, 'en-company.txt', {
      tech: ['Node.js', 'Postgres'],
    });
    expect(r.hold).toBeNull();
  });

  it('holds check_failed on wrong years', () => {
    expect(run({ fit: '9 years of TypeScript and Postgres.' }).hold).toBe(
      'check_failed',
    );
  });

  it('holds check_failed on a long or multi-line fit', () => {
    expect(run({ fit: 'TypeScript and Postgres.\nMore.' }).hold).toBe(
      'check_failed',
    );
    expect(
      run({ fit: `TypeScript and Postgres ${'x'.repeat(300)}` }).hold,
    ).toBe('check_failed');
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

  it('accepts a bracketed blank whose case differs from the placeholder text', () => {
    const post = 'Subject: Application – [Your Name] – Backend';
    const r = checkDraft(
      {
        ...base,
        requiredSubject: {
          quote: 'Application – [Your Name] – Backend',
          template: 'Application – {name} – Backend',
        },
      },
      { postText: post, extractedTitle: 'T', tech: [], techForms, years: 7 },
    );
    expect(r.hold).toBeNull();
  });

  it('holds check_failed on a capitalised stoplist word at a sentence start', () => {
    expect(
      run({ fit: 'Rust is not needed here. TypeScript and Postgres.' }).hold,
    ).toBe('check_failed');
  });

  it('normalises a blank fit to null', () => {
    const r = run({ fit: '   ' });
    expect(r.slots.fit).toBeNull();
    expect(r.hold).toBeNull();
  });
});
