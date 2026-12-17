import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIMENSIONS, GLOBAL_PRIOR, overall, promotionBands, scoreOfficial } from './scoring.js';
import { moderate } from './moderation.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const OTP_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 30 * 86_400_000;
const REVIEW_COOLDOWN_DAYS = 180;      // one review per citizen per official per ~6 months
const DAILY_REVIEW_LIMIT = 5;          // anti-brigading
const MAX_INTERACTION_AGE_DAYS = 730;  // reviews must be about recent service
const FLAGS_TO_HOLD = 3;               // distinct flags that pull a review for human review

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function createApp(db, { salt = process.env.RYO_SALT || 'dev-salt', devOtp = process.env.NODE_ENV !== 'production', now = () => Date.now() } = {}) {
  const hash = (s) => createHash('sha256').update(salt + ':' + s).digest('hex');
  const q = (sql) => db.prepare(sql);

  // ---------- helpers ----------
  function currentUser(req) {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return null;
    const row = q('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?').get(token, now());
    return row || null;
  }
  function requireUser(req, role) {
    const u = currentUser(req);
    if (!u) throw new HttpError(401, 'Sign in with your phone number first.');
    if (role && u.role !== role) throw new HttpError(403, `Only a ${role} can do this.`);
    return u;
  }

  function departmentPrior(departmentId) {
    const rows = q("SELECT r.* FROM reviews r JOIN officials o ON o.id = r.official_id WHERE o.department_id = ? AND r.status = 'published'").all(departmentId);
    if (rows.length < 20) return GLOBAL_PRIOR;
    return rows.reduce((a, r) => a + overall(r), 0) / rows.length;
  }

  function scoreFor(official) {
    const reviews = q("SELECT * FROM reviews WHERE official_id = ? AND status = 'published'").all(official.id);
    return { id: official.id, ...scoreOfficial(reviews, departmentPrior(official.department_id), now()) };
  }

  function publicOfficial(o) {
    return {
      id: o.id, name: o.name, designation: o.designation, grade: o.grade, office: o.office,
      department: o.department_name, jurisdiction: o.jurisdiction, claimed: !!o.claimed,
    };
  }

  const OFFICIAL_SELECT = `SELECT o.*, d.name AS department_name, d.jurisdiction FROM officials o JOIN departments d ON d.id = o.department_id`;

  // ---------- routes ----------
  const routes = [
    ['POST', /^\/api\/auth\/otp$/, async (req, body) => {
      const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
      if (!/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, 'Enter a valid 10-digit mobile number.');
      const code = String(randomInt(100000, 1000000));
      q('INSERT OR REPLACE INTO otps (phone_hash, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)').run(hash(phone), hash(code), now() + OTP_TTL_MS);
      // Production: send via an SMS gateway. Dev: echo it back so the app is usable locally.
      return { sent: true, ...(devOtp ? { devCode: code } : {}) };
    }],

    ['POST', /^\/api\/auth\/verify$/, async (req, body) => {
      const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
      const ph = hash(phone);
      const otp = q('SELECT * FROM otps WHERE phone_hash = ?').get(ph);
      if (!otp || otp.expires_at < now() || otp.attempts >= 5) throw new HttpError(400, 'Code expired. Request a new one.');
      q('UPDATE otps SET attempts = attempts + 1 WHERE phone_hash = ?').run(ph);
      const a = Buffer.from(otp.code_hash), b = Buffer.from(hash(String(body.code || '')));
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(400, 'Wrong code.');
      q('DELETE FROM otps WHERE phone_hash = ?').run(ph);
      q('INSERT OR IGNORE INTO users (phone_hash) VALUES (?)').run(ph);
      const user = q('SELECT * FROM users WHERE phone_hash = ?').get(ph);
      const token = randomBytes(24).toString('hex');
      q('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, user.id, now() + SESSION_TTL_MS);
      return { token, role: user.role };
    }],

    ['GET', /^\/api\/departments$/, async () => q('SELECT * FROM departments ORDER BY jurisdiction, name').all()],

    ['GET', /^\/api\/officials$/, async (req, _b, _m, url) => {
      const term = `%${(url.searchParams.get('q') || '').trim()}%`;
      const dept = url.searchParams.get('department');
      const rows = q(`${OFFICIAL_SELECT} WHERE (o.name LIKE ? OR o.designation LIKE ? OR o.office LIKE ?) ${dept ? 'AND o.department_id = ?' : ''} ORDER BY o.name LIMIT 50`)
        .all(...[term, term, term, ...(dept ? [Number(dept)] : [])]);
      return rows.map((o) => {
        const s = scoreFor(o);
        return { ...publicOfficial(o), score: s.score, reviewCount: s.reviewCount };
      });
    }],

    ['GET', /^\/api\/officials\/(\d+)$/, async (req, _b, [, id]) => {
      const o = q(`${OFFICIAL_SELECT} WHERE o.id = ?`).get(Number(id));
      if (!o) throw new HttpError(404, 'Official not found.');
      const reviews = q(`SELECT r.id, r.responsiveness, r.integrity, r.competence, r.courtesy, r.timeliness,
                                r.service_type, r.interaction_date, r.body, r.created_at,
                                r.service_ref IS NOT NULL AS verified,
                                p.body AS response, p.created_at AS response_at
                         FROM reviews r LEFT JOIN responses p ON p.review_id = r.id
                         WHERE r.official_id = ? AND r.status = 'published'
                         ORDER BY r.interaction_date DESC`).all(o.id);
      return { official: publicOfficial(o), stats: scoreFor(o), reviews: reviews.map((r) => ({ ...r, verified: !!r.verified })) };
    }],

    ['POST', /^\/api\/officials\/(\d+)\/reviews$/, async (req, body, [, id]) => {
      const user = requireUser(req);
      if (user.role !== 'citizen') throw new HttpError(403, 'Officials and moderators cannot post reviews.');
      const official = q('SELECT * FROM officials WHERE id = ?').get(Number(id));
      if (!official) throw new HttpError(404, 'Official not found.');

      for (const d of Object.keys(DIMENSIONS)) {
        const v = Number(body[d]);
        if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, `Rate ${d} from 1 to 5.`);
      }
      if (!body.service_type || String(body.service_type).length > 100) throw new HttpError(400, 'Say what service you went for.');

      const date = Date.parse(body.interaction_date);
      if (Number.isNaN(date) || date > now() || now() - date > MAX_INTERACTION_AGE_DAYS * 86_400_000)
        throw new HttpError(400, 'Interaction date must be within the last two years.');

      const recent = q(`SELECT 1 FROM reviews WHERE user_id = ? AND official_id = ? AND created_at > datetime(?, 'unixepoch', ?)`)
        .get(user.id, official.id, Math.floor(now() / 1000), `-${REVIEW_COOLDOWN_DAYS} days`);
      if (recent) throw new HttpError(429, 'You have already reviewed this official recently.');
      const today = q(`SELECT COUNT(*) AS n FROM reviews WHERE user_id = ? AND created_at > datetime(?, 'unixepoch', '-1 day')`).get(user.id, Math.floor(now() / 1000));
      if (today.n >= DAILY_REVIEW_LIMIT) throw new HttpError(429, 'Daily review limit reached.');

      const mod = moderate(body.body);
      if (!mod.ok) throw new HttpError(422, 'Review needs changes.', { errors: mod.errors });

      const ref = body.service_ref ? String(body.service_ref).trim().slice(0, 64) : null;
      const r = q(`INSERT INTO reviews (official_id, user_id, responsiveness, integrity, competence, courtesy, timeliness,
                                        service_type, service_ref, interaction_date, body, status, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime(?, 'unixepoch'))`)
        .run(official.id, user.id, ...Object.keys(DIMENSIONS).map((d) => Number(body[d])),
          String(body.service_type), ref, new Date(date).toISOString().slice(0, 10), mod.body, mod.status, Math.floor(now() / 1000));
      if (mod.status === 'under_review') q("INSERT INTO moderation_log (review_id, action, note) VALUES (?, 'held', 'allegation keyword')").run(r.lastInsertRowid);
      return { id: Number(r.lastInsertRowid), status: mod.status, notice: mod.notice };
    }],

    ['POST', /^\/api\/reviews\/(\d+)\/flag$/, async (req, body, [, id]) => {
      const user = requireUser(req);
      const reason = String(body.reason || '').trim();
      if (!reason) throw new HttpError(400, 'Give a reason for flagging.');
      const review = q('SELECT * FROM reviews WHERE id = ?').get(Number(id));
      if (!review) throw new HttpError(404, 'Review not found.');
      const ins = q('INSERT OR IGNORE INTO flags (review_id, user_id, reason) VALUES (?, ?, ?)').run(review.id, user.id, reason.slice(0, 500));
      if (ins.changes) {
        q('UPDATE reviews SET flag_count = flag_count + 1 WHERE id = ?').run(review.id);
        if (review.flag_count + 1 >= FLAGS_TO_HOLD && review.status === 'published') {
          q("UPDATE reviews SET status = 'under_review' WHERE id = ?").run(review.id);
          q("INSERT INTO moderation_log (review_id, action, note) VALUES (?, 'held', 'flag threshold')").run(review.id);
        }
      }
      return { flagged: true };
    }],

    // Right of reply — the official responds publicly, once per review.
    ['POST', /^\/api\/reviews\/(\d+)\/response$/, async (req, body, [, id]) => {
      const user = requireUser(req, 'official');
      const review = q('SELECT * FROM reviews WHERE id = ?').get(Number(id));
      if (!review || review.official_id !== user.official_id) throw new HttpError(403, 'You can only respond to reviews about you.');
      const mod = moderate(body.body);
      if (!mod.ok) throw new HttpError(422, 'Response needs changes.', { errors: mod.errors });
      q('INSERT INTO responses (review_id, official_id, body) VALUES (?, ?, ?) ON CONFLICT(review_id) DO UPDATE SET body = excluded.body')
        .run(review.id, user.official_id, mod.body);
      return { ok: true };
    }],

    // An official claims their profile by matching their service employee code
    // (in production: verified against HRMS / e-HRMS rather than self-asserted).
    ['POST', /^\/api\/officials\/(\d+)\/claim$/, async (req, body, [, id]) => {
      const user = requireUser(req);
      const o = q('SELECT * FROM officials WHERE id = ?').get(Number(id));
      if (!o || !o.employee_code || o.employee_code !== String(body.employee_code || '')) throw new HttpError(403, 'Employee code does not match.');
      if (o.claimed) throw new HttpError(409, 'Profile already claimed.');
      if (q('SELECT 1 FROM reviews WHERE user_id = ?').get(user.id)) throw new HttpError(403, 'This account has posted reviews and cannot become an official account.');
      q('UPDATE officials SET claimed = 1 WHERE id = ?').run(o.id);
      q("UPDATE users SET role = 'official', official_id = ? WHERE id = ?").run(o.id, user.id);
      return { ok: true };
    }],

    ['GET', /^\/api\/moderation\/queue$/, async (req) => {
      requireUser(req, 'moderator');
      return q(`SELECT r.*, o.name AS official_name FROM reviews r JOIN officials o ON o.id = r.official_id
                WHERE r.status = 'under_review' ORDER BY r.created_at`).all();
    }],

    ['POST', /^\/api\/moderation\/(\d+)$/, async (req, body, [, id]) => {
      const mod = requireUser(req, 'moderator');
      const action = body.action;
      if (!['publish', 'remove'].includes(action)) throw new HttpError(400, 'action must be publish or remove.');
      if (!body.note) throw new HttpError(400, 'A note is required for the audit log.');
      q('UPDATE reviews SET status = ? WHERE id = ?').run(action === 'publish' ? 'published' : 'removed', Number(id));
      q('INSERT INTO moderation_log (review_id, actor_id, action, note) VALUES (?, ?, ?, ?)').run(Number(id), mod.id, action, String(body.note));
      return { ok: true };
    }],

    // Promotion report: per department, officials grouped by grade, each with a band.
    ['GET', /^\/api\/departments\/(\d+)\/promotion-report$/, async (req, _b, [, id]) => {
      const dept = q('SELECT * FROM departments WHERE id = ?').get(Number(id));
      if (!dept) throw new HttpError(404, 'Department not found.');
      const officials = q(`${OFFICIAL_SELECT} WHERE o.department_id = ?`).all(dept.id);
      const byGrade = new Map();
      for (const o of officials) {
        const key = o.grade || 'Ungraded';
        if (!byGrade.has(key)) byGrade.set(key, []);
        byGrade.get(key).push({ o, s: scoreFor(o) });
      }
      const grades = [];
      for (const [grade, list] of byGrade) {
        const bands = promotionBands(list.map((x) => x.s));
        grades.push({
          grade,
          officials: list
            .map(({ o, s }) => ({ ...publicOfficial(o), score: s.score, reviewCount: s.reviewCount, confidence: s.confidence, ...bands.get(o.id) }))
            .sort((a, b) => (b.score ?? -1) - (a.score ?? -1)),
        });
      }
      return {
        department: dept,
        note: 'Citizen rating is one input to promotion alongside APAR, seniority and vigilance clearance. It is never the sole basis, and an adverse band requires adequate review volume.',
        grades,
      };
    }],
  ];

  // ---------- dispatcher ----------
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) {
        for (const [method, re, fn] of routes) {
          const m = url.pathname.match(re);
          if (m && req.method === method) {
            const body = method === 'POST' ? await readJson(req) : {};
            return send(res, 200, await fn(req, body, m, url));
          }
        }
        throw new HttpError(404, 'Not found.');
      }
      return serveStatic(url.pathname, res);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      const status = e instanceof HttpError ? e.status : 500;
      send(res, status, { error: status === 500 ? 'Server error.' : e.message, ...(e.extra || {}) });
    }
  };
}

async function readJson(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 20_000) throw new HttpError(413, 'Request too large.');
  }
  if (!data) return {};
  try { return JSON.parse(data); } catch { throw new HttpError(400, 'Invalid JSON.'); }
}

function send(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(obj));
}

async function serveStatic(pathname, res) {
  const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
  const file = join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) throw new HttpError(404, 'Not found.');
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    const data = await readFile(join(PUBLIC_DIR, 'index.html')); // SPA fallback
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(data);
  }
}
