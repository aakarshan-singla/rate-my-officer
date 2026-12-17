import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MIN_REVIEWS, overall, promotionBands, scoreOfficial } from '../src/server/scoring.ts';
import type { BandInput, ScorableReview } from '../src/server/scoring.ts';
import type { Ratings } from '../src/shared/types.ts';

const NOW = Date.parse('2026-12-01');
const r = (v: number, daysAgo = 10, ref: string | null = null): ScorableReview => ({
  integrity: v, responsiveness: v, competence: v, timeliness: v, courtesy: v,
  interaction_date: new Date(NOW - daysAgo * 86_400_000).toISOString(), service_ref: ref,
});
const times = (n: number, x: ScorableReview): ScorableReview[] => Array.from({ length: n }, () => x);

test('no public score below the minimum review count', () => {
  const s = scoreOfficial(times(MIN_REVIEWS - 1, r(5)), 3, NOW);
  assert.equal(s.rated, false);
  assert.equal(s.score, null);
});

test('few extreme reviews are shrunk toward the prior', () => {
  const s = scoreOfficial(times(5, r(1)), 3, NOW);
  assert.ok(s.score !== null && s.score > 2 && s.score < 3, `got ${s.score}`);
});

test('many consistent reviews dominate the prior', () => {
  const s = scoreOfficial(times(200, r(5)), 3, NOW);
  assert.ok(s.score !== null && s.score > 4.8);
  assert.ok(s.confidence > 0.9);
});

test('recent reviews outweigh old ones', () => {
  const recentGood = scoreOfficial([...times(5, r(5, 10)), ...times(5, r(1, 700))], 3, NOW);
  const recentBad = scoreOfficial([...times(5, r(1, 10)), ...times(5, r(5, 700))], 3, NOW);
  assert.ok(recentGood.score! > recentBad.score!);
});

test('verified reviews carry more weight', () => {
  const s = scoreOfficial([...times(5, r(5, 10, 'APP-1')), ...times(5, r(1, 10))], 3, NOW);
  assert.ok(s.score! > 3);
});

test('integrity is weighted highest in the overall score', () => {
  const base: Ratings = { integrity: 3, responsiveness: 3, competence: 3, timeliness: 3, courtesy: 3 };
  assert.ok(overall({ ...base, integrity: 5 }) > overall({ ...base, courtesy: 5 }));
});

test('promotion bands: low-confidence officials never get an adverse band', () => {
  const scored: BandInput[] = [
    { id: 1, rated: true, score: 4.5, confidence: 0.8 },
    { id: 2, rated: true, score: 2.0, confidence: 0.3 },
    { id: 3, rated: true, score: 2.0, confidence: 0.7 },
    { id: 4, rated: false, score: null, confidence: 0.1 },
  ];
  const b = promotionBands(scored);
  assert.equal(b.get(1)?.band, 'Commendable');
  assert.equal(b.get(2)?.band, 'Meets expectations');
  assert.equal(b.get(3)?.band, 'Needs improvement');
  assert.equal(b.get(4)?.band, 'Insufficient data');
});
