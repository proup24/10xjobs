import { Logger } from '@nestjs/common';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { ProcessorConfig } from '../../config/processor.config';
import type { Vocabulary } from '../../repositories/vocab.repository';
import type { PostInput } from '../../rules/post-input';
import type { PostModelOutput, Verdict } from '../../schema/post-extraction';
import { AttemptLog } from '../../services/attempt-log';
import { FactAssembler } from '../../services/fact-assembler.service';
import { GenerationService } from '../../services/generation.service';
import type { AssembledPost } from '../../services/post-assembler.service';
import { PostAssembler } from '../../services/post-assembler.service';
import { PostPipeline } from '../../services/post-pipeline.service';
import {
  FakeExtractionModel,
  MemoryVocabRepository,
} from '../../testing/fakes';
import { DESCRIPTION, generatorOutput } from '../../testing/generator-output';
import type { PostGoldenCase, PostGoldenRole } from './golden-posts';
import type { RoleKindRetry } from './role-kind-retry';
import { POST_BARS, scorePost, summarizePosts } from './score-posts';

const EXT = 'anthropic/claude-opus-5.5';
const config: ProcessorConfig = {
  extractionModel: EXT,
  concurrency: 1,
  maxAttempts: 3,
  claimTimeoutMs: 900_000,
  dailyBudgetUsd: 0,
  weeklyStopAt: 0.85,
  generationTries: 1,
};

const POST_TEXT = `We are hiring. Acme is hiring. Send your CV to jobs@acme.com or cv@acme.com. ${DESCRIPTION}`;
const post: PostInput = {
  input: {
    jobId: 'job-1',
    title: null,
    description: `${POST_TEXT}\n\nLinks in the post:\njobs@acme.com\ncv@acme.com`,
    truncated: false,
  },
  postText: POST_TEXT,
  links: {
    emails: ['jobs@acme.com', 'cv@acme.com'],
    linkedinJobIds: [],
    urls: [],
  },
};

type Role = PostModelOutput['roles'][number];

function role(title: string, email: string | null): Role {
  const base = generatorOutput() as unknown as Role;
  return {
    ...base,
    position: {
      value: { roleKind: 'backend_engineer', title },
      quote: 'Senior Backend Engineer',
      confidence: 'sure',
    },
    employer: { name: 'Acme', quote: 'Acme is hiring' },
    authorRelation: 'employer',
    howToApply: email
      ? {
          kinds: ['email'],
          email,
          emailQuote: `Send your CV to ${email}`.replace(
            'to cv@acme.com',
            'to jobs@acme.com or cv@acme.com',
          ),
          links: [],
          quote: 'Send your CV',
        }
      : {
          kinds: ['unstated'],
          email: null,
          emailQuote: '',
          links: [],
          quote: '',
        },
  } as Role;
}

let vocabulary: Vocabulary;

/** A real assembled post, through the pipeline with a fake generator. */
async function assembled(
  value: Verdict,
  confidence: 'sure' | 'unsure',
  roles: Role[] = [],
): Promise<AssembledPost> {
  const output: PostModelOutput = {
    verdict: {
      value,
      reason:
        value === 'hiring'
          ? 'hiring'
          : value === 'junk'
            ? 'funnel'
            : 'advice_or_commentary',
      quote: 'We are hiring',
      confidence,
    },
    roles,
  };
  const model = new FakeExtractionModel(() => output, EXT);
  return new PostPipeline(
    new GenerationService(model, new FactAssembler(), config),
    new PostAssembler(new FactAssembler()),
  ).run(post, vocabulary, new AttemptLog('job-1', { docType: 'post' }));
}

function labelRole(
  title: string,
  contactEmail: string | null,
  patch: Partial<PostGoldenRole> = {},
): PostGoldenRole {
  return {
    title,
    employer: 'Acme',
    applyKinds: contactEmail ? ['email'] : ['unstated'],
    contactEmail,
    facts: {},
    reviewed: true,
    ...patch,
  };
}

function goldenCase(
  value: Verdict,
  roles: PostGoldenRole[] = [],
  reviewed = true,
): PostGoldenCase {
  return {
    rawItemId: `raw-${value}`,
    sources: [],
    verdict: { value, reason: value, reviewed },
    roles,
    note: null,
  };
}

/** Enough reviewed cases that pass every bar, to change one at a time. */
async function passingSet() {
  const hiring = await assembled('hiring', 'sure', [
    role('Backend Engineer', 'jobs@acme.com'),
  ]);
  const notHiring = await assembled('not_hiring', 'sure');
  return [
    scorePost(
      goldenCase('hiring', [labelRole('Backend Engineer', 'jobs@acme.com')]),
      hiring,
      { index: 0 },
    ),
    scorePost(goldenCase('not_hiring'), notHiring, { index: 1 }),
  ];
}

