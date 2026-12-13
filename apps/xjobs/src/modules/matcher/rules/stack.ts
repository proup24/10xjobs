import type { Requirement, TechStack } from 'src/modules/processor/schema';
import { restsOn, type Check, type Confidence, type MatchSkill } from './types';

/** What the matcher reads of `tech_tags`: exact codes only, never `family`. */
export interface TechInfo {
  /** tech tag code -> codes it implies (`tech_tags.implies`, one level). */
  implies: Map<string, string[]>;
  /** Codes of general-purpose programming languages (`tech_tags.isLanguage`). */
  languages: Set<string>;
}

export interface StackDetail {
  /** One entry per main unit, label "a or b". */
  mains: { unit: string; covered: boolean; mainCovered: boolean }[];
  /** Uncovered main and must units, uncoded ones included, in reading order. */
  missing: string[];
  /** The uncovered main and must units made only of languages (rule 2). */
  missingLanguages: string[];
  niceCovered: string[];
  niceMissing: string[];
}

type Kind = Requirement['kind'];
const KIND_RANK: Record<Kind, number> = { main: 2, must: 1, nice: 0 };

interface Unit {
  kind: Kind;
  min: number;
  /** Each member's code, null when uncoded. */
  codes: (string | null)[];
  /** Each member's label: its code, or its text when uncoded. */
  labels: string[];
  /** Whether any member requirement is unsure. */
  unsure: boolean;
}

/** The skills' codes plus every code they imply (one level). */
function technologies(skills: MatchSkill[], tech: TechInfo): Set<string> {
  const out = new Set<string>();
  for (const s of skills) {
    out.add(s.technology);
    for (const implied of tech.implies.get(s.technology) ?? [])
      out.add(implied);
  }
  return out;
}

/** Requirements sharing a group are one unit; every other requirement is its own. */
function unitsOf(stack: TechStack): Unit[] {
  const minOf = new Map(stack.groups.map((g) => [g.id, g.min]));
  const units = new Map<string, Unit>();
  stack.requirements.forEach((r, i) => {
    const key = r.group === null ? `#${i}` : `g:${r.group}`;
    let unit = units.get(key);
    if (!unit) {
      unit = {
        kind: r.kind,
        min: r.group === null ? 1 : (minOf.get(r.group) ?? 1),
        codes: [],
        labels: [],
        unsure: false,
      };
      units.set(key, unit);
    }
    if (KIND_RANK[r.kind] > KIND_RANK[unit.kind]) unit.kind = r.kind;
    if (r.confidence === 'unsure') unit.unsure = true;
    unit.codes.push(r.technology.code);
    unit.labels.push(r.technology.code ?? r.technology.text);
  });
  return [...units.values()];
}

/**
 * Three rules, in order. Rule 1: a job with main units, none covered by your main
 * technologies, fails. Rule 2: a main or must unit made only of languages, not covered by
 * your technologies, fails. Otherwise the stack passes, listing the uncovered main and must
 * units as missing. No main or must unit at all is unknown.
 *
 * `confidence` is the tech stack fact's own: an unsure fact makes any outcome unsure. A
 * fail is otherwise unsure only when every rule that fails rests on an unsure unit (rule 1:
 * some main unit is unsure; rule 2: every failing language unit is).
 */
export function checkStack(
  stack: TechStack | null,
  skills: MatchSkill[],
  tech: TechInfo,
  confidence: Confidence = 'sure',
): { check: Check; missing: number | null } {
  const profileValue = skills.map((s) => s.technology);
  const mainSkills = skills.filter((s) => s.isMain).map((s) => s.technology);
  const yours = technologies(skills, tech);
  const yourMains = technologies(
    skills.filter((s) => s.isMain),
    tech,
  );
  const units = stack ? unitsOf(stack) : [];
  const label = (u: Unit) => u.labels.join(' or ');
  const coveredBy = (u: Unit, have: Set<string>) =>
    u.codes.filter((c) => c !== null && have.has(c)).length >= u.min;
  const isLanguageUnit = (u: Unit) =>
    u.codes.every((c) => c !== null && tech.languages.has(c));

  const nice = units.filter((u) => u.kind === 'nice');
  const required = units.filter((u) => u.kind !== 'nice');
  const mainUnits = required.filter((u) => u.kind === 'main');
  const uncovered = required.filter((u) => !coveredBy(u, yours));
  const languageFails = uncovered.filter(isLanguageUnit);
  const detail: StackDetail = {
    mains: mainUnits.map((u) => ({
      unit: label(u),
      covered: coveredBy(u, yours),
      mainCovered: coveredBy(u, yourMains),
    })),
    missing: uncovered.map(label),
    missingLanguages: languageFails.map(label),
    niceCovered: nice.filter((u) => coveredBy(u, yours)).map(label),
    niceMissing: nice.filter((u) => !coveredBy(u, yours)).map(label),
  };
  const jobValue = required.map(label);

  if (required.length === 0) {
    return {
      check: {
        rule: 'stack',
        outcome: 'unknown',
        jobValue: stack?.requirements.map((r) => r.technology.code) ?? null,
        profileValue,
        reason:
          units.length === 0
            ? 'job lists no tech requirements to compare'
            : 'job has no main or must requirements',
        ...restsOn(null),
        detail,
      },
      missing: null,
    };
  }

  const rule1Fails =
    mainUnits.length > 0 && !mainUnits.some((u) => coveredBy(u, yourMains));
  const rule2Fails = languageFails.length > 0;
  if (rule1Fails || rule2Fails) {
    const surely =
      (rule1Fails && !mainUnits.some((u) => u.unsure)) ||
      languageFails.some((u) => !u.unsure);
    const reason = rule1Fails
      ? `built on ${mainUnits.map(label).join(', ')}; ${
          mainSkills.length > 0
            ? `your main stack is ${mainSkills.join(', ')}`
            : 'you have no main stack'
        }`
      : `requires ${detail.missingLanguages.join(', ')}, which ${
          languageFails.length === 1 ? 'is' : 'are'
        } not in your skills`;
    return {
      check: {
        rule: 'stack',
        outcome: 'fail',
        jobValue,
        profileValue,
        reason,
        ...restsOn(confidence === 'unsure' || !surely ? 'techStack' : null),
        detail,
      },
      missing: null,
    };
  }

  return {
    check: {
      rule: 'stack',
      outcome: 'pass',
      jobValue,
      profileValue,
      reason:
        detail.missing.length > 0
          ? `Missing: ${detail.missing.join(', ')}`
          : 'your skills cover the required stack',
      ...restsOn(confidence === 'unsure' ? 'techStack' : null),
      detail,
    },
    missing: detail.missing.length,
  };
}
