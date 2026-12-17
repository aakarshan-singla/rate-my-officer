import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreOfficial, promotionBands, MIN_REVIEWS, overall } from '../src/scoring.js';

const NOW = Date.parse('2026-12-01');
const r = (v, daysAgo = 10, ref = null) => ({
  integrity: v, responsiveness: v, competence: v, timeliness: v, courtesy: v,
  interaction_date: new Date(NOW - daysAgo * 86_400_000).toISOString(), service_ref: ref,
});

test('no public score below the minimum review count', () => {
  const s = scoreOfficial(Array(MIN_REVIEWS - 1).fill(r(5)), 3, NOW);
  assert.equal(s.rated, false);
  assert.equal(s.score, null);
});

test('few extreme reviews are shrunk toward the prior', () => {
  const s = scoreOfficial(Array(5).fill(r(1)), 3, NOW);
  assert.ok(s.score > 2 && s.score < 3, `got ${s.score}`);
});

test('many consistent reviews dominate the prior', () => {
  const s = scoreOfficial(Array(200).fill(r(5)), 3, NOW);
  assert.ok(s.score > 4.8);
  assert.ok(s.confidence > 0.9);
});

test('recent reviews outweigh old ones', () => {
  const recentGood = scoreOfficial([...Array(5).fill(r(5, 10)), ...Array(5).fill(r(1, 700))], 3, NOW);
  const recentBad = scoreOfficial([...Array(5).fill(r(1, 10)), ...Array(5).fill(r(5, 700))], 3, NOW);
  assert.ok(recentGood.score > recentBad.score);
});

test('verified reviews carry more weight', () => {
  const verifiedGood = scoreOfficial([...Array(5).fill(r(5, 10, 'APP-1')), ...Array(5).fill(r(1, 10))], 3, NOW);
  assert.ok(verifiedGood.score > 3);
});

test('integrity is weighted highest in the overall score', () => {
  const base = { integrity: 3, responsiveness: 3, competence: 3, timeliness: 3, courtesy: 3 };
  assert.ok(overall({ ...base, integrity: 5 }) > overall({ ...base, courtesy: 5 }));
});

test('promotion bands: low-confidence officials never get an adverse band', () => {
  const scored = [
    { id: 1, rated: true, score: 4.5, confidence: 0.8 },
    { id: 2, rated: true, score: 2.0, confidence: 0.3 },
    { id: 3, rated: true, score: 2.0, confidence: 0.7 },
    { id: 4, rated: false, score: null, confidence: 0.1 },
  ];
  const b = promotionBands(scored);
  assert.equal(b.get(1).band, 'Commendable');
  assert.equal(b.get(2).band, 'Meets expectations');
  assert.equal(b.get(3).band, 'Needs improvement');
  assert.equal(b.get(4).band, 'Insufficient data');
});