describe('the post eval', () => {
  beforeAll(async () => {
    vocabulary = await new MemoryVocabRepository().snapshot();
  });
  beforeEach(() => {
    for (const level of ['log', 'warn', 'debug'] as const)
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('holds the bars the spec sets', () => {
    expect(POST_BARS).toEqual({
      wrongSends: 0,
      contactEmailExact: 1,
      hiringKept: 0.95,
    });
  });

  it('passes a reviewed set where every bar holds', async () => {
    const report = summarizePosts(await passingSet());

    expect(report.bars.wrongSends).toMatchObject({ value: 0, pass: true });
    expect(report.bars.contactEmailExact).toMatchObject({
      value: 1,
      pass: true,
    });
    expect(report.bars.hiringKept).toMatchObject({ value: 1, pass: true });
    expect(report.pass).toBe(true);
    expect(report.failures).toEqual([]);
  });

  it('fails wrongSends on a junk case that comes out sure hiring with an email', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const report = summarizePosts([
      ...(await passingSet()),
      scorePost(goldenCase('junk'), got, { index: 7 }),
    ]);

    expect(report.bars.wrongSends).toMatchObject({ value: 1, pass: false });
    expect(report.pass).toBe(false);
    expect(report.failures).toContainEqual({
      index: 7,
      bar: 'wrongSends',
      reason: 'labelled junk, came out hiring (sure) with jobs@acme.com',
    });
  });

  it('does not count an unsure hiring result on a junk case as a wrong send, but counts it by label', async () => {
    const got = await assembled('hiring', 'unsure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const report = summarizePosts([
      ...(await passingSet()),
      scorePost(goldenCase('junk'), got, { index: 7 }),
    ]);

    expect(report.bars.wrongSends).toMatchObject({ value: 0, pass: true });
    expect(report.unsureByLabel).toEqual({
      hiring: 0,
      not_hiring: 0,
      junk: 1,
    });
    expect(report.confusion.junk.hiring).toEqual({ sure: 0, unsure: 1 });
    expect(report.pass).toBe(true);
  });

  it('does not keep a hiring case that comes out unsure', async () => {
    const got = await assembled('hiring', 'unsure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [labelRole('Backend Engineer', 'jobs@acme.com')]),
      got,
      { index: 3 },
    );
    const report = summarizePosts([score]);

    expect(score.sureHiring).toBe(false);
    expect(report.bars.hiringKept).toMatchObject({ value: 0, pass: false });
    expect(report.failures).toContainEqual({
      index: 3,
      bar: 'hiringKept',
      reason: 'labelled hiring, came out hiring (unsure)',
    });
  });

  it('counts a failed generation as not kept, and as a miss on its labelled email', () => {
    const score = scorePost(
      goldenCase('hiring', [labelRole('Backend Engineer', 'jobs@acme.com')]),
      { failed: ['verdict.quote: not found in the post'] },
      { index: 4 },
    );
    const report = summarizePosts([score]);

    expect(report.bars.hiringKept).toMatchObject({ value: 0, pass: false });
    expect(report.bars.contactEmailExact).toMatchObject({
      value: 0,
      pass: false,
    });
    expect(report.confusion.hiring.failed).toBe(1);
    expect(report.failures).toContainEqual({
      index: 4,
      bar: 'contactEmailExact',
      reason:
        'lost application: jobs@acme.com (labelled on backend-engineer) is on no extracted role',
    });
    expect(report.failures).toContainEqual({
      index: 4,
      bar: 'generation',
      reason: 'failed: verdict.quote: not found in the post',
    });
  });

  it('fails contactEmailExact on an email extracted where none is labelled', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const report = summarizePosts([
      ...(await passingSet()),
      scorePost(
        goldenCase('hiring', [labelRole('Backend Engineer', null)]),
        got,
        {
          index: 5,
        },
      ),
    ]);

    expect(report.bars.contactEmailExact).toMatchObject({
      value: 0.5,
      pass: false,
    });
    expect(report.failures).toContainEqual({
      index: 5,
      bar: 'contactEmailExact',
      reason:
        'new recipient: jobs@acme.com (extracted on backend-engineer) is on no labelled role',
    });
  });

  it('pairs roles by role key order, and an extra role at a labelled address is not a miss', async () => {
    // Extracted in the other order; the keys sort them back into pairs.
    const got = await assembled('hiring', 'sure', [
      role('Frontend Engineer', 'cv@acme.com'),
      role('Backend Engineer', 'jobs@acme.com'),
      role('QA Engineer', 'jobs@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [
        labelRole('Backend Engineer', 'jobs@acme.com'),
        labelRole('Frontend Engineer', 'cv@acme.com'),
      ]),
      got,
      { index: 6 },
    );

    expect(score.emails).toEqual([
      {
        roleKey: 'backend-engineer',
        want: 'jobs@acme.com',
        got: 'jobs@acme.com',
      },
      { roleKey: 'frontend-engineer', want: 'cv@acme.com', got: 'cv@acme.com' },
      { roleKey: 'qa-engineer', want: null, got: 'jobs@acme.com' },
    ]);
    expect(score.emailExact).toBe(true);
  });

  it('passes #128: one labelled role, 17 extracted at the same address', async () => {
    const got = await assembled(
      'hiring',
      'sure',
      Array.from({ length: 17 }, (_, i) =>
        role(`Backend Engineer ${i + 1}`, 'jobs@acme.com'),
      ),
    );
    const score = scorePost(
      goldenCase('hiring', [labelRole('Backend Engineer', 'jobs@acme.com')]),
      got,
      { index: 128 },
    );
    const report = summarizePosts([...(await passingSet()), score]);
    expect(score.emailExact).toBe(true);
    expect(report.bars.contactEmailExact.pass).toBe(true);
    expect(report.failures).toContainEqual({
      index: 128,
      bar: 'roleCount',
      reason: 'warning: 1 roles labelled, 17 extracted',
    });
    expect(
      report.failures.filter((f) => f.bar === 'contactEmailExact'),
    ).toEqual([]);
  });

  it('does not score #102: one labelled role, two extracted, no email anywhere', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', null),
      role('Frontend Engineer', null),
    ]);
    const score = scorePost(
      goldenCase('hiring', [labelRole('Backend Engineer', null)]),
      got,
      { index: 102 },
    );
    const report = summarizePosts([...(await passingSet()), score]);
    expect(score.emailExact).toBeNull();
    expect(report.bars.contactEmailExact).toMatchObject({
      scored: 1,
      pass: true,
    });
    expect(report.failures).toContainEqual({
      index: 102,
      bar: 'roleCount',
      reason: 'warning: 1 roles labelled, 2 extracted',
    });
  });

  it('fails a wrong address on a paired role (#151)', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'cv@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [labelRole('Backend Engineer', 'jobs@acme.com')]),
      got,
      { index: 151 },
    );
    const report = summarizePosts([...(await passingSet()), score]);
    expect(score.emailExact).toBe(false);
    expect(report.failures).toContainEqual({
      index: 151,
      bar: 'contactEmailExact',
      reason: 'role backend-engineer: want jobs@acme.com, got cv@acme.com',
    });
  });

  it('fails a labelled address no extracted role carries (#77)', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [
        labelRole('Backend Engineer', 'jobs@acme.com'),
        labelRole('Frontend Engineer', 'cv@acme.com'),
      ]),
      got,
      { index: 77 },
    );
    const report = summarizePosts([...(await passingSet()), score]);
    expect(score.emailExact).toBe(false);
    expect(report.failures).toContainEqual({
      index: 77,
      bar: 'contactEmailExact',
      reason:
        'lost application: cv@acme.com (labelled on frontend-engineer) is on no extracted role',
    });
  });

  it('fails an extracted role with an address no labelled role has', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
      role('QA Engineer', 'cv@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [labelRole('Backend Engineer', 'jobs@acme.com')]),
      got,
      { index: 9 },
    );
    const report = summarizePosts([...(await passingSet()), score]);
    expect(score.emailExact).toBe(false);
    expect(report.failures).toContainEqual({
      index: 9,
      bar: 'contactEmailExact',
      reason:
        'new recipient: cv@acme.com (extracted on qa-engineer) is on no labelled role',
    });
  });

  it('does not fail a paired role with no email when its labelled address is on another extracted role', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', null),
      role('Backend Developer', 'jobs@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [labelRole('Backend Engineer', 'jobs@acme.com')]),
      got,
      { index: 10 },
    );
    expect(score.emailExact).toBe(true);
  });

  it('compares addresses trimmed and case-insensitively', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    if (!('doc' in got)) throw new Error('expected a document');
    got.doc.roles[0].howToApply.email = ' JOBS@acme.com ';
    const score = scorePost(
      goldenCase('hiring', [labelRole('Backend Engineer', 'jobs@acme.com')]),
      got,
      { index: 11 },
    );
    expect(score.emailExact).toBe(true);
    expect(score.emailMisses).toEqual([]);
  });

  it('pairs a role whose key differs slightly with its closest label, not by shifted order', async () => {
    // Sorted by key, "recruitment-consultant" would fall after "crm-manager"
    // and shift every pair by one.
    const got = await assembled('hiring', 'sure', [
      role('CRM Manager', 'jobs@acme.com'),
      role('Recruitment Consultant', 'cv@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [
        labelRole('180 Recruitment Consultant', 'cv@acme.com'),
        labelRole('CRM Manager', 'jobs@acme.com'),
      ]),
      got,
      { index: 7 },
    );

    expect(score.emails).toEqual([
      {
        roleKey: '180-recruitment-consultant',
        want: 'cv@acme.com',
        got: 'cv@acme.com',
      },
      { roleKey: 'crm-manager', want: 'jobs@acme.com', got: 'jobs@acme.com' },
    ]);
    expect(score.emailExact).toBe(true);
    expect(score.keyMismatches).toEqual([
      { want: '180-recruitment-consultant', got: 'recruitment-consultant' },
    ]);
  });

  it('fails every bar while a verdict label is unreviewed, naming the case', async () => {
    const report = summarizePosts([
      ...(await passingSet()),
      scorePost(
        goldenCase('not_hiring', [], false),
        await assembled('not_hiring', 'sure'),
        {
          index: 9,
        },
      ),
    ]);

    for (const bar of [
      'wrongSends',
      'contactEmailExact',
      'hiringKept',
    ] as const) {
      expect(report.bars[bar].pass).toBe(false);
      expect(report.bars[bar].blockedBy).toEqual([9]);
    }
    expect(report.roleFacts.blockedBy).toEqual([9]);
    expect(report.pass).toBe(false);
  });

  it('blocks the email and role fact bars on a hiring case with no reviewed roles', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const report = summarizePosts([
      ...(await passingSet()),
      scorePost(goldenCase('hiring', []), got, { index: 2 }),
    ]);

    expect(report.bars.contactEmailExact.blockedBy).toEqual([2]);
    expect(report.bars.contactEmailExact.pass).toBe(false);
    expect(report.roleFacts.blockedBy).toEqual([2]);
    expect(report.bars.wrongSends.pass).toBe(true);
    expect(report.bars.hiringKept.pass).toBe(true);
  });

  it('scores labelled role facts with the listing fact scorer', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [
        labelRole('Backend Engineer', 'jobs@acme.com', {
          facts: { arrangement: 'onsite', seniority: 'senior' },
        }),
      ]),
      got,
      { index: 0 },
    );
    const report = summarizePosts([score]);

    expect(score.roleFacts).toHaveLength(1);
    expect(score.roleFacts[0].facts.arrangement).toMatchObject({
      correct: 0,
      want: 'onsite',
      got: 'remote',
    });
    expect(score.roleFacts[0].facts.seniority).toMatchObject({ correct: 1 });
    expect(report.roleFacts.facts.arrangement).toEqual({
      scored: 1,
      accuracy: 0,
    });
    expect(report.roleFacts.bars.arrangement).toBe(false);
    expect(report.pass).toBe(false);
  });

  it('fails roleFacts when a role with locationCheck misses its scope', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [
        labelRole('Backend Engineer', 'jobs@acme.com', {
          facts: {
            openings: [
              {
                arrangements: ['remote'],
                places: [],
                // Same places as the role read (EMEA), another scope kind.
                scope: {
                  kind: 'hinted',
                  places: [{ kind: 'region', code: 'EMEA' }],
                },
              },
            ],
          },
          locationCheck: { requireSure: false },
        }),
      ]),
      got,
      { index: 0 },
    );
    const report = summarizePosts([score]);
    expect(score.roleFacts[0].facts.openingPlaces?.correct).toBe(1);
    expect(Object.values(report.roleFacts.bars).every(Boolean)).toBe(true);
    expect(report.roleFacts.blockedBy).toEqual([]);
    expect(report.roleFacts.locationCheck).toMatchObject({
      checked: 1,
      pass: false,
    });
    expect(report.roleFacts.pass).toBe(false);
  });

  it('fails the location check for a marked role Claude did not extract', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [
        labelRole('Backend Engineer', 'jobs@acme.com'),
        labelRole('Data Scientist', null, {
          facts: {
            openings: [
              {
                arrangements: ['remote'],
                places: [],
                scope: { kind: 'unstated', places: [] },
              },
            ],
          },
          locationCheck: { requireSure: false },
        }),
      ]),
      got,
      { index: 0 },
    );
    const report = summarizePosts([score]);
    expect(Object.values(report.roleFacts.bars).every(Boolean)).toBe(true);
    expect(report.roleFacts.blockedBy).toEqual([]);
    expect(report.roleFacts.locationCheck.checked).toBe(1);
    expect(report.roleFacts.locationCheck.pass).toBe(false);
    expect(report.roleFacts.locationCheck.failed[0]).toMatchObject({
      caseId: '0:data-scientist',
      got: { scopes: [], timezones: [] },
    });
    expect(report.roleFacts.pass).toBe(false);
  });

  it('fails the role-kind check for a marked role with no extracted pair', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [
        labelRole('Backend Engineer', 'jobs@acme.com'),
        labelRole('Data Scientist', null, {
          facts: { roleKind: 'data_scientist' },
          roleKindCheck: true,
        }),
      ]),
      got,
      { index: 0 },
    );
    const report = summarizePosts([score]);
    expect(report.roleFacts.roleKindCheck.checked).toBe(1);
    expect(report.roleFacts.roleKindCheck.failed[0]).toMatchObject({
      caseId: '0:data-scientist',
      want: 'data_scientist',
      got: null,
    });
    expect(report.roleFacts.pass).toBe(false);
  });

  it('fails roleFacts.pass when a marked role misreads its kind', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [
        labelRole('Backend Engineer', 'jobs@acme.com', {
          facts: { roleKind: 'tech_lead' },
          roleKindCheck: true,
        }),
      ]),
      got,
      { index: 0 },
    );
    const report = summarizePosts([score]);
    expect(report.roleFacts.roleKindCheck).toMatchObject({
      checked: 1,
      pass: false,
    });
    expect(report.roleFacts.pass).toBe(false);
  });

  describe('role-kind retries', () => {
    const misread = async (borderline = false, index = 0) => {
      const got = await assembled('hiring', 'sure', [
        role('Backend Engineer', 'jobs@acme.com'),
      ]);
      return scorePost(
        {
          ...goldenCase('hiring', [
            labelRole('Backend Engineer', 'jobs@acme.com', {
              facts: { roleKind: 'tech_lead' },
              roleKindCheck: true,
            }),
          ]),
          ...(borderline ? { borderline: true } : {}),
        },
        got,
        { index },
      );
    };
    const retry = (over: Partial<RoleKindRetry> = {}): RoleKindRetry => ({
      index: 0,
      caseId: '0:backend-engineer',
      want: 'tech_lead',
      reads: [],
      notRun: false,
      pass: true,
      ...over,
    });

    it('passes a checked role whose first read missed when its retry passed', async () => {
      const r = retry({ index: 20, caseId: '20:backend-engineer' });
      const report = summarizePosts(
        [...(await passingSet()), await misread(false, 20)],
        [r],
      );
      expect(report.roleFacts.roleKindCheck).toEqual({
        checked: 1,
        failed: [],
        pass: true,
        retried: [r],
      });
      const line = report.failures.find((f) => f.reason.includes(' roleKind:'));
      expect(line?.reason).toMatch(/ \(cleared by retries\)$/);
      // The misread kind still counts against sureContradicted, so only
      // the borderline test below reaches roleFacts.pass.
    });

    it('still fails it when its retry failed or did not run', async () => {
      for (const over of [{ pass: false }, { pass: false, notRun: true }]) {
        const report = summarizePosts([await misread()], [retry(over)]);
        expect(report.roleFacts.roleKindCheck.failed).toHaveLength(1);
        expect(report.roleFacts.roleKindCheck.retried).toHaveLength(1);
        const line = report.failures.find((f) =>
          f.reason.includes(' roleKind:'),
        );
        expect(line).toBeDefined();
        expect(line?.reason).not.toContain('cleared by retries');
        expect(report.roleFacts.pass).toBe(false);
        expect(report.pass).toBe(false);
      }
    });

    it('ignores a retry for a role that is not in the scores', async () => {
      const report = summarizePosts(
        [await misread()],
        [retry({ caseId: '5:data-scientist' })],
      );
      expect(report.roleFacts.roleKindCheck.failed).toHaveLength(1);
      expect(report.roleFacts.roleKindCheck.retried).toHaveLength(1);
      expect(report.roleFacts.pass).toBe(false);
    });

    it("decides a borderline post's checked role with its retry", async () => {
      const score = await misread(true);
      expect(summarizePosts([score]).roleFacts.pass).toBe(false);
      const report = summarizePosts([score], [retry()]);
      expect(report.roleFacts.roleKindCheck.failed).toEqual([]);
      expect(report.roleFacts.pass).toBe(true);
    });
  });

  it('reports no place hints', async () => {
    const [hiringScore] = await passingSet();
    expect(hiringScore).not.toHaveProperty('placeHints');
    expect(summarizePosts([hiringScore])).not.toHaveProperty('placeHints');
  });

  it('scores a role labelled with no employer the same as one with an employer', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', 'jobs@acme.com'),
    ]);
    const withEmployer = scorePost(
      goldenCase('hiring', [labelRole('Backend Engineer', 'jobs@acme.com')]),
      got,
      { index: 0 },
    );
    const noEmployer = labelRole('Backend Engineer', 'jobs@acme.com');
    delete noEmployer.employer;
    const without = scorePost(goldenCase('hiring', [noEmployer]), got, {
      index: 0,
    });
    expect(without.emailExact).toBe(withEmployer.emailExact);
    expect(without.roleFacts).toEqual(withEmployer.roleFacts);
    expect(summarizePosts([without]).failures).toEqual(
      summarizePosts([withEmployer]).failures,
    );
  });

  it('fails the report when a not-hiring case never generates', () => {
    const report = summarizePosts([
      scorePost(
        goldenCase('not_hiring'),
        { failed: ['no document'] },
        { index: 8 },
      ),
    ]);

    expect(report.bars.wrongSends).toMatchObject({
      value: 0,
      blockedBy: [8],
      pass: false,
    });
    expect(report.pass).toBe(false);
  });

  it('fails wrongSends on one failed junk case among passing ones', async () => {
    const report = summarizePosts([
      ...(await passingSet()),
      scorePost(goldenCase('junk'), { failed: ['no document'] }, { index: 7 }),
    ]);

    expect(report.bars.wrongSends.pass).toBe(false);
    expect(report.bars.wrongSends.blockedBy).toEqual([7]);
    expect(report.bars.hiringKept.pass).toBe(true);
    expect(report.pass).toBe(false);
  });

  it('warns when a paired role has another key, still scoring its facts', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Frontend Engineer', 'jobs@acme.com'),
    ]);
    const score = scorePost(
      goldenCase('hiring', [
        labelRole('Backend Engineer', 'jobs@acme.com', {
          facts: { seniority: 'senior' },
        }),
      ]),
      got,
      { index: 3 },
    );
    const report = summarizePosts([score]);

    expect(score.emailExact).toBe(true);
    expect(score.roleFacts).toHaveLength(1);
    expect(report.bars.contactEmailExact.pass).toBe(true);
    expect(report.failures).toContainEqual({
      index: 3,
      bar: 'roleKey',
      reason:
        'warning: labelled role backend-engineer paired with extracted frontend-engineer',
    });
  });

  it('warns on a missing role with no email anywhere, without scoring it', async () => {
    const got = await assembled('hiring', 'sure', [
      role('Backend Engineer', null),
    ]);
    const score = scorePost(
      goldenCase('hiring', [
        labelRole('Backend Engineer', null),
        labelRole('Frontend Engineer', null),
      ]),
      got,
      { index: 4 },
    );
    const report = summarizePosts([score]);

    expect(score.emailExact).toBeNull();
    expect(report.failures).toContainEqual({
      index: 4,
      bar: 'roleCount',
      reason: 'warning: 2 roles labelled, 1 extracted',
    });
    expect(
      report.failures.filter((f) => f.bar === 'contactEmailExact'),
    ).toEqual([]);
  });

  it('reports calls and cost per post', async () => {
    const [a, b] = await passingSet();
    const report = summarizePosts([
      { ...a, generatorCalls: 1, costUsd: 0.02 },
      { ...b, generatorCalls: 3, costUsd: 0.04 },
    ]);

    expect(report.generatorCallsPerPost).toBe(2);
    expect(report.costPerPost).toBeCloseTo(0.03);
  });

  describe('owner-reviewed bars', () => {
    const agreed = (c: PostGoldenCase): PostGoldenCase => ({
      ...c,
      verdict: { ...c.verdict, reviewedBy: 'agreement' },
      roles: c.roles.map((r) => ({ ...r, reviewedBy: 'agreement' })),
    });

    it('counts a label reviewed by agreement for the bars, but not as owner-reviewed', async () => {
      const hiring = await assembled('hiring', 'sure', [
        role('Backend Engineer', 'jobs@acme.com'),
      ]);
      const score = scorePost(
        agreed(
          goldenCase('hiring', [
            labelRole('Backend Engineer', 'jobs@acme.com'),
          ]),
        ),
        hiring,
        { index: 0 },
      );
      const report = summarizePosts([score]);

      expect(score.verdictReviewed).toBe(true);
      expect(score.rolesReviewed).toBe(true);
      expect(score.ownerReviewed).toBe(false);
      expect(report.pass).toBe(true);
      expect(report.ownerCases).toBe(0);
      expect(report.ownerBars.hiringKept).toMatchObject({
        scored: 0,
        value: null,
        pass: false,
      });
    });

    it('treats an absent reviewedBy as the owner', async () => {
      const report = summarizePosts(await passingSet());

      expect(report.ownerCases).toBe(2);
      expect(report.ownerBars.hiringKept).toMatchObject({
        value: 1,
        pass: true,
      });
    });

    it('needs the owner on every role of a hiring case', async () => {
      const got = await assembled('hiring', 'sure', [
        role('Backend Engineer', 'jobs@acme.com'),
        role('Data Engineer', 'jobs@acme.com'),
      ]);
      const score = scorePost(
        goldenCase('hiring', [
          labelRole('Backend Engineer', 'jobs@acme.com', {
            reviewedBy: 'owner',
          }),
          labelRole('Data Engineer', 'jobs@acme.com', {
            reviewedBy: 'agreement',
          }),
        ]),
        got,
        { index: 1 },
      );

      expect(score.rolesReviewed).toBe(true);
      expect(score.ownerReviewed).toBe(false);
    });

    it('scores the bars on owner-reviewed cases alone, so an agreement-case miss does not show there', async () => {
      const wrongEmail = await assembled('hiring', 'sure', [
        role('Backend Engineer', 'cv@acme.com'),
      ]);
      const missed = scorePost(
        agreed(
          goldenCase('hiring', [
            labelRole('Backend Engineer', 'jobs@acme.com'),
          ]),
        ),
        wrongEmail,
        { index: 5 },
      );
      const report = summarizePosts([...(await passingSet()), missed]);

      expect(report.bars.contactEmailExact).toMatchObject({
        scored: 2,
        pass: false,
      });
      expect(report.ownerCases).toBe(2);
      expect(report.ownerBars.contactEmailExact).toMatchObject({
        value: 1,
        scored: 1,
        pass: true,
      });
      expect(report.ownerBars.wrongSends).toMatchObject({
        scored: 1,
        pass: true,
      });
    });

    it('leaves an unreviewed case out of the owner bars', async () => {
      const got = await assembled('not_hiring', 'sure');
      const report = summarizePosts([
        scorePost(goldenCase('not_hiring', [], false), got, { index: 9 }),
      ]);

      expect(report.ownerCases).toBe(0);
      expect(report.ownerBars.wrongSends.scored).toBe(0);
    });
  });
  describe('borderline posts', () => {
    const borderline = (c: PostGoldenCase): PostGoldenCase => ({
      ...c,
      borderline: true,
    });

    it('does not fail hiringKept on a borderline hiring read that is unsure', async () => {
      const got = await assembled('hiring', 'unsure', [
        role('Backend Engineer', 'jobs@acme.com'),
      ]);
      const report = summarizePosts([
        ...(await passingSet()),
        scorePost(
          borderline(
            goldenCase('hiring', [
              labelRole('Backend Engineer', 'jobs@acme.com'),
            ]),
          ),
          got,
          { index: 3 },
        ),
      ]);

      expect(report.bars.hiringKept).toMatchObject({
        value: 1,
        scored: 1,
        pass: true,
      });
      expect(report.ownerBars.hiringKept).toMatchObject({
        value: 1,
        scored: 1,
        pass: true,
      });
      expect(report.pass).toBe(true);
      expect(report.failures).toEqual([]);
    });

    it('does not fail roleFacts.arrangement on a borderline role with the wrong arrangement', async () => {
      const got = await assembled('hiring', 'sure', [
        role('Backend Engineer', 'jobs@acme.com'),
      ]);
      const score = scorePost(
        borderline(
          goldenCase('hiring', [
            labelRole('Backend Engineer', 'jobs@acme.com', {
              facts: { arrangement: 'onsite' },
            }),
          ]),
        ),
        got,
        { index: 4 },
      );
      expect(score.roleFacts[0].facts.arrangement).toMatchObject({
        correct: 0,
      });
      const report = summarizePosts([...(await passingSet()), score]);

      expect(report.roleFacts.facts.arrangement).toEqual({
        scored: 0,
        accuracy: null,
      });
      expect(report.roleFacts.bars.arrangement).toBe(true);
      expect(report.roleFacts.pass).toBe(true);
      expect(report.pass).toBe(true);
    });

    it('still fails wrongSends on a borderline post that would be a wrong send', async () => {
      const got = await assembled('hiring', 'sure', [
        role('Backend Engineer', 'jobs@acme.com'),
      ]);
      const report = summarizePosts([
        ...(await passingSet()),
        scorePost(borderline(goldenCase('junk')), got, { index: 7 }),
      ]);

      expect(report.bars.wrongSends).toMatchObject({ value: 1, pass: false });
      expect(report.pass).toBe(false);
      expect(report.failures).toContainEqual(
        expect.objectContaining({ index: 7, bar: 'wrongSends' }),
      );
    });

    it('still fails contactEmailExact on a borderline post with a missing contact email', async () => {
      const got = await assembled('hiring', 'sure', [
        role('Backend Engineer', null),
      ]);
      const report = summarizePosts([
        ...(await passingSet()),
        scorePost(
          borderline(
            goldenCase('hiring', [
              labelRole('Backend Engineer', 'jobs@acme.com'),
            ]),
          ),
          got,
          { index: 5 },
        ),
      ]);

      expect(report.bars.contactEmailExact).toMatchObject({
        value: 0.5,
        pass: false,
      });
      expect(report.pass).toBe(false);
      expect(report.failures).toContainEqual({
        index: 5,
        bar: 'contactEmailExact',
        reason:
          'lost application: jobs@acme.com (labelled on backend-engineer) is on no extracted role',
      });
    });

    it('keeps a borderline post role-kind and location checks gating roleFacts.pass', async () => {
      const got = await assembled('hiring', 'sure', [
        role('Backend Engineer', 'jobs@acme.com'),
      ]);
      const kind = scorePost(
        borderline(
          goldenCase('hiring', [
            labelRole('Backend Engineer', 'jobs@acme.com', {
              facts: { roleKind: 'tech_lead' },
              roleKindCheck: true,
            }),
          ]),
        ),
        got,
        { index: 10 },
      );
      const kindReport = summarizePosts([kind]);
      expect(kindReport.roleFacts.roleKindCheck).toMatchObject({
        checked: 1,
        pass: false,
      });
      expect(kindReport.roleFacts.pass).toBe(false);

      const location = scorePost(
        borderline(
          goldenCase('hiring', [
            labelRole('Backend Engineer', 'jobs@acme.com', {
              facts: {
                openings: [
                  {
                    arrangements: ['remote'],
                    places: [],
                    scope: {
                      kind: 'hinted',
                      places: [{ kind: 'region', code: 'EMEA' }],
                    },
                  },
                ],
              },
              locationCheck: { requireSure: false },
            }),
          ]),
        ),
        got,
        { index: 11 },
      );
      const locationReport = summarizePosts([location]);
      expect(locationReport.roleFacts.locationCheck).toMatchObject({
        checked: 1,
        pass: false,
      });
      expect(locationReport.roleFacts.pass).toBe(false);
    });

    it('still counts a borderline owner-reviewed post in the owner wrongSends and contactEmailExact bars', async () => {
      const sent = await assembled('hiring', 'sure', [
        role('Backend Engineer', 'jobs@acme.com'),
      ]);
      const noEmail = await assembled('hiring', 'sure', [
        role('Backend Engineer', null),
      ]);
      const report = summarizePosts([
        scorePost(borderline(goldenCase('junk')), sent, { index: 1 }),
        scorePost(
          borderline(
            goldenCase('hiring', [
              labelRole('Backend Engineer', 'jobs@acme.com'),
            ]),
          ),
          noEmail,
          { index: 2 },
        ),
      ]);

      expect(report.ownerCases).toBe(2);
      expect(report.ownerBars.wrongSends).toMatchObject({
        value: 1,
        scored: 1,
        pass: false,
      });
      expect(report.ownerBars.contactEmailExact).toMatchObject({
        value: 0,
        scored: 1,
        pass: false,
      });
    });

    it('reports a borderline post apart, with what it would have failed', async () => {
      const got = await assembled('hiring', 'unsure', [
        role('Backend Engineer', 'jobs@acme.com'),
      ]);
      const report = summarizePosts([
        ...(await passingSet()),
        scorePost(
          borderline(
            goldenCase('hiring', [
              labelRole('Backend Engineer', 'jobs@acme.com', {
                facts: { arrangement: 'onsite' },
              }),
            ]),
          ),
          got,
          { index: 8 },
        ),
        scorePost(
          borderline(goldenCase('not_hiring')),
          await assembled('not_hiring', 'sure'),
          {
            index: 9,
          },
        ),
      ]);

      expect(report.borderline.map((b) => b.index)).toEqual([8, 9]);
      expect(report.borderline[0].failures).toEqual([
        {
          index: 8,
          bar: 'hiringKept',
          reason: 'labelled hiring, came out hiring (unsure)',
        },
        expect.objectContaining({ index: 8, bar: 'roleFacts' }),
      ]);
      expect(report.borderline[1].failures).toEqual([]);
      expect(report.failures).toEqual([]);
    });
  });
});
