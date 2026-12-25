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
    // The listing prompt is SYSTEM_PROMPT with the facts wrapper (2026-12-17).
    expect(promptHash()).toBe(
      '4eeb20e73ddf6055d480fdd3f2c8e769ef7a7c854617f5b1cde3707e8be11804',
    );
    // A new post hash turns automatic email off until a post eval passes.
    expect(postPromptHash()).toBe(
      '143b11e16f074aa189d0f48dd7eb5917bd09ff3ecb88c852d29877c8c0d58a0f',
    );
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
      'When the way to apply is such a mailbox, a company the post describes but does not name ("a multinational e-commerce company headquartered in the UK") counts as no employer.',
      'A recruiter, job board or job platform that describes its client without naming it and gives an apply link or an address at its own domain stays `hiring`, as the third-party recruiter rule below says.',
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
        /"Hybrid or remote, Paris" -> [^\n]*\[city Paris, FR\][^\n]*scope stated \[city Paris, FR\]/,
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

  it.each(Object.entries(prompts))(
    'the %s prompt reads a place preference as a clue, never as stated',
    (_, text) => {
      expect(text).toContain('preferably US-based');
      expect(text).toMatch(/preferred[^\n]*hinted/);
      expect(text).toContain('US location is preferred but not mandatory');
      expect(text).toContain('EU is a priority');
      expect(text).toContain(
        'A country or region the posting only prefers is never `"stated"`, even in a location line',
      );
    },
  );

  it.each(Object.entries(prompts))(
    'the %s prompt reads C2C or W2 and pay across one country as clues',
    (_, text) => {
      expect(text).toContain('("C2C or W2", "W2 / C2C") -> US');
      expect(text).toContain(
        '("base pay range that applies consistently across Spain") -> that country',
      );
      expect(text).not.toContain('is neither a stated scope nor a hint');
    },
  );

  it.each(Object.entries(prompts))(
    'the %s prompt reads one preference for several places as one clue',
    (_, text) => {
      expect(text).toContain(
        '"US or Canada preferred" -> `"hinted"` [country US, country CA]',
      );
      expect(text).toContain(
        'Apart from a preference, clues naming two different countries set none',
      );
    },
  );

  it.each(Object.entries(prompts))(
    'the %s prompt reads a preference that welcomes people from elsewhere as anywhere',
    (_, text) => {
      const line = (start: string) =>
        text.split('\n').find((l) => l.startsWith(start));
      expect(line('- `"anywhere"`:')).toContain(
        '"candidates elsewhere are welcome"',
      );
      const preference = line('- A place that is only preferred');
      expect(preference).toContain(
        'the preference sets nothing and the scope is `"anywhere"`',
      );
      expect(preference).toContain('"Not mandatory" alone welcomes nobody');
    },
  );

  it.each(Object.entries(prompts))(
    'the %s prompt never lets welcoming words undo a stated place',
    (_, text) => {
      const anywhere = text
        .split('\n')
        .find((l) => l.startsWith('- `"anywhere"`:'));
      expect(anywhere).toContain(
        'only when the posting states no place; they never undo a stated one: "Remote (US)" with "all candidates are welcome" -> `scope stated [country US]`',
      );
      expect(text).toContain(
        'A stated place or an `"anywhere"` scope always wins over a clue',
      );
    },
  );

  it.each(Object.entries(prompts))(
    'the %s prompt never takes a country from the currency of a pay range',
    (_, text) =>
      expect(text).toMatch(
        /- Pay or a pay range stated across[^\n]*a currency is not a named country: "PLN 20K - 25K" sets no place/,
      ),
  );

  it.each(Object.entries(prompts))(
    'the %s prompt never makes a preferred place the office',
    (_, text) =>
      expect(text).toContain(
        '"Hybrid, London preferred" -> `{ ["hybrid"], [], scope unstated }`',
      ),
  );

  it.each(Object.entries(prompts))(
    'the %s prompt sets no place from a clue that names two countries',
    (_, text) =>
      expect(text).toContain(
        '"401(k) or RRSP programs with Company Match" names the US and Canada',
      ),
  );

  it.each(Object.entries(prompts))(
    'the %s prompt reads a city next to Remote as stated',
    (_, text) =>
      expect(text).toMatch(
        /- `"stated"`:[^\n]*"Remote - Bengaluru", "Chicago \(remote\)"/,
      ),
  );

  it.each(Object.entries(prompts))(
    'the %s prompt never sets a hinted scope without its words',
    (_, text) =>
      expect(text).toContain(
        'A clue always carries its words in `scope.quote`',
      ),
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
      'a pay-transparency line that names no country',
    );
    expect(SYSTEM_PROMPT).toContain(
      'Any other currency, US dollars and euros included, sets no place',
    );
  });

  it('keeps an authorization line out of the scope', () => {
    expect(SYSTEM_PROMPT).toContain('An authorization line is not a place');
  });
});

