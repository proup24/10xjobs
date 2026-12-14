import { ENGINEERING_ROLE_KINDS } from '@xjobs/database';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PostingInput } from '../models/types';
import { extractionDocumentSchema } from '../schema';
import { fixtureDocument } from '../schema/fixture.testing';
import {
  checkConsistency,
  checkQuotes,
  needsReview,
  normalizeForQuote,
  quoteFinder,
} from './validate';

const input = (description: string): PostingInput => ({
  jobId: 'j',
  title: null,
  description,
  truncated: false,
});

describe('normalizeForQuote', () => {
  it('normalizes quotes, dashes, whitespace and case', () => {
    expect(normalizeForQuote('“Type Script” – x\n\ty')).toBe(
      '"type script" - x y',
    );
  });
});

/** The fixture's own quotes are not in the test inputs; clear them so only the quote under test counts. */
function quietDocument() {
  const doc = fixtureDocument();
  doc.openings[0].quote = '';
  doc.openings[0].scope.quote = '';
  doc.requiredLanguages.value![0].quote = '';
  return doc;
}

describe('normalizeForQuote invisibles', () => {
  it('strips soft hyphens and zero-width spaces and maps double primes', () => {
    expect(normalizeForQuote('Type\u00ADScr\u200Bipt')).toBe('typescript');
    expect(normalizeForQuote('5\u2033')).toBe('5"');
    expect(normalizeForQuote('5\u2032\u2032')).toBe('5"');
  });
});

describe('checkQuotes', () => {
  it('keeps a quote that drops the markdown markers of the input', () => {
    const doc = quietDocument();
    doc.seniority.quote = 'Salary: $120k';
    const r = checkQuotes(doc, input('**Salary:** $120k\n### Requirements'));
    expect(r.quoteFailures).toBe(0);
    expect(r.doc.seniority.quote).toBe('Salary: $120k');
  });

  it('passes a quote found in the input', () => {
    const doc = quietDocument();
    doc.seniority.quote = '5+ years';
    const r = checkQuotes(doc, input('We need 5+ years of experience'));
    expect(r.quoteFailures).toBe(0);
    expect(r.doc.seniority.quote).toBe('5+ years');
  });

  it('matches curly quotes against straight ones', () => {
    const doc = quietDocument();
    doc.seniority.quote = '“TypeScript”';
    expect(
      checkQuotes(doc, input('we use "TypeScript" daily')).quoteFailures,
    ).toBe(0);
  });

  it('clears a quote that is not in the input and downgrades the fact', () => {
    const doc = quietDocument();
    doc.seniority.quote = 'made up';
    const r = checkQuotes(doc, input('nothing here'));
    expect(r.quoteFailures).toBe(1);
    expect(r.doc.seniority).toMatchObject({ quote: '', confidence: 'unsure' });
    expect(doc.seniority.quote).toBe('made up');
  });
});

