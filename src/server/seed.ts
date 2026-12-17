// Seeds a local database with FICTIONAL sample data for development.
// None of these officials are real people.
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { openDb, queries } from './db.ts';

const path = process.env.RYO_DB ?? 'ryo.db';
rmSync(path, { force: true });
const q = queries(openDb(path));
const salt = process.env.RYO_SALT ?? 'dev-salt';
const hash = (s: string) => createHash('sha256').update(`${salt}:${s}`).digest('hex');

const depts: [name: string, jurisdiction: string][] = [
  ['Revenue Department', 'Punjab'],
  ['Transport Department (RTO)', 'Punjab'],
  ['Municipal Corporation', 'Chandigarh UT'],
  ['Passport Seva', 'Union'],
];
for (const d of depts) q.run('INSERT INTO departments (name, jurisdiction) VALUES (?, ?)', ...d);

type SeedOfficial = [name: string, designation: string, grade: string, office: string, deptId: number, code: string, quality: number];
const officials: SeedOfficial[] = [
  ['Sample Officer A. Verma', 'Tehsildar', 'Level 10', 'Tehsil Office, Sample Town', 1, 'EMP-1001', 4.3],
  ['Sample Officer B. Gill', 'Naib Tehsildar', 'Level 8', 'Tehsil Office, Sample Town', 1, 'EMP-1002', 3.6],
  ['Sample Officer C. Sharma', 'Patwari', 'Level 5', 'Patwar Khana, Sample Village', 1, 'EMP-1003', 2.1],
  ['Sample Officer D. Kaur', 'Patwari', 'Level 5', 'Patwar Khana, Demo Village', 1, 'EMP-1004', 4.6],
  ['Sample Officer E. Bains', 'Patwari', 'Level 5', 'Patwar Khana, Test Village', 1, 'EMP-1005', 3.2],
  ['Sample Officer F. Sidhu', 'Motor Vehicle Inspector', 'Level 7', 'RTO, Sample City', 2, 'EMP-2001', 2.8],
  ['Sample Officer G. Arora', 'Licensing Clerk', 'Level 4', 'RTO, Sample City', 2, 'EMP-2002', 3.9],
  ['Sample Officer H. Mehta', 'Assistant Engineer', 'Level 10', 'Ward Office 12', 3, 'EMP-3001', 3.4],
  ['Sample Officer I. Rao', 'Passport Granting Officer', 'Level 11', 'PSK Sample City', 4, 'EMP-4001', 4.1],
];
for (const [name, designation, grade, office, deptId, code] of officials)
  q.run('INSERT INTO officials (name, designation, grade, office, department_id, employee_code) VALUES (?, ?, ?, ?, ?, ?)',
    name, designation, grade, office, deptId, code);

// Citizens + one moderator
const CITIZENS = 40;
for (let i = 0; i < CITIZENS; i++) q.run('INSERT INTO users (phone_hash) VALUES (?)', hash(String(9000000000 + i)));
q.run("INSERT INTO users (phone_hash, role) VALUES (?, 'moderator')", hash('9999999999'));

// Deterministic PRNG so seeds are reproducible
let s = 42;
const rnd = (): number => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

const services = ['Land record (fard)', 'Mutation (intkal)', 'Driving licence', 'Vehicle registration', 'Building plan approval', 'Passport', 'Income certificate'] as const;
const good = [
  'Work was done on the same day and the officer explained every step clearly.',
  'Polite, punctual, and did not ask for anything beyond the official fee.',
  'Application was processed well before the deadline under the service guarantee act.',
] as const;
const bad = [
  'Had to visit four times for a simple certificate; the officer was rarely at the desk.',
  'No explanation for the delay and the file kept getting sent back for minor issues.',
  'Rude behaviour at the counter and no clear information on what documents were needed.',
] as const;

officials.forEach(([, , , , , , quality], idx) => {
  const n = 3 + Math.floor(rnd() * 12);
  for (let k = 0; k < n; k++) {
    const dim = () => Math.max(1, Math.min(5, Math.round(quality + (rnd() - 0.5) * 2)));
    const ratings = [dim(), dim(), dim(), dim(), dim()];
    const avg = ratings.reduce((a, b) => a + b) / ratings.length;
    const body = pick(avg >= 3 ? good : bad);
    const date = new Date(Date.now() - Math.floor(rnd() * 600) * 86_400_000).toISOString().slice(0, 10);
    q.run(
      `INSERT INTO reviews (official_id, user_id, integrity, responsiveness, competence, timeliness, courtesy,
                            service_type, service_ref, interaction_date, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      idx + 1, 1 + ((idx * 7 + k) % CITIZENS), ...ratings, pick(services),
      rnd() > 0.4 ? `APP-${100000 + Math.floor(rnd() * 900000)}` : null, date, body);
  }
});

console.log(`Seeded ${path} with ${officials.length} fictional officials.`);
console.log('Moderator login: 9999999999 (OTP is shown in dev mode).');
