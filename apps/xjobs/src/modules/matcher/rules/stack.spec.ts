import type { Requirement, TechStack } from 'src/modules/processor/schema';
import { checkStack, type StackDetail, type TechInfo } from './stack';
import { seedTechInfo } from './fixtures.testing';
import type { MatchSkill } from './types';

const tech = seedTechInfo();

/** The owner's fullstack profile: every skill is main. */
const owner: MatchSkill[] = [
  'typescript',
  'nodejs',
  'react',
  'nextjs',
  'nestjs',
  'react_native',
  'python',
  'fastapi',
].map((technology) => ({ technology, isMain: true }));

/** The teammate's ML profile: FastAPI and LangGraph, no Python. */
const teammate: MatchSkill[] = [
  { technology: 'fastapi', isMain: true },
  { technology: 'langgraph', isMain: true },
];

const req = (
  code: string | null,
  kind: Requirement['kind'],
  opts: {
    text?: string;
    group?: string;
    confidence?: Requirement['confidence'];
  } = {},
): Requirement => ({
  technology: { text: opts.text ?? code ?? 'unknown tech', code },
  kind,
  importance: 5,
  domain: null,
  years: null,
  quote: '',
  confidence: opts.confidence ?? 'sure',
  group: opts.group ?? null,
});
const stackOf = (
  requirements: Requirement[],
  groups: TechStack['groups'] = [],
): TechStack => ({ requirements, groups });
const run = (
  s: TechStack | null,
  skills: MatchSkill[] = owner,
  info: TechInfo = tech,
  confidence?: Requirement['confidence'],
) => checkStack(s, skills, info, confidence);
const detail = (r: ReturnType<typeof run>) => r.check.detail as StackDetail;

