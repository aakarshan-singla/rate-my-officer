import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { moderate } from '../src/moderation.js';

let server, base, db;

before(async () => {
  db = openDb(':memory:');
  db.exec(`INSERT INTO departments (name, jurisdiction) VALUES ('Revenue', 'Punjab');
           INSERT INTO officials (name, designation, grade, office, department_id, employee_code)
           VALUES ('Test Officer', 'Tehsildar', 'L10', 'Tehsil Office', 1, 'EMP-1');`);
  server = createServer(createApp(db, { devOtp: true }));
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const call = async (path, body, token) => {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
};
const login = async (phone) => {
  const { data } = await call('/api/auth/otp', { phone });
  return (await call('/api/auth/verify', { phone, code: data.devCode })).data.token;
};
const review = (extra = {}) => ({
  integrity: 4, responsiveness: 4, competence: 4, timeliness: 3, courtesy: 5,
  service_type: 'Mutation', interaction_date: new Date().toISOString().slice(0, 10),
  body: 'Mutation was entered within a week and the process was explained clearly.', ...extra,
});

test('reviewing requires sign-in', async () => {
  assert.equal((await call('/api/officials/1/reviews', review())).status, 401);
});

test('signed-in citizen can review once; repeat is blocked', async () => {
  const t = await login('9876500001');
  const first = await call('/api/officials/1/reviews', review(), t);
  assert.equal(first.status, 200);
  assert.equal(first.data.status, 'published');
  assert.equal((await call('/api/officials/1/reviews', review(), t)).status, 429);
});

test('PII and abuse are rejected', async () => {
  const t = await login('9876500002');
  const res = await call('/api/officials/1/reviews', review({ body: 'Call him at 9812345678 — he never answers at the office, total idiot.' }), t);
  assert.equal(res.status, 422);
  assert.ok(res.data.errors.length >= 2);
});

test('allegations are held for a moderator, not hidden silently', async () => {
  const t = await login('9876500003');
  const res = await call('/api/officials/1/reviews', review({ body: 'The clerk asked for a bribe of 2000 rupees to process the file faster.' }), t);
  assert.equal(res.data.status, 'under_review');
  assert.match(res.data.notice, /Vigilance/);
  const profile = await call('/api/officials/1');
  assert.ok(!profile.data.reviews.some((r) => r.body.includes('bribe')));
});

test('three distinct flags pull a review for moderation', async () => {
  const id = (await call('/api/officials/1')).data.reviews[0].id;
  for (const p of ['9876500011', '9876500012', '9876500013']) await call(`/api/reviews/${id}/flag`, { reason: 'inaccurate' }, await login(p));
  const profile = await call('/api/officials/1');
  assert.ok(!profile.data.reviews.some((r) => r.id === id));
});

test('official claims profile and gets a right of reply', async () => {
  const t = await login('9876500020');
  assert.equal((await call('/api/officials/1/claim', { employee_code: 'WRONG' }, t)).status, 403);
  assert.equal((await call('/api/officials/1/claim', { employee_code: 'EMP-1' }, t)).status, 200);
  // Officials cannot post reviews
  assert.equal((await call('/api/officials/1/reviews', review(), t)).status, 403);
  const citizen = await login('9876500021');
  const { data } = await call('/api/officials/1/reviews', review(), citizen);
  const reply = await call(`/api/reviews/${data.id}/response`, { body: 'Thank you — we have since added a help desk for mutation queries.' }, t);
  assert.equal(reply.status, 200);
  const profile = await call('/api/officials/1');
  assert.ok(profile.data.reviews.some((r) => r.response?.includes('help desk')));
});

test('promotion report never leaks private fields', async () => {
  const { data } = await call('/api/departments/1/promotion-report');
  const o = data.grades[0].officials[0];
  assert.equal(o.band, 'Insufficient data');
  assert.equal(o.employee_code, undefined);
});

test('moderation helper', () => {
  assert.equal(moderate('short').ok, false);
  assert.equal(moderate('A perfectly normal review about a slow but polite counter.').status, 'published');
});
