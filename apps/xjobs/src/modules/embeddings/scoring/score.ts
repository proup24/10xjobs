import { cosine } from './vectors';

export interface ProfileVector {
  profileId: string;
  vector: number[];
}

export interface Relevance {
  bestScore: number | null;
  bestProfileId: string | null;
  /** Text and history scores of the best profile. */
  textScore: number | null;
  historyScore: number | null;
}

/**
 * Score a job against each profile. A profile's score is the larger of its best chunk
 * cosine and its history score (`historyBest`, when it has one).
 */
export function scoreJob(
  chunks: readonly ArrayLike<number>[],
  profiles: ProfileVector[],
  historyBest: Map<string, number>,
): { byProfile: Map<string, number>; relevance: Relevance } {
  const byProfile = new Map<string, number>();
  const relevance: Relevance = {
    bestScore: null,
    bestProfileId: null,
    textScore: null,
    historyScore: null,
  };

  for (const profile of profiles) {
    let textScore = -Infinity;
    for (const chunk of chunks) {
      textScore = Math.max(textScore, cosine(chunk, profile.vector));
    }
    const historyScore = historyBest.get(profile.profileId) ?? null;
    const score = Math.max(textScore, historyScore ?? -Infinity);
    byProfile.set(profile.profileId, score);

    // Strictly greater: a tie keeps the earlier profile.
    if (relevance.bestScore === null || score > relevance.bestScore) {
      relevance.bestScore = score;
      relevance.bestProfileId = profile.profileId;
      relevance.textScore = textScore;
      relevance.historyScore = historyScore;
    }
  }

  return { byProfile, relevance };
}

/** Null under `minHistory` history scores (or with none); otherwise the lowest minus `margin`. */
export function cutoffFor(
  historyScores: number[],
  margin: number,
  minHistory: number,
): number | null {
  if (historyScores.length === 0 || historyScores.length < minHistory) {
    return null;
  }
  return Math.min(...historyScores) - margin;
}

/**
 * True only when every scored profile is below its cutoff. A profile with no cutoff
 * (null or missing) counts as not below, so the answer is false.
 */
export function wouldSkip(
  byProfile: Map<string, number>,
  cutoffs: Map<string, number | null>,
): boolean {
  if (byProfile.size === 0 || cutoffs.size === 0) return false;
  for (const [profileId, score] of byProfile) {
    const cutoff = cutoffs.get(profileId) ?? null;
    // `!(score < cutoff)`, not `score >= cutoff`: a NaN score or cutoff passes.
    if (cutoff === null || !(score < cutoff)) return false;
  }
  return true;
}
