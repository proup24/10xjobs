import { describe, expect, it } from 'vitest';
import { seedOptions } from '../rules/options.testing';
import { generatorOutput } from '../testing/generator-output';
import { buildModelOutput } from './model-output';

const OPTIONS = seedOptions();

describe('buildModelOutput hiring scope', () => {
  it('an opening carries places and a scope, with no placeStrictness', () => {
    const shape = buildModelOutput(OPTIONS).shape.openings.element.shape;
    expect(Object.keys(shape)).toEqual(
      expect.arrayContaining(['places', 'scope']),
    );
    expect(shape).not.toHaveProperty('placeStrictness');
    expect(shape.scope.shape.kind.options).toEqual([
      'anywhere',
      'stated',
      'hinted',
      'unstated',
    ]);
  });

  it('a listing may give a hinted scope', () => {
    const schema = buildModelOutput(OPTIONS);
    const out = generatorOutput() as { openings: Record<string, unknown>[] };
    out.openings[0].scope = {
      kind: 'hinted',
      places: [{ kind: 'country', code: 'US' }],
      quote: '401(k)',
    };
    expect(schema.safeParse(out).success).toBe(true);
  });

  it('takes a companyLocation, and no worldwide place anywhere', () => {
    const schema = buildModelOutput(OPTIONS);
    const out = generatorOutput({
      companyLocation: {
        places: [{ kind: 'country', code: 'DE' }],
        quote: 'offices in Germany',
      },
    });
    expect(schema.safeParse(out).success).toBe(true);
    const { companyLocation: _c, ...noCompany } = out;
    expect(schema.safeParse(noCompany).success).toBe(false);
    const worldwide = generatorOutput() as {
      openings: { scope: { places: unknown[] } }[];
    };
    worldwide.openings[0].scope.places = [{ kind: 'worldwide' }];
    expect(schema.safeParse(worldwide).success).toBe(false);
  });
});