describe('checkQuotes on openings', () => {
  it('clears a scope quote that is not in the input and downgrades the opening', () => {
    const doc = quietDocument();
    doc.openings[0].quote = 'Remote';
    doc.openings[0].scope.quote = '401(k) match';
    const r = checkQuotes(doc, input('Remote role'));
    expect(r.quoteFailures).toBe(1);
    expect(r.doc.openings[0]).toMatchObject({
      quote: 'Remote',
      confidence: 'unsure',
      scope: { kind: 'stated', quote: '' },
    });
  });

  it('keeps a sure opening whose scope places are quoted by the scope', () => {
    const doc = quietDocument();
    doc.openings[0].scope.quote = 'Remote in EMEA';
    const r = checkQuotes(doc, input('Remote in EMEA'));
    expect(r.quoteFailures).toBe(0);
    expect(r.doc.openings[0].confidence).toBe('sure');
  });

  it('downgrades an opening whose scope places have no quote at all', () => {
    const r = checkQuotes(quietDocument(), input('anything'));
    expect(r.doc.openings[0].confidence).toBe('unsure');
  });

  it('downgrades an anywhere scope with nothing quoted for it', () => {
    const doc = quietDocument();
    doc.openings[0].scope = { kind: 'anywhere', places: [], quote: '' };
    const r = checkQuotes(doc, input('anything'));
    expect(r.doc.openings[0].confidence).toBe('unsure');
  });

  it('keeps an anywhere scope sure when its words are quoted', () => {
    const doc = quietDocument();
    doc.openings[0].scope = {
      kind: 'anywhere',
      places: [],
      quote: 'work from anywhere in the world',
    };
    const r = checkQuotes(
      doc,
      input('You can work from anywhere in the world'),
    );
    expect(r.quoteFailures).toBe(0);
    expect(r.doc.openings[0].confidence).toBe('sure');
  });

  it('clears an unsupported company quote without downgrading anything', () => {
    const doc = quietDocument();
    doc.openings[0].scope.quote = 'Remote in EMEA';
    doc.companyLocation = {
      places: [{ kind: 'country', code: 'DE' }],
      quote: 'offices in Berlin',
    };
    const r = checkQuotes(doc, input('Remote in EMEA'));
    expect(r.quoteFailures).toBe(1);
    expect(r.doc.companyLocation.quote).toBe('');
    expect(r.doc.openings[0].confidence).toBe('sure');
  });
});

describe('checkQuotes haystack', () => {
  it('a quote from the company name alone is not found', () => {
    const doc = quietDocument();
    doc.seniority.quote = 'Initech Holdings';
    // A stored job row still carries a company name; the input must not.
    const posting = {
      ...input('We hire engineers.'),
      companyName: 'Initech Holdings',
    } as PostingInput;
    const r = checkQuotes(doc, posting);
    expect(r.quoteFailures).toBe(1);
    expect(r.doc.seniority).toMatchObject({ quote: '', confidence: 'unsure' });
  });
});

describe('checkQuotes without a quote', () => {
  it('downgrades an Opus fact with a value and no quote', () => {
    const doc = quietDocument();
    doc.seniority.quote = '';
    const r = checkQuotes(doc, input('x'));
    expect(r.quoteFailures).toBe(0);
    expect(r.doc.seniority.confidence).toBe('unsure');
  });

  it('leaves an unestablished Opus fact alone', () => {
    const doc = quietDocument();
    doc.yearsRequired.value = null;
    doc.yearsRequired.quote = '';
    expect(checkQuotes(doc, input('x')).doc.yearsRequired.confidence).toBe(
      'sure',
    );
  });
});

const requirement = (
  code: string,
  kind: 'main' | 'must' | 'nice',
  importance: number,
  quote = '',
  confidence: 'sure' | 'unsure' = 'sure',
) => ({
  technology: { text: code, code },
  kind,
  importance,
  domain: null,
  years: null,
  quote,
  confidence,
  group: null,
});

describe('checkQuotes per requirement', () => {
  it('clears only the requirement whose quote is not in the posting', () => {
    const doc = quietDocument();
    doc.techStack.value = {
      requirements: [
        requirement('python', 'main', 9, 'strong Python'),
        requirement('go', 'must', 6, 'made-up Go'),
      ],
      groups: [],
    };
    const r = checkQuotes(doc, input('We want strong Python skills'));
    expect(r.quoteFailures).toBe(1);
    const [python, go] = r.doc.techStack.value!.requirements;
    expect(python).toEqual(doc.techStack.value.requirements[0]);
    expect(go).toMatchObject({ quote: '', confidence: 'unsure' });
  });
});

describe('schema rules the validation relies on', () => {
  it('rejects fromUtc > toUtc', () => {
    const doc = fixtureDocument();
    doc.openings[0].timezones = [{ fromUtc: 5, toUtc: 1, label: 'x' }];
    expect(extractionDocumentSchema.safeParse(doc).success).toBe(false);
  });
  it('rejects an unstated scope with places', () => {
    const doc = fixtureDocument();
    doc.openings[0].scope.kind = 'unstated';
    expect(extractionDocumentSchema.safeParse(doc).success).toBe(false);
  });
});

