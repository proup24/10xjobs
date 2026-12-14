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
  /**
   * The uncovered main and must units made only of languages or of frameworks that imply
   * one, not covered through the language (rule 2); a framework reads "dotnet (csharp)".
   */
  missingLanguages: string[];
  niceCovered: string[];
  niceMissing: string[];
  /**
   * How many main and must units your technologies cover. The automatic email needs at least
   * one (a pass with no main unit and nothing required covered is held); a detail without it
   * (written before the field) reads as 0.
   */
  requiredCovered: number;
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
  /**
   * Whether the unit is unsure: in a group, any member requirement is; outside a group (the
   * same technology listed more than once), every copy is.
   */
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

/**
 * Requirements sharing a group are one unit, each technology counted once in it. Every other
 * requirement is its own unit, except that the same technology listed again outside a group
 * (same code, or same text when uncoded) joins the first one, at the highest kind. Units keep
 * the order they first appear in.
 */
function unitsOf(stack: TechStack): Unit[] {
  const minOf = new Map(stack.groups.map((g) => [g.id, g.min]));
  const units = new Map<string, Unit>();
  for (const r of stack.requirements) {
    const code = r.technology.code;
    const label = code ?? r.technology.text;
    const member = code !== null ? `c:${code}` : `t:${label}`;
    const group = r.group;
    const grouped = group !== null;
    const key = grouped ? `g:${group}` : member;
    const unsure = r.confidence === 'unsure';
    let unit = units.get(key);
    if (!unit) {
      unit = {
        kind: r.kind,
        min: group !== null ? (minOf.get(group) ?? 1) : 1,
        codes: [],
        labels: [],
        unsure,
      };
      units.set(key, unit);
    } else {
      unit.unsure = grouped ? unit.unsure || unsure : unit.unsure && unsure;
    }
    if (KIND_RANK[r.kind] > KIND_RANK[unit.kind]) unit.kind = r.kind;
    const seen = unit.codes.some((c, i) =>
      code !== null ? c === code : c === null && unit.labels[i] === label,
    );
    if (!seen) {
      unit.codes.push(code);
      unit.labels.push(label);
    }
  }
  return [...units.values()];
}

/**
 * Three rules, in order. Rule 1: a job with main units, none covered by your main
 * technologies, fails. Rule 2: a main or must unit made only of languages or of frameworks that
 * imply one, not covered by your technologies or the language behind them, fails. Otherwise the
 * stack passes, listing the uncovered main and must units as missing. No main or must unit at
 * all is unknown.
 *
 * `confidence` is the tech stack fact's own: an unsure fact makes any outcome unsure. A
 * fail is otherwise unsure only when every rule that fails rests on an unsure unit (rule 1:
 * every main unit is unsure, since a sure uncovered main keeps it failing whatever the unsure
 * ones are; rule 2: every failing language or framework unit is).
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
  // The languages a code stands for: itself when it is a language, else the languages it
  // implies (one level, languages only).
  const languagesOf = (code: string): string[] =>
    tech.languages.has(code)
      ? [code]
      : (tech.implies.get(code) ?? []).filter((l) => tech.languages.has(l));
  // Rule 2 units: every member coded and standing for at least one language.
  const isLanguageUnit = (u: Unit) =>
    u.codes.every((c) => c !== null && languagesOf(c).length > 0);
  // A member is language-covered when you have it, or any language it stands for.
  const languageCovered = (u: Unit) =>
    u.codes.filter(
      (c) =>
        c !== null &&
        (yours.has(c) || languagesOf(c).some((l) => yours.has(l))),
    ).length >= u.min;
  // A framework member reads "dotnet (csharp)"; a language reads as its label.
  const languageLabel = (u: Unit) =>
    u.codes
      .map((c, i) =>
        c !== null && !tech.languages.has(c)
          ? `${u.labels[i]} (${languagesOf(c).join(', ')})`
          : u.labels[i],
      )
      .join(' or ');

  const nice = units.filter((u) => u.kind === 'nice');
  const required = units.filter((u) => u.kind !== 'nice');
  const mainUnits = required.filter((u) => u.kind === 'main');
  const uncovered = required.filter((u) => !coveredBy(u, yours));
  const languageFails = uncovered.filter(
    (u) => isLanguageUnit(u) && !languageCovered(u),
  );
  const detail: StackDetail = {
    mains: mainUnits.map((u) => ({
      unit: label(u),
      covered: coveredBy(u, yours),
      mainCovered: coveredBy(u, yourMains),
    })),
    missing: uncovered.map(label),
    missingLanguages: languageFails.map(languageLabel),
    niceCovered: nice.filter((u) => coveredBy(u, yours)).map(label),
    niceMissing: nice.filter((u) => !coveredBy(u, yours)).map(label),
    requiredCovered: required.length - uncovered.length,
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
      (rule1Fails && mainUnits.some((u) => !u.unsure)) ||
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
