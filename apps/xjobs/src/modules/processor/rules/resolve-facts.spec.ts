import { describe, expect, it } from 'vitest';
import type { ModelOutput } from '../schema';
import { resolveFacts } from './resolve-facts';

const GEN = 'anthropic/opus';

const mf = <T>(
  value: T | null,
  confidence: 'sure' | 'unsure' = 'sure',
  quote = '',
) => ({
  value,
  quote,
  confidence,
});

function output(patch: Record<string, unknown> = {}): ModelOutput {
  return {
    position: mf({ roleKind: 'backend_engineer', title: 'Backend Engineer' }),
    isSoftwareEngineeringRole: mf(true),
    seniority: mf('mid'),
    yearsRequired: mf(null),
    arrangement: mf('remote'),
    openings: [
      {
        arrangements: ['remote'],
        places: [],
        scope: { kind: 'anywhere', places: [], quote: '' },
        timezones: [],
        quote: '',
        confidence: 'sure',
      },
    ],
    companyLocation: { places: [], quote: '' },
    contractType: mf('full_time'),
    engagement: mf('employee'),
    contractMonths: mf(null),
    salary: mf(null),
    techStack: mf({ requirements: [], groups: [] }),
    requiredLanguages: mf([]),
    workAuthorization: mf({ requirements: [], sponsorship: 'unstated' }),
    junkFlags: mf([]),
    ...patch,
  } as unknown as ModelOutput;
}

const resolve = (out: ModelOutput) =>
  resolveFacts({ output: out, generatorModel: GEN });

const FACTS = [
  'position',
  'isSoftwareEngineeringRole',
  'seniority',
  'yearsRequired',
  'arrangement',
  'contractType',
  'engagement',
  'contractMonths',
  'salary',
  'techStack',
  'requiredLanguages',
  'workAuthorization',
  'junkFlags',
] as const;

describe('resolveFacts', () => {
  it('takes every fact from the generator, ', () => {
    const doc = resolve(output());
    for (const name of FACTS) {
      expect([name, doc[name]]).toMatchObject([
        name,
        {
          decidedBy: 'generator',
          score: null,
          model: GEN,
        },
      ]);
    }
    expect(doc.openings[0].decidedBy).toBe('generator');
    expect(doc.seniority.value).toBe('mid');
  });

  it('records the generator model and no verification', () => {
    const doc = resolve(output());
    expect(doc).not.toHaveProperty('verification');
    expect(doc.seniority).not.toHaveProperty('verification');
    expect(doc.models).toEqual({ generator: GEN });
    expect(doc.truncated).toBe(false);
  });

  it('an unstated seniority stays unstated', () => {
    const doc = resolve(output({ seniority: mf('unstated') }));
    expect(doc.seniority).toMatchObject({
      value: 'unstated',
      decidedBy: 'generator',
      model: GEN,
    });
  });

  it('an unstated contract type stays as the generator gave it', () => {
    const doc = resolve(output({ contractType: mf(null) }));
    expect(doc.contractType).toMatchObject({
      value: null,
      decidedBy: 'generator',
    });
  });

  it('an unstated salary stays null', () => {
    const doc = resolve(output());
    expect(doc.salary).toMatchObject({ value: null, decidedBy: 'generator' });
  });

  it('keeps a generator salary as written', () => {
    const salary = { min: 80000, max: 100000, currency: 'EUR', period: 'year' };
    const doc = resolve(output({ salary: mf(salary, 'sure', '80k-100k') }));
    expect(doc.salary).toMatchObject({ value: salary, decidedBy: 'generator' });
  });

  it('has no conflicts key', () => {
    expect(resolve(output())).not.toHaveProperty('conflicts');
  });

  it("takes the sponsorship from the generator's workAuthorization", () => {
    const out = output({
      workAuthorization: mf({ requirements: [], sponsorship: 'yes' }, 'unsure'),
    });
    const doc = resolve(out);
    expect(doc.workAuthorization.value?.sponsorship).toBe('yes');
    expect(doc.workAuthorization.confidence).toBe('unsure');
    expect(doc.workAuthorization.decidedBy).toBe('generator');
  });

  it("takes the junk flags from the generator's output", () => {
    const doc = resolve(
      output({
        junkFlags: mf([{ code: 'spam', quote: 'buy now' }], 'unsure'),
      }),
    );
    expect(doc.junkFlags.value).toEqual([{ code: 'spam', quote: 'buy now' }]);
    expect(doc.junkFlags.confidence).toBe('unsure');
  });

  it('takes every opening from the generator, whatever it carries', () => {
    const out = output();
    (out.openings[0] as { fromListing?: boolean }).fromListing = true;
    const doc = resolve(out);
    expect(doc.openings[0]).toMatchObject({
      decidedBy: 'generator',
      confidence: 'sure',
    });
  });

  it('gives every city a null id: office, scope and company places', () => {
    const lyon = { kind: 'city', name: 'Lyon', countryCode: 'FR' };
    const doc = resolve(
      output({
        openings: [
          {
            arrangements: ['hybrid', 'remote'],
            places: [lyon],
            scope: { kind: 'hinted', places: [lyon], quote: 'interview' },
            timezones: [],
            quote: '',
            confidence: 'sure',
          },
        ],
        companyLocation: { places: [lyon], quote: 'HQ in Lyon' },
      }),
    );
    const withId = { ...lyon, cityId: null };
    expect(doc.openings[0].places).toEqual([withId]);
    expect(doc.openings[0].scope).toEqual({
      kind: 'hinted',
      places: [withId],
      quote: 'interview',
    });
    expect(doc.companyLocation).toEqual({
      places: [withId],
      quote: 'HQ in Lyon',
    });
  });

  describe('a GLOBAL region in the scope', () => {
    const global = { kind: 'region', code: 'GLOBAL' };
    const us = { kind: 'country', code: 'US' };
    const opening = (kind: string, places: unknown[]) => ({
      arrangements: ['remote'],
      places: [],
      scope: { kind, places, quote: 'Remote (Worldwide)' },
      timezones: [],
      quote: 'Remote (Worldwide)',
      confidence: 'sure',
    });

    it('turns stated [GLOBAL] into anywhere, keeping the quote', () => {
      const doc = resolve(output({ openings: [opening('stated', [global])] }));
      expect(doc.openings[0].scope).toEqual({
        kind: 'anywhere',
        places: [],
        quote: 'Remote (Worldwide)',
      });
    });

    it('turns hinted [GLOBAL] into anywhere', () => {
      const doc = resolve(output({ openings: [opening('hinted', [global])] }));
      expect(doc.openings[0].scope.kind).toBe('anywhere');
      expect(doc.openings[0].scope.places).toEqual([]);
    });

    it('lets anywhere win when GLOBAL is stated beside US', () => {
      const doc = resolve(
        output({ openings: [opening('stated', [global, us])] }),
      );
      expect(doc.openings[0].scope).toEqual({
        kind: 'anywhere',
        places: [],
        quote: 'Remote (Worldwide)',
      });
    });

    it('leaves a stated region other than GLOBAL alone', () => {
      const emea = { kind: 'region', code: 'EMEA' };
      const doc = resolve(output({ openings: [opening('stated', [emea])] }));
      expect(doc.openings[0].scope.kind).toBe('stated');
      expect(doc.openings[0].scope.places).toEqual([emea]);
    });
  });
});
