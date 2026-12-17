// Scoring model for Rate Your Officer.
//
// Design goals:
//  1. A handful of angry (or friendly) reviews must not swing a career.
//     -> Bayesian shrinkage toward the department mean.
//  2. Recent service matters more than service from five years ago.
//     -> Exponential recency decay.
//  3. Reviews tied to a real, verifiable interaction count more.
//     -> Weight boost when an application / grievance number is supplied.
//  4. Nobody gets a public score, or a promotion signal, on thin data.
//     -> Minimum review count before a score is shown.

import { DIMENSION_NAMES } from '../shared/types.ts';
import type { Band, Dimension, OfficialStats, Ratings } from '../shared/types.ts';

export const DIMENSIONS: Readonly<Record<Dimension, number>> = {
  integrity: 0.25,
  responsiveness: 0.2,
  competence: 0.2,
  timeliness: 0.2,
  courtesy: 0.15,
};

export const PRIOR_STRENGTH = 10;      // pseudo-reviews pulling toward the department mean
export const HALF_LIFE_DAYS = 365;     // a year-old review counts half
export const VERIFIED_BOOST = 1.5;     // review carries a service reference number
export const MIN_REVIEWS = 5;          // below this, no public score
export const GLOBAL_PRIOR = 3.0;

const DAY_MS = 86_400_000;

/** The minimum a review needs for scoring. */
export interface ScorableReview extends Ratings {
  interaction_date: string;
  service_ref: string | null;
}

export function overall(review: Ratings): number {
  let s = 0;
  for (const d of DIMENSION_NAMES) s += review[d] * DIMENSIONS[d];
  return s;
}

export function reviewWeight(review: ScorableReview, now: number = Date.now()): number {
  const ageDays = Math.max(0, (now - Date.parse(review.interaction_date)) / DAY_MS);
  const decay = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
  return decay * (review.service_ref ? VERIFIED_BOOST : 1);
}

/**
 * Score one official from their published reviews.
 * @param prior department mean (falls back to GLOBAL_PRIOR)
 */
export function scoreOfficial(
  reviews: readonly ScorableReview[],
  prior: number = GLOBAL_PRIOR,
  now: number = Date.now(),
): Omit<OfficialStats, 'id'> {
  const n = reviews.length;
  let wSum = 0;
  let xSum = 0;
  const dimSums = emptyRatings();

  for (const r of reviews) {
    const w = reviewWeight(r, now);
    wSum += w;
    xSum += w * overall(r);
    for (const d of DIMENSION_NAMES) dimSums[d] += w * r[d];
  }

  const shrink = (sum: number) => (PRIOR_STRENGTH * prior + sum) / (PRIOR_STRENGTH + wSum);
  const rated = n >= MIN_REVIEWS;
  const dimensions = emptyRatings();
  for (const d of DIMENSION_NAMES) dimensions[d] = round(shrink(dimSums[d]));

  return {
    reviewCount: n,
    effectiveReviews: round(wSum),
    rated,
    score: rated ? round(shrink(xSum)) : null,
    rawAverage: n ? round(reviews.reduce((a, r) => a + overall(r), 0) / n) : null,
    dimensions: rated ? dimensions : null,
    // 0..1 — how much the score reflects this official vs. the department prior
    confidence: round(wSum / (PRIOR_STRENGTH + wSum)),
  };
}

export interface BandInput {
  id: number;
  rated: boolean;
  score: number | null;
  confidence: number;
}
export interface BandResult {
  band: Band;
  percentile: number | null;
}

/**
 * Promotion signal for officials of the same department and grade.
 * Deliberately a *band*, not a rank, and deliberately one input among several
 * (ACR/APAR, seniority, vigilance clearance). It never decides a promotion alone.
 */
export function promotionBands(scored: readonly BandInput[]): Map<number, BandResult> {
  const rated = scored
    .filter((s): s is BandInput & { score: number } => s.rated && s.score !== null)
    .sort((a, b) => b.score - a.score);
  const out = new Map<number, BandResult>();

  rated.forEach((s, i) => {
    const percentile = rated.length === 1 ? 100 : round(100 * (1 - i / (rated.length - 1)));
    let band: Band;
    if (s.score >= 4.0 && percentile >= 80) band = 'Commendable';
    else if (s.score < 2.5) band = 'Needs improvement';
    else band = 'Meets expectations';
    // Low confidence never produces an adverse signal.
    if (band === 'Needs improvement' && s.confidence < 0.5) band = 'Meets expectations';
    out.set(s.id, { band, percentile });
  });
  for (const s of scored) if (!out.has(s.id)) out.set(s.id, { band: 'Insufficient data', percentile: null });
  return out;
}

function emptyRatings(): Ratings {
  return { integrity: 0, responsiveness: 0, competence: 0, timeliness: 0, courtesy: 0 };
}

function round(x: number): number {
  return Math.round(x * 100) / 100;
}
