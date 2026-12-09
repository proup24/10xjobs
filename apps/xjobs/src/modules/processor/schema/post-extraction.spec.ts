import { describe, expect, it } from 'vitest';
import { seedOptions } from '../rules/options.testing';
import { fixtureHiringPost, fixtureJunkPost } from './fixture-post.testing';
import {
  postDocumentSchema,
  postModelOutputSchema,
  type PostDocument,
} from './post-extraction';
import { flattenForStrict, modelOutputJsonSchema } from './model-output';
import { z } from 'zod';
import { generatorOutput } from '../testing/generator-output';

const ok = (d: unknown) => postDocumentSchema.safeParse(d).success;

function hiring(edit: (d: PostDocument) => void): PostDocument {
  const d = fixtureHiringPost();
  edit(d);
  return d;
}

describe('postDocumentSchema', () => {
  it('accepts a two-role hiring post and a junk post', () => {
    expect(ok(fixtureHiringPost())).toBe(true);
    expect(fixtureHiringPost().roles).toHaveLength(2);
    expect(ok(fixtureJunkPost())).toBe(true);
  });

  it('rejects junk with a role', () => {
    const d = fixtureJunkPost();
    d.roles = fixtureHiringPost().roles.slice(0, 1);
    expect(ok(d)).toBe(false);
  });

  it('rejects hiring with no role', () => {
    expect(ok(hiring((d) => (d.roles = [])))).toBe(false);
  });

  it('rejects a reason that does not belong to its verdict', () => {
    const d = fixtureJunkPost();
    d.verdict = { ...d.verdict, value: 'not_hiring', reason: 'funnel' };
    expect(ok(d)).toBe(false);
    expect(ok(hiring((x) => (x.verdict.reason = 'other')))).toBe(false);
    const nh = fixtureJunkPost();
    nh.verdict = { ...nh.verdict, value: 'not_hiring', reason: 'role_filled' };
    expect(ok(nh)).toBe(true);
  });

  it('keeps unstated alone in kinds', () => {
    expect(
      ok(
        hiring((d) => {
          d.roles[1].howToApply.kinds = ['unstated', 'connect_dm_comment'];
        }),
      ),
    ).toBe(false);
    expect(
      ok(
        hiring((d) => {
          d.roles[1].howToApply.kinds = ['unstated'];
        }),
      ),
    ).toBe(true);
  });

  it('ties email to the email kind', () => {
    expect(
      ok(
        hiring((d) => {
          d.roles[0].howToApply.email = null;
        }),
      ),
    ).toBe(false);
    expect(
      ok(
        hiring((d) => {
          d.roles[1].howToApply.email = 'a@b.com';
        }),
      ),
    ).toBe(false);
  });

  it('rejects empty kinds', () => {
    expect(
      ok(
        hiring((d) => {
          d.roles[1].howToApply.kinds = [];
        }),
      ),
    ).toBe(false);
  });

  it('ties links to the external_link and linkedin_job kinds', () => {
    const link = 'https://boards.greenhouse.io/acme/jobs/1';
    for (const kind of ['external_link', 'linkedin_job'] as const) {
      // The kind with no link.
      expect(
        ok(
          hiring((d) => {
            d.roles[1].howToApply.kinds = [kind];
          }),
        ),
      ).toBe(false);
      // The kind with its link.
      expect(
        ok(
          hiring((d) => {
            d.roles[1].howToApply.kinds = [kind];
            d.roles[1].howToApply.links = [link];
          }),
        ),
      ).toBe(true);
    }
    // A link with neither kind.
    expect(
      ok(
        hiring((d) => {
          d.roles[1].howToApply.links = [link];
        }),
      ),
    ).toBe(false);
  });
});

describe('placeHint and implied places', () => {
  it('reads a stored role without placeHint as null', () => {
    const doc = fixtureHiringPost();
    delete (doc.roles[0] as Record<string, unknown>).placeHint;
    expect(postDocumentSchema.parse(doc).roles[0].placeHint).toBeNull();
  });

  it('keeps a hashtag hint', () => {
    const doc = hiring((d) => {
      d.roles[0].placeHint = {
        places: [{ kind: 'country', code: 'IN' }],
        quote: '#IndiaHiring',
      };
    });
    expect(postDocumentSchema.parse(doc).roles[0].placeHint?.places).toEqual([
      { kind: 'country', code: 'IN' },
    ]);
  });

  it('accepts an implied opening with places, refuses one without', () => {
    const withPlaces = hiring((d) => {
      const o = d.roles[0].facts.openings[0];
      o.placeStrictness = 'implied';
      o.places = [{ kind: 'country', code: 'IN' }];
    });
    expect(ok(withPlaces)).toBe(true);
    const without = hiring((d) => {
      const o = d.roles[0].facts.openings[0];
      o.placeStrictness = 'implied';
      o.places = [];
    });
    const r = postDocumentSchema.safeParse(without);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain(
      'placeStrictness is unstated exactly when places is empty',
    );
  });

  it('the post model output requires placeHint and allows implied', () => {
    const schema = postModelOutputSchema(seedOptions());
    const role = {
      ...generatorOutput(),
      employer: { name: 'Acme', quote: 'Acme' },
      authorRelation: 'employer',
      howToApply: {
        kinds: ['connect_dm_comment'],
        email: null,
        emailQuote: '',
        links: [],
        quote: 'DM me',
      },
      placeHint: null,
    } as Record<string, unknown>;
    const post = (r: unknown) => ({
      verdict: {
        value: 'hiring',
        reason: 'hiring',
        quote: 'q',
        confidence: 'sure',
      },
      roles: [r],
    });
    expect(schema.safeParse(post(role)).success).toBe(true);
    const implied = structuredClone(role) as {
      openings: { placeStrictness: string; places: unknown[] }[];
    };
    implied.openings[0].placeStrictness = 'implied';
    implied.openings[0].places = [{ kind: 'country', code: 'IN' }];
    expect(schema.safeParse(post(implied)).success).toBe(true);
    const missing = { ...role };
    delete missing.placeHint;
    expect(schema.safeParse(post(missing)).success).toBe(false);
  });
});

describe('postModelOutputSchema', () => {
  it('converts to a strict JSON schema and reuses the listing output per role', () => {
    const json = flattenForStrict(
      z.toJSONSchema(postModelOutputSchema(seedOptions())),
    ) as { properties: { roles: { items: { properties: object } } } };
    const roleProps = Object.keys(json.properties.roles.items.properties);
    const listing = modelOutputJsonSchema(seedOptions()) as {
      properties: object;
    };
    for (const k of Object.keys(listing.properties)) {
      expect(roleProps).toContain(k);
    }
    expect(roleProps).toEqual(
      expect.arrayContaining(['employer', 'authorRelation', 'howToApply']),
    );
  });
});
