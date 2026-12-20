import { describe, expect, it } from 'vitest';
import { loadPostGolden } from '../golden/posts/golden-posts';
import { ExtractionInvalidError } from '../models/errors';
import type { ModelCallMeta, PostingInput } from '../models/types';
import type { Vocabulary } from '../repositories/vocab.repository';
import { roleKeys } from '../rules/role-key';
import { buildPostInput } from '../rules/post-input';
import { shareWithEmail } from '../rules/post-input.testing';
import { MemoryVocabRepository } from '../testing/fakes';
import { DESCRIPTION, generatorOutput } from '../testing/generator-output';
import type { PostModelOutput } from '../schema/post-extraction';
import { FactAssembler } from './fact-assembler.service';
import { PostAssembler } from './post-assembler.service';

const meta: ModelCallMeta = {
  model: 'm',
  providerRequestId: null,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  costUsd: 0,
  latencyMs: 0,
};

const POST_TEXT = `We are hiring. Acme is hiring. Send your CV to Jobs@Acme.com. ${DESCRIPTION}`;
const LINKS_BLOCK = 'Links in the post:\npress@acme.com\njobs@acme.com';
const input: PostingInput = {
  jobId: 'j',
  title: null,
  description: `${POST_TEXT}\n\n${LINKS_BLOCK}`,
  truncated: false,
};
const links = {
  emails: ['jobs@acme.com'],
  linkedinJobIds: ['4111111111'],
  urls: ['https://boards.greenhouse.io/acme/jobs/1'],
};

type Role = PostModelOutput['roles'][number];

function role(
  over: Partial<Role['howToApply']> = {},
  title = 'Backend Engineer',
): Role {
  const base = generatorOutput() as unknown as Role;
  return {
    ...base,
    position: {
      ...base.position,
      value: { roleKind: 'backend_engineer', title },
    },
    employer: { name: 'Acme', quote: 'Acme is hiring' },
    authorRelation: 'employer',
    howToApply: {
      kinds: ['email'],
      email: 'Jobs@Acme.com.',
      emailQuote: 'Send your CV to Jobs@Acme.com',
      links: [],
      quote: 'Send your CV to Jobs@Acme.com',
      ...over,
    },
  } as Role;
}

function output(...roles: Role[]): PostModelOutput {
  return {
    verdict: {
      value: 'hiring',
      reason: 'hiring',
      quote: 'We are hiring',
      confidence: 'sure',
    },
    roles,
  };
}