const ENG = new Set(['backend_engineer']);

describe('checkConsistency', () => {
  it('downgrades arrangement and openings when they disagree', () => {
    const doc = fixtureDocument();
    doc.arrangement.value = 'remote';
    doc.openings[0].arrangements = ['hybrid'];
    const out = checkConsistency(doc, ENG);
    expect(out.arrangement.confidence).toBe('unsure');
    expect(out.openings[0].confidence).toBe('unsure');
  });

  it('downgrades a remote-only opening that has office places, keeping the document', () => {
    const doc = fixtureDocument();
    doc.openings[0].places = [{ kind: 'country', code: 'FR' }];
    const out = checkConsistency(doc, ENG);
    expect(out.openings[0].confidence).toBe('unsure');
    expect(out.openings[0].places).toEqual([{ kind: 'country', code: 'FR' }]);
    expect(extractionDocumentSchema.safeParse(out).success).toBe(true);
  });

  it('keeps a hybrid-or-remote opening with office places sure', () => {
    const doc = fixtureDocument();
    doc.arrangement.value = 'unstated';
    doc.openings[0].arrangements = ['hybrid', 'remote'];
    doc.openings[0].places = [{ kind: 'country', code: 'FR' }];
    expect(checkConsistency(doc, ENG).openings[0].confidence).toBe('sure');
  });

  it('accepts an unstated arrangement', () => {
    const doc = fixtureDocument();
    doc.arrangement.value = 'unstated';
    doc.openings[0].arrangements = ['hybrid'];
    expect(checkConsistency(doc, ENG).arrangement.confidence).toBe('sure');
  });

  it('downgrades a non-engineering flag with an engineering role kind', () => {
    const doc = fixtureDocument();
    doc.isSoftwareEngineeringRole.value = false;
    doc.position.value = { roleKind: 'backend_engineer', title: 't' };
    const out = checkConsistency(doc, ENG);
    expect(out.isSoftwareEngineeringRole.confidence).toBe('unsure');
    expect(out.position.confidence).toBe('unsure');
  });

  it('downgrades an engineering flag with a non-engineering role kind', () => {
    const doc = fixtureDocument();
    doc.position.value = { roleKind: 'support', title: 't' };
    const out = checkConsistency(doc, ENG);
    expect(out.isSoftwareEngineeringRole.confidence).toBe('unsure');
    expect(out.position.confidence).toBe('unsure');
  });
});

describe('checkConsistency engineering role kinds', () => {
  it('downgrades an engineering flag on a role kind outside the set', () => {
    const doc = fixtureDocument();
    doc.isSoftwareEngineeringRole.value = true;
    doc.position.value = { roleKind: 'devrel', title: 't' };
    const out = checkConsistency(doc, ENG);
    expect(out.isSoftwareEngineeringRole.confidence).toBe('unsure');
    expect(out.position.confidence).toBe('unsure');
  });

  it('leaves an engineering flag on a role kind in the set unchanged', () => {
    const doc = fixtureDocument();
    doc.isSoftwareEngineeringRole.value = true;
    doc.position.value = { roleKind: 'backend_engineer', title: 't' };
    expect(checkConsistency(doc, ENG)).toEqual(doc);
  });

  it('does not import the Position enum', () => {
    const source = readFileSync(join(__dirname, 'validate.ts'), 'utf8');
    expect(source).not.toContain('Position');
    expect(source).not.toContain('common/enums');
  });
});

