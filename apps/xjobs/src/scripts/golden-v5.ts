/**
 * One-off: moves the golden labels (listing cases and post roles) from the v4
 * opening (`places` + `placeStrictness`) to the v5 opening (`places` + `scope`),
 * by the facts' own translation (`translateOpening`). Company places go to
 * `expected.companyLocation` (or the role's `facts.companyLocation`).
 *
 *   pnpm exec tsx --conditions=@xjobs/source --tsconfig tsconfig.app.json src/scripts/golden-v5.ts
 *
 * Idempotent: an opening with a `scope` is left as it is. Deleted once run.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { translateOpening } from 'src/modules/facts/rules/scope';
import { GOLDEN_CASES_DIR } from 'src/modules/processor/golden/golden';
import { POST_GOLDEN_FILE } from 'src/modules/processor/golden/posts/golden-posts';
import type { Place } from 'src/modules/processor/schema/extraction';
import type { OpeningV4 } from 'src/modules/processor/schema/extraction-v4';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A golden place to a document place (golden cities carry no city id). */
const toPlace = (p: Json): Place =>
  (p.kind === 'city' ? { ...p, cityId: null } : p) as Place;

/** A document place back to a golden one. */
const toGolden = (p: Place): Json => {
  if (p.kind !== 'city') return p;
  const { cityId: _cityId, ...rest } = p as Json;
  return rest;
};

const key = (p: Json): string => JSON.stringify(p);

/** The v5 openings and company places of one v4 label; null when already v5. */
function convertOpenings(
  openings: Json[],
): { openings: Json[]; company: Json[] } | null {
  if (openings.every((o) => 'scope' in o)) return null;
  const company = new Map<string, Json>();
  const out = openings.map((o) => {
    const t = translateOpening({
      arrangements: o.arrangements,
      places: (o.places as Json[]).map(toPlace),
      placeStrictness: o.placeStrictness as OpeningV4['placeStrictness'],
      timezones: [],
      quote: '',
      confidence: 'sure',
      decidedBy: 'generator',
    });
    for (const p of t.company) company.set(key(toGolden(p)), toGolden(p));
    return {
      arrangements: o.arrangements,
      places: t.places.map(toGolden),
      scope: { kind: t.scope.kind, places: t.scope.places.map(toGolden) },
      ...(o.timezones !== undefined ? { timezones: o.timezones } : {}),
    };
  });
  return { openings: out, company: [...company.values()] };
}

/** Rebuilds `facts` with v5 openings and `companyLocation` right after them. */
function convertFacts(facts: Json): Json {
  if (!Array.isArray(facts.openings)) return facts;
  const converted = convertOpenings(facts.openings);
  if (!converted) return facts;
  const out: Json = {};
  for (const [k, v] of Object.entries(facts)) {
    if (k !== 'openings') {
      out[k] = v;
      continue;
    }
    out.openings = converted.openings;
    out.companyLocation = converted.company;
  }
  return out;
}

let listings = 0;
for (const file of readdirSync(GOLDEN_CASES_DIR).filter((f) =>
  f.endsWith('.json'),
)) {
  const path = join(GOLDEN_CASES_DIR, file);
  const c = JSON.parse(readFileSync(path, 'utf8')) as Json;
  const expected = convertFacts(c.expected);
  if (expected === c.expected) continue;
  writeFileSync(
    path,
    `${JSON.stringify({ ...c, expected }, null, 2)}\n`,
    'utf8',
  );
  listings++;
}

let roles = 0;
const posts = JSON.parse(readFileSync(POST_GOLDEN_FILE, 'utf8')) as Json[];
for (const p of posts)
  for (const r of p.roles as Json[]) {
    const facts = convertFacts(r.facts);
    if (facts === r.facts) continue;
    r.facts = facts;
    roles++;
  }
writeFileSync(POST_GOLDEN_FILE, `${JSON.stringify(posts, null, 2)}\n`, 'utf8');

console.log(`converted ${listings} listing cases and ${roles} post roles`);