describe('PostAssembler', () => {
  const assembler = new PostAssembler(new FactAssembler());
  let vocabulary: Vocabulary;
  const run = async (
    o: PostModelOutput,
    i = input,
    l = links,
    text = POST_TEXT,
  ) => {
    vocabulary ??= await new MemoryVocabRepository().snapshot();
    return assembler.assemble(o, meta, i, text, l, vocabulary);
  };
  const invalidPath = async (
    o: PostModelOutput,
    i = input,
    l = links,
    text = POST_TEXT,
  ) => {
    const error = await run(o, i, l, text).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ExtractionInvalidError);
    return (error as ExtractionInvalidError).path;
  };

  it('accepts a noisy email and stores it as it is in links', async () => {
    const out = await run(output(role()));
    expect(out.doc.roles[0].howToApply.email).toBe('jobs@acme.com');
    expect(out.doc.roles[0].title).toBe('Backend Engineer');
    expect(out.roles).toHaveLength(1);
    expect(out.doc.models).toEqual({ generator: 'm' });
  });

  it('stores no placeHint on a role', async () => {
    const out = await run(output(role()));
    expect(out.doc.roles[0]).not.toHaveProperty('placeHint');
  });

  it('throws on an email that is not in the post links', async () => {
    const o = output(role({ email: 'press@acme.com' }));
    expect(await invalidPath(o)).toBe('roles.0.howToApply.email');
  });

  it('throws when the email quote is not in the text', async () => {
    const o = output(role({ emailQuote: 'Write to jobs@acme.com today' }));
    expect(await invalidPath(o)).toBe('roles.0.howToApply.emailQuote');
  });

  it('throws when the email quote does not contain the email', async () => {
    const o = output(role({ emailQuote: 'We are hiring' }));
    expect(await invalidPath(o)).toBe('roles.0.howToApply.emailQuote');
  });

  it('throws on a link that is not in the post links', async () => {
    const o = output(role({ links: ['https://acme.com/careers'] }));
    expect(await invalidPath(o)).toBe('roles.0.howToApply.links.0');
  });

  it('accepts listed links and a LinkedIn job url with a listed id', async () => {
    const o = output(
      role({
        kinds: ['email', 'external_link', 'linkedin_job'],
        links: [
          'https://boards.greenhouse.io/acme/jobs/1',
          'https://www.linkedin.com/jobs/view/4111111111',
        ],
      }),
    );
    const out = await run(o);
    expect(out.doc.roles[0].howToApply.links).toHaveLength(2);
    const bad = output(
      role({ links: ['https://www.linkedin.com/jobs/view/999'] }),
    );
    expect(await invalidPath(bad)).toBe('roles.0.howToApply.links.0');
  });

  it('does not accept a trailing-slash difference', async () => {
    const o = output(
      role({ links: ['https://boards.greenhouse.io/acme/jobs/1/'] }),
    );
    expect(await invalidPath(o)).toBe('roles.0.howToApply.links.0');
  });

  it('throws when the verdict quote is not in the text', async () => {
    const o = output(role());
    o.verdict.quote = 'We are not in the post';
    expect(await invalidPath(o)).toBe('verdict.quote');
  });

  it('assembles a junk output with no roles', async () => {
    const out = await run({
      verdict: {
        value: 'junk',
        reason: 'funnel',
        quote: 'We are hiring',
        confidence: 'sure',
      },
      roles: [],
    });
    expect(out.doc.roles).toEqual([]);
    expect(out.roles).toEqual([]);
    expect(out.quoteFailures).toBe(0);
  });

  it('accepts an email found only in a sharer added text', async () => {
    const job = {
      id: 'j',
      closed: false,
      title: null,
      descriptionText: null,
      kind: 'post' as const,
      postSources: [shareWithEmail],
    };
    const built = buildPostInput(job);
    const o = output(
      role({
        email: 'jobs@acme.com',
        emailQuote: 'DM me or email jobs@acme.com',
        quote: 'DM me or email jobs@acme.com',
      }),
    );
    o.verdict.quote = 'Acme is hiring';
    o.roles[0].employer.quote = 'Acme is hiring';
    const out = await run(o, built.input, built.links, built.postText);
    expect(out.doc.roles[0].howToApply.email).toBe('jobs@acme.com');
  });

  it('keys roles by roleKeys of their titles, in order', async () => {
    const out = await run(
      output(role({}, 'Backend Engineer'), role({}, 'Backend Engineer')),
    );
    expect(out.doc.roles.map((r) => r.roleKey)).toEqual(
      roleKeys(['Backend Engineer', 'Backend Engineer']),
    );
    expect(out.roles).toHaveLength(2);
  });

  it("each role's arrangement comes from its own openings", async () => {
    const withOpening = (arrangement: string): Role => {
      const r = role();
      return {
        ...r,
        openings: [{ ...r.openings[0], arrangements: [arrangement] }],
      } as Role;
    };
    const out = await run(output(withOpening('remote'), withOpening('onsite')));
    expect(out.roles.map((r) => r.doc.arrangement.value)).toEqual([
      'remote',
      'onsite',
    ]);
  });

  it('counts and clears a role quote that is not in the text', async () => {
    const o = output(role({ quote: 'Apply via carrier pigeon' }));
    const out = await run(o);
    expect(out.doc.roles[0].howToApply.quote).toBe('');
    expect(out.quoteFailures).toBe(1);
  });

  it('clears and counts an employer quote that is not in the text', async () => {
    const o = output(role());
    o.roles[0].employer.quote = 'Globex is hiring';
    const out = await run(o);
    expect(out.doc.roles[0].employer.quote).toBe('');
    expect(out.doc.roles[0].employer.name).toBeNull();
    expect(out.quoteFailures).toBe(1);
  });

  it('drops and counts an employer name that is not in the post text', async () => {
    const o = output(role());
    o.roles[0].employer = { name: 'Globex', quote: 'Acme is hiring' };
    const out = await run(o);
    expect(out.doc.roles[0].employer).toEqual({
      name: null,
      quote: 'Acme is hiring',
    });
    expect(out.quoteFailures).toBe(1);
  });

  it('keeps an employer name found in the text, normalised as quotes are', async () => {
    const o = output(role());
    o.roles[0].employer = { name: '  ACME ', quote: 'Acme is hiring' };
    const out = await run(o);
    expect(out.doc.roles[0].employer.name).toBe('  ACME ');
    expect(out.quoteFailures).toBe(0);
  });

  it('a null employer name with a failed quote counts the quote once', async () => {
    const o = output(role());
    o.roles[0].employer = { name: null, quote: 'Globex is hiring' };
    const out = await run(o);
    expect(out.doc.roles[0].employer).toEqual({ name: null, quote: '' });
    expect(out.quoteFailures).toBe(1);
  });

  it('throws when the email quote is empty but an email is set', async () => {
    const o = output(role({ emailQuote: '' }));
    expect(await invalidPath(o)).toBe('roles.0.howToApply.emailQuote');
  });

  it('does not take an email quote from the links block', async () => {
    const text = 'We are hiring. Acme is hiring.';
    const o = output(role({ emailQuote: 'jobs@acme.com' }));
    expect(
      await invalidPath(
        o,
        { ...input, description: `${text}\n\n${LINKS_BLOCK}` },
        links,
        text,
      ),
    ).toBe('roles.0.howToApply.emailQuote');
  });

  it('does not take the verdict quote from the links block', async () => {
    const o = output(role());
    o.verdict.quote = 'Links in the post:';
    expect(await invalidPath(o)).toBe('verdict.quote');
  });

  it('throws on an empty verdict quote', async () => {
    const o = output(role());
    o.verdict.quote = '';
    expect(await invalidPath(o)).toBe('verdict.quote');
  });

  it('rejects an email quote that holds only a longer address', async () => {
    const text = `${POST_TEXT} Write hr.jobs@acme.com`;
    const o = output(role({ emailQuote: 'Write hr.jobs@acme.com' }));
    expect(
      await invalidPath(o, { ...input, description: text }, links, text),
    ).toBe('roles.0.howToApply.emailQuote');
  });

  it.each([
    ['Mail:-jobs@acme.com', 'jobs@acme.com'],
    ['Email:- jobs@acme.com', 'jobs@acme.com'],
    ['(.hr@acme.io)', 'hr@acme.io'],
  ])('accepts the quote %s with the clean address', async (quote, email) => {
    const text = `${POST_TEXT} ${quote}`;
    const o = output(role({ email, emailQuote: quote }));
    const out = await run(
      o,
      { ...input, description: text },
      { ...links, emails: [email] },
      text,
    );
    expect(out.doc.roles[0].howToApply.email).toBe(email);
  });

  it('names the role when a listing fact is invalid', async () => {
    const o = output(role(), role());
    (o.roles[1] as unknown as Record<string, unknown>).seniority = {
      value: 'wizard',
      quote: '',
      confidence: 'sure',
    };
    const error = (await run(o).catch((e: unknown) => e)) as Error & {
      path: string;
    };
    expect(error).toBeInstanceOf(ExtractionInvalidError);
    expect(error.path.startsWith('roles.1.')).toBe(true);
    expect(error.message).toContain('roles.1.');
  });

  describe('markdown posts', () => {
    // Golden post #80 (index 80): bold labels and ### headings.
    const case80 = loadPostGolden()[80];
    const text80 = case80.sources[0].text ?? '';
    const input80: PostingInput = {
      jobId: 'j',
      title: null,
      description: text80,
      truncated: false,
    };
    const noLinks = { emails: [], linkedinJobIds: [], urls: [] };
    const employerRun = (name: string) => {
      const o = output(
        role({ email: null, emailQuote: '', kinds: ['unstated'], quote: '' }),
      );
      o.verdict.quote = 'Company: Joblet-AI';
      o.roles[0].employer = { name, quote: 'Company: Joblet-AI' };
      return run(o, input80, noLinks, text80);
    };

    it('is golden post #80', () => {
      expect(case80.rawItemId).toBe('01a2020e-82e4-716c-a3d6-bb071505c668');
      expect(text80).toContain('**Company:** Joblet-AI');
    });

    it('assembles #80 with a verdict quote written without the markers', async () => {
      const o = output(
        role({ email: null, emailQuote: '', kinds: ['unstated'], quote: '' }),
      );
      o.verdict.quote = 'Company: Joblet-AI';
      await expect(run(o, input80, noLinks, text80)).resolves.toBeDefined();
    });

    it('still throws on a verdict quote of markers only', async () => {
      const o = output();
      o.verdict.quote = '**';
      expect(await invalidPath(o, input80, noLinks, text80)).toBe(
        'verdict.quote',
      );
    });

    it('drops an employer name that carries markers, and keeps a plain one', async () => {
      const marked = await employerRun('**Joblet-AI**');
      const plain = await employerRun('Joblet-AI');
      expect(marked.doc.roles[0].employer).toEqual({
        name: null,
        quote: 'Company: Joblet-AI',
      });
      expect(plain.doc.roles[0].employer).toEqual({
        name: 'Joblet-AI',
        quote: 'Company: Joblet-AI',
      });
      expect(marked.quoteFailures - plain.quoteFailures).toBe(1);
    });

    it('accepts an email quote without markers and finds an underscore address', async () => {
      const text = '**Email:** first_last@acme.io\nWe are hiring';
      const i: PostingInput = { ...input80, description: text };
      const o = output(
        role({
          email: 'first_last@acme.io',
          emailQuote: 'Email: first_last@acme.io',
          quote: 'Email: first_last@acme.io',
        }),
      );
      o.roles[0].employer = { name: null, quote: '' };
      const out = await run(
        o,
        i,
        { emails: ['first_last@acme.io'], linkedinJobIds: [], urls: [] },
        text,
      );
      expect(out.doc.roles[0].howToApply.email).toBe('first_last@acme.io');
    });
  });
});