describe('needsReview', () => {
  it('is true for an unsure seniority', () => {
    const doc = fixtureDocument();
    doc.seniority.confidence = 'unsure';
    expect(needsReview(doc)).toBe(true);
  });
  it('needsReview ignores what conflicts used to flag', () => {
    const doc = fixtureDocument();
    Object.assign(doc, {
      conflicts: [{ field: 'x', ingestValue: 1, extractedValue: 2 }],
    });
    expect(needsReview(doc)).toBe(false);
  });
  it('is false otherwise', () => {
    expect(needsReview(fixtureDocument())).toBe(false);
  });
  it('is true for an unsure main requirement', () => {
    const doc = fixtureDocument();
    doc.techStack.value = {
      requirements: [requirement('python', 'main', 9, '', 'unsure')],
      groups: [],
    };
    expect(needsReview(doc)).toBe(true);
  });
  it('is false when only a nice requirement is unsure', () => {
    const doc = fixtureDocument();
    doc.techStack.value = {
      requirements: [
        requirement('python', 'main', 9),
        requirement('docker', 'nice', 2, '', 'unsure'),
      ],
      groups: [],
    };
    expect(needsReview(doc)).toBe(false);
  });
  it('needsReview is false when only engagement is unsure', () => {
    const doc = fixtureDocument();
    doc.engagement.confidence = 'unsure';
    expect(needsReview(doc)).toBe(false);
  });
  it('is true for an unsure isSoftwareEngineeringRole', () => {
    const doc = fixtureDocument();
    doc.isSoftwareEngineeringRole.confidence = 'unsure';
    expect(needsReview(doc)).toBe(true);
  });
});

describe('checkConsistency with the seeded engineering role kinds', () => {
  it('ai_training with isSoftwareEngineeringRole true is not marked unsure', () => {
    const doc = fixtureDocument();
    doc.isSoftwareEngineeringRole.value = true;
    doc.position.value = { roleKind: 'ai_training', title: 'AI Trainer' };
    const out = checkConsistency(doc, new Set(ENGINEERING_ROLE_KINDS));
    expect(out.isSoftwareEngineeringRole.confidence).not.toBe('unsure');
    expect(out.position.confidence).not.toBe('unsure');
  });
});

describe('quoteFinder ignoreEmphasis', () => {
  const cases: [string, string, boolean][] = [
    ['**Company:** Joblet-AI', 'Company: Joblet-AI', true],
    [
      '**REMOTE OPPORTUNITY | FORWARD DEPLOYED ENGINEER (FDE) **',
      'REMOTE OPPORTUNITY | FORWARD DEPLOYED ENGINEER (FDE)',
      true,
    ],
    ["### What You'll Do", "What You'll Do", true],
    ['**Company:** Joblet-AI', '**Company:** Joblet-AI', true],
    ['We are #hiring now', 'We are hiring now', true],
    ['Company: Joblet-AI', 'Company: Acme', false],
    ['email first_last@acme.io', 'first_last@acme.io', true],
    ['We need strong C experience', 'strong C# experience', false],
    ['Senior F# engineer', 'Senior F engineer', false],
    ['We use C# and .NET', 'We use C# and .NET', true],
  ];
  it.each(cases)('%j holds %j: %s', (text, quote, found) => {
    expect(quoteFinder(text, { ignoreEmphasis: true })(quote)).toBe(found);
  });

  it('does not fold by default (a marker inside the quote span is not found today)', () => {
    expect(quoteFinder('**Company:** Joblet-AI')('Company: Joblet-AI')).toBe(
      false,
    );
    expect(
      quoteFinder('### Role\n**Location:** Remote')('Role Location: Remote'),
    ).toBe(false);
  });

  it('does not fold _ or backticks', () => {
    const found = quoteFinder('use __bold__ and `code`', {
      ignoreEmphasis: true,
    });
    expect(found('use bold and code')).toBe(false);
  });

  it('never finds a quote that is empty after folding', () => {
    const found = quoteFinder('**Company:** Joblet-AI', {
      ignoreEmphasis: true,
    });
    expect(found('**')).toBe(false);
    expect(found(' ### ')).toBe(false);
  });
});
