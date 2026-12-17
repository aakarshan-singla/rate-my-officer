// Seeds a local database with FICTIONAL sample data for development.
// None of these officials are real people.
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { openDb } from './db.js';

const path = process.env.RYO_DB || 'ryo.db';
rmSync(path, { force: true });
const db = openDb(path);
const salt = process.env.RYO_SALT || 'dev-salt';
const hash = (s) => createHash('sha256').update(salt + ':' + s).digest('hex');

const depts = [
  ['Revenue Department', 'Punjab'],
  ['Transport Department (RTO)', 'Punjab'],
  ['Municipal Corporation', 'Chandigarh UT'],
  ['Passport Seva', 'Union'],
];
for (const d of depts) db.prepare('INSERT INTO departments (name, jurisdiction) VALUES (?, ?)').run(...d);

const officials = [
  ['Sample Officer A. Verma', 'Tehsildar', 'Level 10', 'Tehsil Office, Sample Town', 1, 'EMP-1001'],
  ['Sample Officer B. Gill', 'Naib Tehsildar', 'Level 8', 'Tehsil Office, Sample Town', 1, 'EMP-1002'],
  ['Sample Officer C. Sharma', 'Patwari', 'Level 5', 'Patwar Khana, Sample Village', 1, 'EMP-1003'],
  ['Sample Officer D. Kaur', 'Patwari', 'Level 5', 'Patwar Khana, Demo Village', 1, 'EMP-1004'],
  ['Sample Officer E. Bains', 'Patwari', 'Level 5', 'Patwar Khana, Test Village', 1, 'EMP-1005'],
  ['Sample Officer F. Sidhu', 'Motor Vehicle Inspector', 'Level 7', 'RTO, Sample City', 2, 'EMP-2001'],
  ['Sample Officer G. Arora', 'Licensing Clerk', 'Level 4', 'RTO, Sample City', 2, 'EMP-2002'],
  ['Sample Officer H. Mehta', 'Assistant Engineer', 'Level 10', 'Ward Office 12', 3, 'EMP-3001'],
  ['Sample Officer I. Rao', 'Passport Granting Officer', 'Level 11', 'PSK Sample City', 4, 'EMP-4001'],
];
for (const o of officials)
  db.prepare('INSERT INTO officials (name, designation, grade, office, department_id, employee_code) VALUES (?, ?, ?, ?, ?, ?)').run(...o);

// Citizens + one moderator
for (let i = 0; i < 40; i++) db.prepare('INSERT INTO users (phone_hash) VALUES (?)').run(hash(String(9000000000 + i)));
db.prepare("INSERT INTO users (phone_hash, role) VALUES (?, 'moderator')").run(hash('9999999999'));

// Deterministic PRNG so seeds are reproducible
let s = 42;
const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

const services = ['Land record (fard)', 'Mutation (intkal)', 'Driving licence', 'Vehicle registration', 'Building plan approval', 'Passport', 'Income certificate'];
const good = [
  'Work was done on the same day and the officer explained every step clearly.',
  'Polite, punctual, and did not ask for anything beyond the official fee.',
  'Application was processed well before the deadline under the service guarantee act.',
];
const bad = [
  'Had to visit four times for a simple certificate; the officer was rarely at the desk.',
  'No explanation for the delay and the file kept getting sent back for minor issues.',
  'Rude behaviour at the counter and no clear information on what documents were needed.',
];
// Each official gets a "true" quality so the leaderboard has signal.
const quality = [4.3, 3.6, 2.1, 4.6, 3.2, 2.8, 3.9, 3.4, 4.1];

officials.forEach((_, idx) => {
  const n = 3 + Math.floor(rnd() * 12);
  for (let k = 0; k < n; k++) {
    const q = quality[idx];
    const dim = () => Math.max(1, Math.min(5, Math.round(q + (rnd() - 0.5) * 2)));
    const ratings = [dim(), dim(), dim(), dim(), dim()];
    const avg = ratings.reduce((a, b) => a + b) / 5;
    const body = (avg >= 3 ? good : bad)[Math.floor(rnd() * 3)];
    const daysAgo = Math.floor(rnd() * 600);
    const date = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
    db.prepare(`INSERT INTO reviews (official_id, user_id, responsiveness, integrity, competence, courtesy, timeliness,
                service_type, service_ref, interaction_date, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(idx + 1, 1 + ((idx * 7 + k) % 40), ...ratings, services[Math.floor(rnd() * services.length)],
        rnd() > 0.4 ? `APP-${100000 + Math.floor(rnd() * 900000)}` : null, date, body);
  }
});

console.log(`Seeded ${path} with ${officials.length} fictional officials.`);
console.log('Moderator login: 9999999999 (OTP is shown in dev mode).');