describe('checkStack', () => {
  describe("the owner's cases", () => {
    it('Twilio Flex: an uncoded main platform fails rule 1', () => {
      const r = run(
        stackOf([
          req(null, 'main', { text: 'Twilio Flex' }),
          req('javascript', 'must'),
          req('typescript', 'must'),
          req('react', 'must'),
          req(null, 'must', { text: 'TaskRouter' }),
        ]),
      );
      expect(r.check).toMatchObject({
        rule: 'stack',
        outcome: 'fail',
        unsure: false,
      });
      expect(r.check.reason).toMatch(
        /^built on Twilio Flex; your main stack is /,
      );
      expect(r.check.reason).toContain('typescript');
      expect(r.missing).toBeNull();
      expect(detail(r).mains).toEqual([
        { unit: 'Twilio Flex', covered: false, mainCovered: false },
      ]);
    });

    it('NetSuite: uncoded main SuiteScript and NetSuite fail rule 1', () => {
      const r = run(
        stackOf([
          req(null, 'main', { text: 'SuiteScript' }),
          req(null, 'main', { text: 'NetSuite' }),
          req('javascript', 'must'),
          req('nodejs', 'must'),
        ]),
      );
      expect(r.check.outcome).toBe('fail');
      expect(r.check.reason).toMatch(/^built on SuiteScript, NetSuite; /);
    });

    it('Java + React: rule 1 passes on React, rule 2 fails on Java', () => {
      const r = run(stackOf([req('java', 'main'), req('react', 'main')]));
      expect(r.check.outcome).toBe('fail');
      expect(r.check.reason).toBe('requires java, which is not in your skills');
      expect(detail(r).missingLanguages).toEqual(['java']);
      expect(detail(r).mains).toEqual([
        { unit: 'java', covered: false, mainCovered: false },
        { unit: 'react', covered: true, mainCovered: true },
      ]);
    });

    it('"Mostly TypeScript, Java a plus" passes with nothing missing', () => {
      const r = run(stackOf([req('typescript', 'main'), req('java', 'nice')]));
      expect(r.check.outcome).toBe('pass');
      expect(r.missing).toBe(0);
      expect(r.check.reason).toBe('your skills cover the required stack');
      expect(detail(r)).toMatchObject({
        missing: [],
        niceCovered: [],
        niceMissing: ['java'],
      });
    });

    it('four separate main languages: rule 2 names C# and Java', () => {
      const r = run(
        stackOf([
          req('python', 'main'),
          req('csharp', 'main'),
          req('typescript', 'main'),
          req('java', 'main'),
        ]),
      );
      expect(r.check.outcome).toBe('fail');
      expect(r.check.reason).toBe(
        'requires csharp, java, which are not in your skills',
      );
      expect(detail(r).missingLanguages).toEqual(['csharp', 'java']);
    });

    it('TypeScript backend with Kafka required passes, Kafka missing', () => {
      const r = run(stackOf([req('typescript', 'main'), req('kafka', 'must')]));
      expect(r.check.outcome).toBe('pass');
      expect(r.missing).toBe(1);
      expect(detail(r).missing).toEqual(['kafka']);
      expect(r.check.reason).toBe('Missing: kafka');
    });

    it('no requirements is unknown', () => {
      expect(run(stackOf([])).check.outcome).toBe('unknown');
      expect(run(null).check.outcome).toBe('unknown');
      expect(run(null).missing).toBeNull();
    });

    it('only nice requirements is unknown', () => {
      const r = run(stackOf([req('python', 'nice'), req('java', 'nice')]));
      expect(r.check.outcome).toBe('unknown');
      expect(r.missing).toBeNull();
      expect(detail(r)).toMatchObject({
        niceCovered: ['python'],
        niceMissing: ['java'],
      });
    });

    it('no main: the teammate covers Python through FastAPI, Docker missing', () => {
      const r = run(
        stackOf([req('python', 'must'), req('docker', 'must')]),
        teammate,
      );
      expect(r.check.outcome).toBe('pass');
      expect(detail(r).missing).toEqual(['docker']);
      expect(r.missing).toBe(1);
      expect(detail(r).mains).toEqual([]);
    });

    it('no main: without the FastAPI implies, rule 2 fails on Python', () => {
      const r = run(
        stackOf([req('python', 'must'), req('docker', 'must')]),
        teammate,
        { implies: new Map(), languages: tech.languages },
      );
      expect(r.check.outcome).toBe('fail');
      expect(r.check.reason).toBe(
        'requires python, which is not in your skills',
      );
    });

    it('a main group python/typescript/go min 1 passes with nothing missing', () => {
      const r = run(
        stackOf(
          [
            req('python', 'main', { group: 'g' }),
            req('typescript', 'main', { group: 'g' }),
            req('go', 'main', { group: 'g' }),
          ],
          [{ id: 'g', min: 1 }],
        ),
      );
      expect(r.check.outcome).toBe('pass');
      expect(r.missing).toBe(0);
      expect(detail(r).mains).toEqual([
        {
          unit: 'python or typescript or go',
          covered: true,
          mainCovered: true,
        },
      ]);
    });

    it('an uncovered must group with a non-language member is missing, not a rule-2 fail', () => {
      const r = run(
        stackOf(
          [
            req('typescript', 'main'),
            req('java', 'must', { group: 'g' }),
            req('kotlin', 'must', { group: 'g' }),
            req('docker', 'must', { group: 'g' }),
          ],
          [{ id: 'g', min: 1 }],
        ),
      );
      expect(r.check.outcome).toBe('pass');
      expect(detail(r).missing).toEqual(['java or kotlin or docker']);
      expect(detail(r).missingLanguages).toEqual([]);
      expect(r.missing).toBe(1);
    });
  });

  describe('rule 2 frameworks', () => {
    const py = ['python', 'fastapi', 'react'].map((technology) => ({
      technology,
      isMain: true,
    }));
    it('.NET + React fails rule 2 on dotnet', () => {
      const r = run(stackOf([req('dotnet', 'main'), req('react', 'main')]));
      expect(r.check.outcome).toBe('fail');
      expect(r.check.reason).toBe(
        'requires dotnet (csharp), which is not in your skills',
      );
      expect(detail(r).missingLanguages).toEqual(['dotnet (csharp)']);
    });
    it('Rails + React + JavaScript fails rule 2 on rails', () => {
      const r = run(
        stackOf([
          req('rails', 'main'),
          req('react', 'main'),
          req('javascript', 'main'),
        ]),
      );
      expect(r.check.reason).toBe(
        'requires rails (ruby), which is not in your skills',
      );
    });
    it('language without framework passes', () => {
      const r = run(stackOf([req('dotnet', 'main'), req('react', 'main')]), [
        ...owner,
        { technology: 'csharp', isMain: true },
      ]);
      expect(r.check.outcome).toBe('pass');
      expect(r.check.reason).toBe('Missing: dotnet');
    });
    it('a framework next to its language names both', () => {
      const r = run(
        stackOf([
          req('csharp', 'main'),
          req('dotnet', 'main'),
          req('react', 'main'),
        ]),
      );
      expect(r.check.reason).toBe(
        'requires csharp, dotnet (csharp), which are not in your skills',
      );
    });
    it('Node.js fails rule 2 for a Python-only profile', () => {
      const r = run(stackOf([req('nodejs', 'main'), req('react', 'main')]), py);
      expect(r.check.reason).toBe(
        'requires nodejs (javascript), which is not in your skills',
      );
    });
    it('a framework implying no language is missing, not a rule-2 fail', () => {
      const r = run(
        stackOf([req('react', 'main'), req('express', 'must')]),
        py,
      );
      expect(r.check.outcome).toBe('pass');
      expect(detail(r).missing).toEqual(['express']);
    });
    it('a framework group passes when you have the language behind one member', () => {
      const r = run(
        stackOf(
          [
            req('typescript', 'main'),
            req('spring', 'must', { group: 'g' }),
            req('nodejs', 'must', { group: 'g' }),
          ],
          [{ id: 'g', min: 1 }],
        ),
      );
      expect(r.check.outcome).toBe('pass');
    });
    it('a group with a member implying no language stays out of rule 2', () => {
      const r = run(
        stackOf(
          [
            req('typescript', 'main'),
            req('spring', 'must', { group: 'g' }),
            req('docker', 'must', { group: 'g' }),
          ],
          [{ id: 'g', min: 1 }],
        ),
        owner.filter((s) => s.technology !== 'docker'),
      );
      expect(r.check.outcome).toBe('pass');
      expect(detail(r).missingLanguages).toEqual([]);
    });
    it('an unsure framework unit makes the rule-2 fail unsure', () => {
      const r = run(
        stackOf([
          req('dotnet', 'main', { confidence: 'unsure' }),
          req('react', 'main'),
        ]),
      );
      expect(r.check.outcome).toBe('fail');
      expect(r.check).toMatchObject({ outcome: 'fail', unsure: true });
    });
  });

  describe('rules', () => {
    it('rule 1 reads main skills only: a non-main skill does not cover a main unit', () => {
      const skills: MatchSkill[] = [
        { technology: 'typescript', isMain: true },
        { technology: 'go', isMain: false },
      ];
      const r = run(stackOf([req('go', 'main')]), skills);
      expect(r.check.outcome).toBe('fail');
      expect(r.check.reason).toBe('built on go; your main stack is typescript');
      expect(detail(r).mains).toEqual([
        { unit: 'go', covered: true, mainCovered: false },
      ]);
    });

    it('rule 1 counts what main skills imply', () => {
      // nextjs implies react.
      const skills: MatchSkill[] = [{ technology: 'nextjs', isMain: true }];
      expect(run(stackOf([req('react', 'main')]), skills).check.outcome).toBe(
        'pass',
      );
    });

    it('a min 2 group is covered only when two members are', () => {
      const s = stackOf(
        [
          req('python', 'main', { group: 'g' }),
          req('ruby', 'main', { group: 'g' }),
        ],
        [{ id: 'g', min: 2 }],
      );
      expect(run(s).check.outcome).toBe('fail');
    });

    it('a language group passes rule 2 when either member is covered', () => {
      const r = run(
        stackOf(
          [
            req('react', 'main'),
            req('java', 'must', { group: 'g' }),
            req('typescript', 'must', { group: 'g' }),
          ],
          [{ id: 'g', min: 1 }],
        ),
      );
      expect(r.check.outcome).toBe('pass');
      expect(r.missing).toBe(0);
    });

    it('an uncoded must requirement is missing, in reading order', () => {
      const r = run(
        stackOf([
          req('typescript', 'main'),
          req(null, 'must', { text: 'TaskRouter' }),
          req('kafka', 'must'),
        ]),
      );
      expect(r.check.outcome).toBe('pass');
      expect(detail(r).missing).toEqual(['TaskRouter', 'kafka']);
      expect(r.check.reason).toBe('Missing: TaskRouter, kafka');
    });

    it('lists covered nice requirements', () => {
      const r = run(stackOf([req('typescript', 'main'), req('react', 'nice')]));
      expect(detail(r).niceCovered).toEqual(['react']);
    });

    it('a profile with no main skill fails rule 1 on any main unit', () => {
      const r = run(stackOf([req('typescript', 'main')]), [
        { technology: 'typescript', isMain: false },
      ]);
      expect(r.check.outcome).toBe('fail');
      expect(r.check.reason).toBe(
        'built on typescript; you have no main stack',
      );
    });
  });

  describe('requiredCovered', () => {
    it('counts the covered main and must units', () => {
      const r = run(
        stackOf([
          req('typescript', 'main'),
          req('react', 'must'),
          req('kafka', 'must'),
          req('python', 'nice'),
        ]),
      );
      expect(r.check.outcome).toBe('pass');
      expect(detail(r).requiredCovered).toBe(2);
    });

    it('is 0 on a pass with no main unit and nothing required covered', () => {
      const r = run(stackOf([req('kafka', 'must'), req('docker', 'must')]));
      expect(r.check.outcome).toBe('pass');
      expect(detail(r).mains).toEqual([]);
      expect(detail(r).requiredCovered).toBe(0);
    });
  });

  describe('duplicates', () => {
    it('an ungrouped code listed twice is one unit', () => {
      const r = run(
        stackOf([
          req('typescript', 'main'),
          req('kafka', 'must'),
          req('kafka', 'must'),
        ]),
      );
      expect(detail(r).missing).toEqual(['kafka']);
      expect(r.missing).toBe(1);
      expect(r.check.reason).toBe('Missing: kafka');
    });

    it('the merged unit keeps the highest kind', () => {
      const r = run(stackOf([req('kafka', 'nice'), req('kafka', 'main')]));
      expect(detail(r).mains).toEqual([
        { unit: 'kafka', covered: false, mainCovered: false },
      ]);
      expect(detail(r).niceMissing).toEqual([]);
    });

    it('the merged unit is unsure only when every copy is', () => {
      const oneSure = run(
        stackOf([
          req('spring', 'main', { confidence: 'unsure' }),
          req('spring', 'must'),
        ]),
      );
      expect(oneSure.check).toMatchObject({ outcome: 'fail', unsure: false });
      const allUnsure = run(
        stackOf([
          req('spring', 'main', { confidence: 'unsure' }),
          req('spring', 'must', { confidence: 'unsure' }),
        ]),
      );
      expect(allUnsure.check).toMatchObject({ outcome: 'fail', unsure: true });
    });

    it('uncoded requirements merge by identical text', () => {
      const r = run(
        stackOf([
          req('typescript', 'main'),
          req(null, 'must', { text: 'TaskRouter' }),
          req(null, 'must', { text: 'TaskRouter' }),
          req(null, 'must', { text: 'Twilio' }),
        ]),
      );
      expect(detail(r).missing).toEqual(['TaskRouter', 'Twilio']);
    });

    it('a code listed twice in a group counts once toward min', () => {
      const r = run(
        stackOf(
          [
            req('python', 'main', { group: 'g' }),
            req('python', 'main', { group: 'g' }),
            req('ruby', 'main', { group: 'g' }),
          ],
          [{ id: 'g', min: 2 }],
        ),
      );
      expect(r.check.outcome).toBe('fail');
      expect(detail(r).mains).toEqual([
        { unit: 'python or ruby', covered: false, mainCovered: false },
      ]);
    });
  });

  describe('unsure', () => {
    it('an unsure fact makes a pass unsure', () => {
      const r = run(
        stackOf([req('typescript', 'main')]),
        owner,
        tech,
        'unsure',
      );
      expect(r.check).toMatchObject({
        outcome: 'pass',
        unsure: true,
        unsureField: 'techStack',
      });
    });

    it('an unsure fact makes a fail unsure', () => {
      const r = run(stackOf([req('java', 'main')]), owner, tech, 'unsure');
      expect(r.check).toMatchObject({ outcome: 'fail', unsure: true });
    });

    it('a sure fact with an unsure requirement leaves a pass sure', () => {
      const r = run(
        stackOf([req('typescript', 'main', { confidence: 'unsure' })]),
      );
      expect(r.check).toMatchObject({
        outcome: 'pass',
        unsure: false,
        unsureField: null,
      });
    });

    it('a rule-1 fail is sure when one main unit is sure, even beside an unsure one', () => {
      const r = run(
        stackOf([
          req('spring', 'main', { confidence: 'unsure' }),
          req('kafka', 'main'),
        ]),
      );
      expect(r.check).toMatchObject({
        outcome: 'fail',
        unsure: false,
        unsureField: null,
      });
    });

    it('a rule-1 fail is unsure when every main unit is unsure', () => {
      const r = run(
        stackOf([
          req('spring', 'main', { confidence: 'unsure' }),
          req('kafka', 'main', { confidence: 'unsure' }),
        ]),
      );
      expect(r.check).toMatchObject({
        outcome: 'fail',
        unsure: true,
        unsureField: 'techStack',
      });
    });

    it('a fail decided by a sure requirement with an unrelated unsure one is sure', () => {
      const r = run(
        stackOf([
          req('spring', 'main'),
          req('kafka', 'must', { confidence: 'unsure' }),
          req('docker', 'nice', { confidence: 'unsure' }),
        ]),
      );
      expect(r.check).toMatchObject({
        outcome: 'fail',
        unsure: false,
        unsureField: null,
      });
    });

    it('a rule-2 fail is unsure only when its language unit is', () => {
      const unsureJava = run(
        stackOf([
          req('react', 'main'),
          req('java', 'must', { confidence: 'unsure' }),
        ]),
      );
      expect(unsureJava.check).toMatchObject({ outcome: 'fail', unsure: true });
      const sureJava = run(
        stackOf([
          req('react', 'main'),
          req('java', 'must'),
          req('kafka', 'must', { confidence: 'unsure' }),
        ]),
      );
      expect(sureJava.check).toMatchObject({ outcome: 'fail', unsure: false });
    });

    it('a fail is sure when rule 1 fails unsure but rule 2 fails surely', () => {
      const r = run(
        stackOf([
          req('spring', 'main', { confidence: 'unsure' }),
          req('java', 'must'),
        ]),
      );
      expect(r.check).toMatchObject({ outcome: 'fail', unsure: false });
    });
  });
});
