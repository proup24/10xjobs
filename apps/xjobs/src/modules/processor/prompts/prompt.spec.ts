import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedOptions } from '../rules/options.testing';
import { modelOutputSchema } from '../schema';
import {
  APPLY_KINDS,
  AUTHOR_RELATIONS,
  JUNK_REASONS,
  NOT_HIRING_REASONS,
  VERDICTS,
} from '../schema/post-extraction';
import {
  postPromptHash,
  postSystemPrompt,
  promptHash,
  systemPrompt,
} from './prompt';
import { POST_PROMPT_HEAD } from './post-system.prompt';
import { SYSTEM_PROMPT } from './system.prompt';

describe('promptHash', () => {
  it('is stable and follows the system prompt', () => {
    expect(promptHash()).toBe(promptHash());
    expect(promptHash()).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('systemPrompt', () => {
  const text = systemPrompt();

  it('holds no personal content or placeholders', () => {
    expect(text).not.toMatch(/^#+\s*Preferences/im);
    for (const bad of ['Morocco', 'criteria.json', '{{', 'batch file'])
      expect(text).not.toContain(bad);
  });

  it('explains verbatim quotes', () => {
    expect(text).toContain('verbatim');
  });

  it('never mentions the listing', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/listing/i);
    expect(SYSTEM_PROMPT).not.toMatch(/fromListing/);
    expect(SYSTEM_PROMPT).not.toMatch(/company name/i);
  });

  it('describes no fallback answers: the generator answers every field', () => {
    expect(text).not.toMatch(/fallback/i);
  });

  it('states what counts as an arrangement and who limiting words bind', () => {
    expect(text).toContain('"flexibility" on its own');
    expect(text).toContain('commuting distance');
    expect(text).toContain('"the position is based in Herndon"');
    expect(text).toContain('"open to PL based candidates"');
    expect(text).toContain('An authorization line is not a place');
    expect(text).toContain('hybrid and remote options');
  });

  it('reads the platform a job is built on as main, in the main section', () => {
    const sentence =
      'When the job is built on a platform or product (Twilio Flex, NetSuite, Salesforce, Shopify, SAP), that platform is `main`; JavaScript or React used to customise it is `must`.';
    const main = text.slice(
      text.indexOf('### `kind: "main"`'),
      text.indexOf('### `kind: "must"'),
    );
    expect(main).toContain(sentence);
    expect(postSystemPrompt()).toContain(sentence);
  });

  it('gives must-have alternatives their own example, not the main one', () => {
    const must = text.slice(text.indexOf('`kind: "must"`'));
    expect(must).toContain('"PostgreSQL or MySQL"');
    expect(must.slice(0, must.indexOf('### `groups`'))).not.toContain(
      'Python, TypeScript or Go',
    );
  });
});

describe('systemPrompt field paths', () => {
  const text = systemPrompt();

  it('mentions every top-level key of the model output', () => {
    const shape = modelOutputSchema(seedOptions()).shape;
    for (const key of Object.keys(shape)) expect(text).toContain(key);
  });

  it('mentions the nested names', () => {
    for (const name of [
      'requirements',
      'technology',
      'importance',
      'domain',
      'groups',
      'lang',
    ])
      expect(text).toContain(name);
  });
});

describe('postSystemPrompt', () => {
  const text = postSystemPrompt();

  it('pins the prompt hashes (update them with every prompt edit)', () => {
    // The facts wrapper and the plain list rule (2026-12-17).
    expect(promptHash()).toBe(
      '5dbe34ff74c94b58ef1b699dc06ef0666c4d283481b5056b8197d6e0a68e1721',
    );
    // A new post hash turns automatic email off until a post eval passes.
    expect(postPromptHash()).toBe(
      'afd3aed2724d4c9d226d558762aee2ec294e50580aa820804985963917d8a847',
    );
  });

  it('only the listing prompt says every language of a plain list is main', () => {
    const rule =
      'each one it asks for is `main`, in a plain skills list too, unless the rules above leave it out';
    const listing = systemPrompt();
    const main = listing.slice(
      listing.indexOf('### `kind: "main"`'),
      listing.indexOf('### `kind: "must"'),
    );
    expect(main).toContain(rule);
    expect(postSystemPrompt()).not.toContain(rule);
  });

  it('only the listing prompt asks for the facts wrapper', () => {
    expect(systemPrompt()).toContain('The answer is `{ "facts": { … } }`');
    expect(systemPrompt()).not.toContain('The top-level keys are');
    expect(postSystemPrompt()).not.toContain('"facts"');
  });

  it('is the post head followed by the listing prompt', () => {
    expect(text.endsWith(`\n\n${SYSTEM_PROMPT}`)).toBe(true);
    expect(text.length).toBeGreaterThan(SYSTEM_PROMPT.length + 2);
  });

  it('ties the links to their kinds, as the document schema does', () => {
    expect(text).toContain(
      '`links` is non-empty exactly when `kinds` has `external_link` or `linkedin_job`.',
    );
  });

  it('has its own hash', () => {
    expect(postPromptHash()).toMatch(/^[0-9a-f]{64}$/);
    expect(postPromptHash()).not.toBe(promptHash());
  });

  it('names every verdict, reason code, apply kind and author relation', () => {
    const head = text.slice(0, text.length - SYSTEM_PROMPT.length);
    for (const code of [
      ...VERDICTS,
      ...NOT_HIRING_REASONS,
      ...JUNK_REASONS,
      ...APPLY_KINDS,
      ...AUTHOR_RELATIONS,
    ])
      expect(head).toContain(`\`${code}\``);
  });

  it('states the owner junk signs and when a relayed role is sure hiring', () => {
    const head = text.slice(0, text.length - SYSTEM_PROMPT.length);
    for (const sign of [
      'job-hunting group',
      'personal mailbox',
      'Hashtags alone',
      'bare titles',
      'relays one employer',
      'hundreds of openings',
      'not a personal mailbox',
      'list of titles at one named employer',
      'not a funnel',
      'Never record a sure `junk`',
    ])
      expect(head).toContain(sign);
    expect(head).not.toMatch(/[\w.+-]+@[\w-]+\.\w+/);
  });

  it('names the fields the model fills for a post', () => {
    const head = text.slice(0, text.length - SYSTEM_PROMPT.length);
    for (const name of [
      'verdict',
      'reason',
      'roles',
      'employer',
      'authorRelation',
      'howToApply',
      'kinds',
      'emailQuote',
      'links',
    ])
      expect(head).toContain(name);
  });
});

describe('hiring scope (schema v5)', () => {
  const prompts = { listing: SYSTEM_PROMPT, post: postSystemPrompt() };

  it.each(Object.entries(prompts))(
    'the %s prompt teaches the four scope kinds and companyLocation',
    (_, text) => {
      for (const kind of ['anywhere', 'stated', 'hinted', 'unstated'])
        expect(text).toContain(`"${kind}"`);
      expect(text).toContain('companyLocation');
      expect(text).toMatch(
        /"Hybrid or remote, Paris" -> [^\n]*\[city Paris, FR\][^\n]*scope unstated/,
      );
      expect(text).not.toContain('placeStrictness');
    },
  );

  it.each(Object.entries(prompts))(
    'the %s prompt reads a worldwide or global location line as anywhere',
    (_, text) => {
      expect(text).toContain(
        'A location line or title that names "Worldwide", "Global" or "Anywhere"',
      );
      expect(text).toContain('never `stated [region GLOBAL]`');
    },
  );

  it('teaches the listing hints in the shared prompt', () => {
    for (const clue of ['401(k)', 'LPA', 'IR35', 'in person'])
      expect(SYSTEM_PROMPT).toContain(clue);
    expect(SYSTEM_PROMPT).toContain(
      'Notice-period or joining wording ("immediate joiners", "notice period of 30 days") is not one of these clues and sets no place',
    );
    expect(SYSTEM_PROMPT).toContain('and so does "CTC" on its own');
    expect(SYSTEM_PROMPT).toContain('Nor is a salary in dollars');
    expect(SYSTEM_PROMPT).toContain(
      'A single pay range for one country, such as a US pay-transparency range, is neither a stated scope nor a hint.',
    );
    expect(SYSTEM_PROMPT).toContain(
      'Any other currency, US dollars and euros included, sets no place',
    );
  });

  it('keeps an authorization line out of the scope', () => {
    expect(SYSTEM_PROMPT).toContain('An authorization line is not a place');
  });

  it('keeps the sibling-borrow rule in the post prompt only', () => {
    expect(POST_PROMPT_HEAD).toContain('Remote / Bengaluru (Hybrid)');
    expect(POST_PROMPT_HEAD).toMatch(/scope hinted \[country IN\]/);
    expect(SYSTEM_PROMPT).not.toContain('Remote / Bengaluru (Hybrid)');
  });
});

describe('post roles', () => {
  it('records every role, software or not (golden case 77)', () => {
    expect(POST_PROMPT_HEAD).toContain(
      'Record every role the post offers, software or not',
    );
    expect(POST_PROMPT_HEAD).toContain('never leave a role out');
  });
});

describe('post place inference', () => {
  it('teaches hinted post places from strong clues only', () => {
    for (const s of [
      '"hinted"',
      'Interview Location',
      'LPA',
      'IR35',
      '401(k)',
      'UAE timings',
      'Remote / Bengaluru (Hybrid)',
    ])
      expect(postSystemPrompt()).toContain(s);
  });

  it('never takes a place from notice-period wording', () => {
    expect(postSystemPrompt()).not.toContain('Notice-period wording -> IN');
  });

  it('never takes a place from "CTC" alone', () => {
    expect(postSystemPrompt()).not.toContain('LPM or CTC terms');
  });

  it('keeps the no-guessing rule with its one named exception', () => {
    expect(POST_PROMPT_HEAD).toContain(
      'Nothing is guessed, inferred from a name or a domain, or composed',
    );
    expect(POST_PROMPT_HEAD).toContain(
      "Where a post's role is, when it does not say",
    );
  });

  it('closes the pay clues to the named terms', () => {
    expect(postSystemPrompt()).not.toContain("a country's own currency");
  });

  it('has no placeHint anywhere', () => {
    expect(POST_PROMPT_HEAD).not.toContain('placeHint');
  });

  it("gives a country's hours its span", () => {
    expect(POST_PROMPT_HEAD).toContain('US Team Shift Overlap');
    expect(POST_PROMPT_HEAD).toContain('US -> -8...-5');
    expect(POST_PROMPT_HEAD).toContain('sets no time zone');
    expect(POST_PROMPT_HEAD).toContain(
      '"label": "US Team Shift Overlap" }`) and sets no place',
    );
    expect(POST_PROMPT_HEAD).not.toContain('US shift overlap');
  });

  it('says hashtags arrive without their # and set nothing for location', () => {
    expect(POST_PROMPT_HEAD).toContain(
      "Hashtags reach you with their '#' removed",
    );
    expect(POST_PROMPT_HEAD).not.toMatch(/#[A-Za-z]/);
    expect(POST_PROMPT_HEAD).toContain('Hashtags are ignored for location');
    expect(POST_PROMPT_HEAD).toContain(
      'They still count for the verdict rules',
    );
  });

  it('names the weak clues that set no place', () => {
    for (const s of ['phone number', 'Company: X (Country)', 'domain'])
      expect(POST_PROMPT_HEAD).toContain(s);
  });

  it('keeps the post-only clues out of the listing prompt', () => {
    expect(SYSTEM_PROMPT).not.toContain('"implied"');
    expect(SYSTEM_PROMPT).not.toContain('`implied`');
    expect(SYSTEM_PROMPT).not.toContain('placeHint');
    expect(SYSTEM_PROMPT).not.toContain('US Team Shift Overlap');
  });

  it('maps stated US statuses to a US work permit', () => {
    for (const s of ['Work Authorization: OPT', 'USC/GC/H1B', 'Non-H1B'])
      expect(SYSTEM_PROMPT).toContain(s);
  });
});

describe('the listing prompt swap', () => {
  afterEach(() => {
    vi.doUnmock('./system.prompt');
    vi.resetModules();
  });

  const KEYS = 'The top-level keys are `position`, `openings`.';
  const MAIN = 'JavaScript or React used to customise it is `must`.';

  it.each([
    ['the keys sentence is reworded', `The keys are \`position\`.\n${MAIN}`],
    ['the keys sentence is repeated', `${KEYS}\n${KEYS}\n${MAIN}`],
    ['the end of the main paragraph is reworded', KEYS],
    ['the end of the main paragraph is repeated', `${KEYS}\n${MAIN}\n${MAIN}`],
  ])('fails at load when %s', async (_, text) => {
    vi.resetModules();
    vi.doMock('./system.prompt', () => ({ SYSTEM_PROMPT: text }));
    await expect(import('./prompt.js')).rejects.toThrow(/exactly once/);
  });
});
