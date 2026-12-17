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

export const DIMENSIONS = {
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

export function overall(review) {
  let s = 0;
  for (const [dim, w] of Object.entries(DIMENSIONS)) s += review[dim] * w;
  return s;
}

export function reviewWeight(review, now = Date.now()) {
  const ageDays = Math.max(0, (now - Date.parse(review.interaction_date)) / DAY_MS);
  const decay = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
  return decay * (review.service_ref ? VERIFIED_BOOST : 1);
}

/**
 * Score one official from their published reviews.
 * @param {object[]} reviews published reviews
 * @param {number} prior department mean (falls back to GLOBAL_PRIOR)
 */
export function scoreOfficial(reviews, prior = GLOBAL_PRIOR, now = Date.now()) {
  const n = reviews.length;
  let wSum = 0, xSum = 0;
  const dimSums = Object.fromEntries(Object.keys(DIMENSIONS).map((d) => [d, 0]));

  for (const r of reviews) {
    const w = reviewWeight(r, now);
    wSum += w;
    xSum += w * overall(r);
    for (const d of Object.keys(DIMENSIONS)) dimSums[d] += w * r[d];
  }

  const shrink = (sum) => (PRIOR_STRENGTH * prior + sum) / (PRIOR_STRENGTH + wSum);
  const dimensions = Object.fromEntries(
    Object.entries(dimSums).map(([d, s]) => [d, round(shrink(s))]),
  );

  return {
    reviewCount: n,
    effectiveReviews: round(wSum),
    rated: n >= MIN_REVIEWS,
    score: n >= MIN_REVIEWS ? round(shrink(xSum)) : null,
    rawAverage: n ? round(reviews.reduce((a, r) => a + overall(r), 0) / n) : null,
    dimensions: n >= MIN_REVIEWS ? dimensions : null,
    // 0..1 — how much the score reflects this official vs. the department prior
    confidence: round(wSum / (PRIOR_STRENGTH + wSum)),
  };
}

/**
 * Promotion signal for officials of the same department and grade.
 * Deliberately a *band*, not a rank, and deliberately one input among several
 * (ACR/APAR, seniority, vigilance clearance). It never decides a promotion alone.
 */
export function promotionBands(scored) {
  const rated = scored.filter((s) => s.rated).sort((a, b) => b.score - a.score);
  const out = new Map();
  rated.forEach((s, i) => {
    const percentile = rated.length === 1 ? 100 : round(100 * (1 - i / (rated.length - 1)));
    let band;
    if (s.score >= 4.0 && percentile >= 80) band = 'Commendable';
    else if (s.score < 2.5) band = 'Needs improvement';
    else band = 'Meets expectations';
    // Low confidence never produces an adverse signal.
    if (band === 'Needs improvement' && s.confidence < 0.5) band = 'Meets expectations';
    out.set(s.id, { band, percentile });
  });
  for (const s of scored) if (!s.rated) out.set(s.id, { band: 'Insufficient data', percentile: null });
  return out;
}

function round(x) {
  return Math.round(x * 100) / 100;
}