describe('one place rule', () => {
  it('limits remote by the role place, whatever the arrangement', () => {
    expect(SYSTEM_PROMPT).toContain(
      '"Hybrid or remote, Paris" -> `{ ["hybrid", "remote"], [city Paris, FR], scope stated [city Paris, FR] }`',
    );
    expect(SYSTEM_PROMPT).toContain('"Location: Kochi, Kerala / Remote"');
    expect(SYSTEM_PROMPT).not.toContain(
      'a place given with them is the office, and the scope stays',
    );
    expect(SYSTEM_PROMPT).not.toMatch(
      /Toronto, Ontario \(Hybrid\/Remote\)"[^\n]*scope unstated/,
    );
  });

  it('lets remote terms of its own set the scope', () => {
    for (const s of [
      'Remote applicants across India welcome',
      'overlap with Dubai hours',
      'Portuguese timezone-friendly',
      'Hybrid in Toronto or remote within Canada',
    ])
      expect(SYSTEM_PROMPT).toContain(s);
  });

  it('tells company offices across countries from offices in one', () => {
    expect(SYSTEM_PROMPT).toContain('our offices in Milan and London');
    expect(SYSTEM_PROMPT).toContain('across our Czech offices');
  });

  it('reads a preferred city as a limit, a preferred country as a clue', () => {
    expect(SYSTEM_PROMPT).toContain('"New York preferred"');
    expect(SYSTEM_PROMPT).toContain('Remote, preferably US-based');
    expect(SYSTEM_PROMPT).toContain(
      '"Hybrid, London preferred" -> `{ ["hybrid"], [], scope unstated }`',
    );
    expect(SYSTEM_PROMPT).toContain('Interview Location: Pune'); // still a hinted clue
    expect(SYSTEM_PROMPT).toContain(
      'an interview city is not a preferred city',
    );
    expect(SYSTEM_PROMPT).toContain(
      '`"hinted"` (except a preferred city, which is `"stated"`, below)',
    );
  });

  it('sets nothing from a preferred time zone and no place from a time zone', () => {
    expect(SYSTEM_PROMPT).toContain('EU timezone overlap is preferred');
    expect(SYSTEM_PROMPT).toContain('U.S.-hours escalation point');
    expect(SYSTEM_PROMPT).toContain('Shift: 2:00 PM – 11:00 PM IST');
    expect(SYSTEM_PROMPT).toContain(
      'A preferred one: "Fully remote ... EU timezone overlap is preferred"',
    );
    expect(SYSTEM_PROMPT).not.toContain('so it is required: "Fully remote');
    expect(SYSTEM_PROMPT).toContain(
      '"We offer flexible hours" set neither a time zone nor a place',
    );
    expect(SYSTEM_PROMPT).toContain('"Work Timings: 1 PM – 10 PM"');
  });

  it('reads a required flexibility as a time zone condition', () => {
    expect(SYSTEM_PROMPT).toContain('a flexibility the role offers');
    expect(SYSTEM_PROMPT).toContain('"must be flexible to work US hours"');
    expect(SYSTEM_PROMPT).toContain(
      '"flexibility to shift some hours toward US Central time for more overlap"',
    );
    expect(SYSTEM_PROMPT).toContain(
      'disagree (except for the role kind, which `position` settles),',
    );
    expect(SYSTEM_PROMPT).toContain('name no zone, country or city');
    expect(SYSTEM_PROMPT).not.toContain(
      'A duty or a flexibility is not a condition',
    );
  });

  it("reads hours named after a city as that city's offset", () => {
    expect(SYSTEM_PROMPT).toContain('"Dubai hours"');
    expect(SYSTEM_PROMPT).toContain('"Work Timings: 1 PM – 10 PM"'); // still sets nothing
    expect(SYSTEM_PROMPT).toContain("take that city's offset and set no place");
    expect(SYSTEM_PROMPT).toContain(
      'A line that names no zone, country or city ("overlap with the client\'s team") sets no time zone',
    );
  });

  it('places a role by offices in two or more countries', () => {
    expect(SYSTEM_PROMPT).toContain('offices in two or more countries');
    expect(SYSTEM_PROMPT).toContain(
      '"Remote, Koblenz oder Wecker (Luxemburg)" -> `{ ["remote", "onsite"], [city Koblenz, DE, city Wecker, LU], scope stated [city Koblenz, DE, city Wecker, LU] }`',
    );
  });

  it('gives the Leidos example its full opening', () => {
    expect(SYSTEM_PROMPT).toContain(
      '-> `{ ["remote", "hybrid"], [city Scott AFB, US, city Fort Meade, US], scope stated [city Scott AFB, US, city Fort Meade, US] }`',
    );
  });

  it('does not narrow remote by a perk office, a candidate office option or a narrower location line', () => {
    expect(SYSTEM_PROMPT).toContain(
      'An office named only among the benefits ("Oficinas pet-friendly en el centro de Barcelona y Madrid") is not a place named for the role and never limits the remote hire',
    );
    expect(SYSTEM_PROMPT).not.toContain('perk or benefit');
    expect(SYSTEM_PROMPT).toContain(
      'Below country level (a city, a metro area, "local to" a named office) a place the employer prefers limits the remote hire',
    );
    expect(SYSTEM_PROMPT).toContain(
      'an office the candidate may use "if preferred" is not one (see "scope")',
    );
    expect(SYSTEM_PROMPT).toContain(
      'so does the employer preferring candidates willing to work at an office ("Strong preference for candidates willing to work a hybrid schedule on-site at the client’s McLean, VA office")',
    );
    expect(SYSTEM_PROMPT).toContain(
      'only an office offered as the candidate\'s own option ("office if preferred", "if you prefer") limits nothing',
    );
    expect(SYSTEM_PROMPT).toContain(
      'A list of places the hire may work from, wider than a country location line,',
    );
    expect(SYSTEM_PROMPT).toContain(
      'Such a list is never an authorization line: "authorized to work in India" sets no scope (see "Authorization lines").',
    );
    expect(SYSTEM_PROMPT).toContain(
      'Pay "for any location" in each country counts; pay ranges for named cities, or a city location line, set no wider place.',
    );
    expect(SYSTEM_PROMPT).toContain(
      '"Location: could be fully remote (Central London office if preferred)" -> `{ ["remote"], [], scope unstated }`, London in `companyLocation`',
    );
    expect(SYSTEM_PROMPT).toContain(
      'Who prefers decides: a place the employer prefers ("New York preferred", "Our ideal applicant is based in Seattle") limits the remote hire, and so does',
    );
    expect(SYSTEM_PROMPT).toContain(
      '"Location: France" with "You must be legally eligible to work from France, Belgium or Spain" -> `{ ["unstated"], [country FR, country BE, country ES], scope stated [country FR, country BE, country ES] }`',
    );
    expect(SYSTEM_PROMPT).toContain(
      '"Location: Canada" with pay for "US employees (any location)" and "Canadian employees (any location)" -> `{ ["unstated"], [country CA, country US], scope stated [country CA, country US] }`',
    );
  });

  it('keeps remote beside a commuting distance', () => {
    expect(SYSTEM_PROMPT).toContain(
      '"primarily remote; must live within commuting distance to Scott AFB, IL or Ft. Meade, MD" -> `{ ["remote", "hybrid"]',
    );
  });

  it('gives conflicting places, not a time-zone welcome, as the unsure example', () => {
    expect(SYSTEM_PROMPT).toContain(
      'a "Location: Remote, Germany" line and a later "candidates must be based in Poland"',
    );
    expect(SYSTEM_PROMPT).not.toContain('a templated "based in <place>" intro');
  });

  it('reads staffing hashtags as tags, even run together', () => {
    expect(SYSTEM_PROMPT).toContain('#c2c, #w2');
    expect(SYSTEM_PROMPT).toContain('"W2Jobs C2CJobs"');
  });

  it('holds the rules moved from the post head', () => {
    for (const s of [
      'Remote / Bengaluru (Hybrid)',
      'US Team Shift Overlap',
      'US -> -8...-5',
      'UAE timings (GST)',
      'Company: X (Country)',
      'phone number',
      '.pk',
    ])
      expect(SYSTEM_PROMPT).toContain(s);
    expect(SYSTEM_PROMPT).toMatch(
      /[Hh]ashtags[^\n]*no place[^\n]*no `workAuthorization` requirement[^\n]*no `sponsorship`/,
    );
  });

  it('keeps a role place limited when remote is only considered', () => {
    expect(SYSTEM_PROMPT).toContain(
      '"Riyadh (On-site preferred; remote candidates considered)" -> `{ ["onsite", "remote"], [city Riyadh, SA], scope stated [city Riyadh, SA] }`',
    );
  });

  it('lets only a preferred place give way to a welcome', () => {
    expect(SYSTEM_PROMPT).toContain(
      'The one exception is a place that is only preferred: a preferred city or country followed by words welcoming people from elsewhere is `"anywhere"` (see "Hints")',
    );
  });

  it('reads "ideally" as a preference only when said of the time zone', () => {
    expect(SYSTEM_PROMPT).toContain('said of the time zone itself');
    expect(SYSTEM_PROMPT).toContain('"ideally" is said of the place');
  });

  it('keeps a place given for another role on that role', () => {
    expect(SYSTEM_PROMPT).toContain('belongs to that role only');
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
    expect(POST_PROMPT_HEAD).toContain('"Hints"');
  });

  it('closes the pay clues to the named terms', () => {
    expect(postSystemPrompt()).not.toContain("a country's own currency");
  });

  it('has no placeHint anywhere', () => {
    expect(POST_PROMPT_HEAD).not.toContain('placeHint');
  });

  it('says hashtags arrive without their #', () => {
    expect(POST_PROMPT_HEAD).toContain(
      "Hashtags reach you with their '#' removed",
    );
    expect(POST_PROMPT_HEAD).not.toMatch(/#[A-Za-z]/);
    expect(POST_PROMPT_HEAD).toContain(
      'They still count for the verdict rules',
    );
  });

  it('keeps the post-only clues out of the listing prompt', () => {
    expect(SYSTEM_PROMPT).not.toContain('"implied"');
    expect(SYSTEM_PROMPT).not.toContain('`implied`');
    expect(SYSTEM_PROMPT).not.toContain('placeHint');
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

  it.each([
    ['reworded', 'The keys are `position`, `openings`.'],
    ['repeated', `${KEYS}\n${KEYS}`],
  ])('fails at load when the keys sentence is %s', async (_, text) => {
    vi.resetModules();
    vi.doMock('./system.prompt', () => ({ SYSTEM_PROMPT: text }));
    await expect(import('./prompt.js')).rejects.toThrow(/exactly once/);
  });
});

describe('one location rulebook', () => {
  it('keeps no location rule in the post head', () => {
    for (const s of [
      'scope',
      'timezones',
      'companyLocation',
      '"hinted"',
      '"stated"',
      'US Team Shift Overlap',
      'Remote / Bengaluru',
    ])
      expect(POST_PROMPT_HEAD).not.toContain(s);
    expect(POST_PROMPT_HEAD).not.toMatch(/^#+ .*(where|location|place)/im);
    expect(POST_PROMPT_HEAD).toContain(
      "Hashtags reach you with their '#' removed",
    );
    expect(POST_PROMPT_HEAD).toContain(
      'They still count for the verdict rules',
    );
  });
  it('has each moved rule once in the shared prompt', () => {
    for (const s of [
      'US Team Shift Overlap',
      'UAE timings (GST)',
      'Company: X (Country)',
    ])
      expect(SYSTEM_PROMPT.split(s).length - 1).toBeGreaterThanOrEqual(1);
    expect(
      postSystemPrompt().split('"label": "US Team Shift Overlap"').length - 1,
    ).toBe(1);
  });
  it('keeps the post facts-for-all-roles rule', () => {
    expect(POST_PROMPT_HEAD).toContain(
      'Facts the post states for all roles go on every role',
    );
  });
});

describe('one role-kind rule', () => {
  const ROLE_KIND_WORDS = [
    'roleKind',
    'tech_lead',
    'qa_manual',
    'ai_engineer',
    'ml_engineer',
    'fullstack_engineer',
    'backend_engineer',
  ];
  it('keeps no role-kind rule in the post head', () => {
    for (const w of ROLE_KIND_WORDS) expect(POST_PROMPT_HEAD).not.toContain(w);
    expect(POST_PROMPT_HEAD).not.toMatch(/^#+ .*role kind/im);
  });
  it('decides by duties when given, else by the title kind word', () => {
    expect(SYSTEM_PROMPT).toContain('"Forward Deployed Engineer"');
    expect(SYSTEM_PROMPT).toContain('"AI Engineering Backend Senior"');
    expect(SYSTEM_PROMPT).toContain('"Full Stack Tech Lead"');
    for (const s of [
      'the duties decide, not the title',
      'a kind word in the title decides',
      'a lead whose duties are mostly leading engineers is `tech_lead`',
      'These kinds have their own rule; when the posting describes the work, the duties still decide:',
      "the role kind stays `sure` when they decide against the title's kind. A title such as",
      'A tester or testing title without the word "Engineer" ("QA Tester", "QA / Software Testing Intern", "Web App Tester") whose posting names no test automation is `qa_manual`, not a software engineering role.',
      'Only a title with the word "Engineer" ("QA Engineer (Manual)") is `qa_engineer` this way, a software engineering role, even when the posting names no test automation and its duties are manual or exploratory testing: here the title decides.',
    ])
      expect(SYSTEM_PROMPT).toContain(s);
  });
  it.each([
    ['tech lead', '"Technical Lead"'],
    ['AI/ML', '"AI/ML"'],
    ['manual QA', '`qa_manual`'],
    ['product consultant', 'Denodo, IBM MQ'],
  ])('has the %s rule once, in the shared prompt', (_n, s) => {
    expect(SYSTEM_PROMPT.split(s).length - 1).toBe(1);
  });
  it('splits ml_engineer from ai_engineer by main duties', () => {
    for (const s of [
      '"AI" and "AI/ML" in a title do not choose between `ai_engineer` and `ml_engineer`',
      'the larger share of the duties decides',
      '"explore and integrate LLMs"',
      '"Machine Learning Engineer"',
      '"Generative AI Engineer"',
      'names neither model-training nor LLM skills stays `ai_engineer`',
      'the larger share of the skills decides: mostly model-training skills make it `ml_engineer`, mostly LLM-application skills `ai_engineer`',
      'OpenAI or Anthropic APIs, LangChain, LangGraph, vector stores',
      'An even split between `ml_engineer` and `ai_engineer` is still `sure`',
    ])
      expect(SYSTEM_PROMPT).toContain(s);
    expect(SYSTEM_PROMPT).not.toContain(
      'unless its work or skills are training models',
    );
  });
  it('no longer says "never from the title" without the title fallback', () => {
    expect(SYSTEM_PROMPT).not.toContain('never from the title');
  });
});
