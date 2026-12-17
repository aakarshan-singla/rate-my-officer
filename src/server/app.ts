import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIMENSION_NAMES } from '../shared/types.ts';
import type {
  Department, OfficialProfile, OfficialStats, OfficialSummary, PromotionEntry, PromotionReport,
  PublicOfficial, PublicReview, ReviewCreated, Role,
} from '../shared/types.ts';
import { queries } from './db.ts';
import type { Db, DepartmentRow, OfficialRow, OfficialWithDeptRow, OtpRow, ReviewRow, SqlParam, UserRow } from './db.ts';
import { moderate } from './moderation.ts';
import { GLOBAL_PRIOR, overall, promotionBands, scoreOfficial } from './scoring.ts';

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const OTP_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 30 * 86_400_000;
const REVIEW_COOLDOWN_DAYS = 180;      // one review per citizen per official per ~6 months
const DAILY_REVIEW_LIMIT = 5;          // anti-brigading
const MAX_INTERACTION_AGE_DAYS = 730;  // reviews must be about recent service
const FLAGS_TO_HOLD = 3;               // distinct flags that pull a review for human review

export class HttpError extends Error {
  readonly status: number;
  readonly extra?: Record<string, unknown>;
  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export interface AppOptions {
  salt?: string;
  /** Echo OTP codes back in the response (local development only). */
  devOtp?: boolean;
  now?: () => number;
}

type Body = Record<string, unknown>;
type Handler = (req: IncomingMessage, body: Body, match: RegExpMatchArray, url: URL) => Promise<unknown>;
type Route = readonly ['GET' | 'POST', RegExp, Handler];

export function createApp(db: Db, opts: AppOptions = {}) {
  const salt = opts.salt ?? process.env.RYO_SALT ?? 'dev-salt';
  const devOtp = opts.devOtp ?? process.env.NODE_ENV !== 'production';
  const now = opts.now ?? (() => Date.now());

  const hash = (s: string) => createHash('sha256').update(`${salt}:${s}`).digest('hex');
  const q = queries(db);
  const nowSec = () => Math.floor(now() / 1000);
  const str = (v: unknown) => (v == null ? '' : String(v));
  const phoneOf = (b: Body) => str(b.phone).replace(/\D/g, '').slice(-10);

  // ---------- helpers ----------
  function currentUser(req: IncomingMessage): UserRow | undefined {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    if (!token) return undefined;
    return q.get<UserRow>(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?', token, now());
  }

  function requireUser(req: IncomingMessage, role?: Role): UserRow {
    const u = currentUser(req);
    if (!u) throw new HttpError(401, 'Sign in with your phone number first.');
    if (role && u.role !== role) throw new HttpError(403, `Only a ${role} can do this.`);
    return u;
  }

  function departmentPrior(departmentId: number): number {
    const rows = q.all<ReviewRow>(
      "SELECT r.* FROM reviews r JOIN officials o ON o.id = r.official_id WHERE o.department_id = ? AND r.status = 'published'",
      departmentId);
    if (rows.length < 20) return GLOBAL_PRIOR;
    return rows.reduce((a, r) => a + overall(r), 0) / rows.length;
  }

  function scoreFor(official: OfficialRow): OfficialStats {
    const reviews = q.all<ReviewRow>("SELECT * FROM reviews WHERE official_id = ? AND status = 'published'", official.id);
    return { id: official.id, ...scoreOfficial(reviews, departmentPrior(official.department_id), now()) };
  }

  function publicOfficial(o: OfficialWithDeptRow): PublicOfficial {
    return {
      id: o.id, name: o.name, designation: o.designation, grade: o.grade, office: o.office,
      department: o.department_name, jurisdiction: o.jurisdiction, claimed: Boolean(o.claimed),
    };
  }

  const OFFICIAL_SELECT = 'SELECT o.*, d.name AS department_name, d.jurisdiction FROM officials o JOIN departments d ON d.id = o.department_id';

  // ---------- routes ----------
  const routes: Route[] = [
    ['POST', /^\/api\/auth\/otp$/, async (_req, body) => {
      const phone = phoneOf(body);
      if (!/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, 'Enter a valid 10-digit mobile number.');
      const code = String(randomInt(100000, 1000000));
      q.run('INSERT OR REPLACE INTO otps (phone_hash, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)',
        hash(phone), hash(code), now() + OTP_TTL_MS);
      // Production: send via an SMS gateway. Dev: echo it back so the app is usable locally.
      return { sent: true, ...(devOtp ? { devCode: code } : {}) };
    }],

    ['POST', /^\/api\/auth\/verify$/, async (_req, body) => {
      const ph = hash(phoneOf(body));
      const otp = q.get<OtpRow>('SELECT * FROM otps WHERE phone_hash = ?', ph);
      if (!otp || otp.expires_at < now() || otp.attempts >= 5) throw new HttpError(400, 'Code expired. Request a new one.');
      q.run('UPDATE otps SET attempts = attempts + 1 WHERE phone_hash = ?', ph);
      const a = Buffer.from(otp.code_hash);
      const b = Buffer.from(hash(str(body.code)));
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(400, 'Wrong code.');
      q.run('DELETE FROM otps WHERE phone_hash = ?', ph);
      q.run('INSERT OR IGNORE INTO users (phone_hash) VALUES (?)', ph);
      const user = q.get<UserRow>('SELECT * FROM users WHERE phone_hash = ?', ph)!;
      const token = randomBytes(24).toString('hex');
      q.run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', token, user.id, now() + SESSION_TTL_MS);
      return { token, role: user.role };
    }],

    ['GET', /^\/api\/departments$/, async (): Promise<Department[]> =>
      q.all<DepartmentRow>('SELECT * FROM departments ORDER BY jurisdiction, name')],

    ['GET', /^\/api\/officials$/, async (_req, _b, _m, url): Promise<OfficialSummary[]> => {
      const term = `%${(url.searchParams.get('q') ?? '').trim()}%`;
      const dept = url.searchParams.get('department');
      const params: SqlParam[] = [term, term, term];
      if (dept) params.push(Number(dept));
      const rows = q.all<OfficialWithDeptRow>(
        `${OFFICIAL_SELECT} WHERE (o.name LIKE ? OR o.designation LIKE ? OR o.office LIKE ?) ${dept ? 'AND o.department_id = ?' : ''} ORDER BY o.name LIMIT 50`,
        ...params);
      return rows.map((o) => {
        const s = scoreFor(o);
        return { ...publicOfficial(o), score: s.score, reviewCount: s.reviewCount };
      });
    }],

    ['GET', /^\/api\/officials\/(\d+)$/, async (_req, _b, m): Promise<OfficialProfile> => {
      const o = q.get<OfficialWithDeptRow>(`${OFFICIAL_SELECT} WHERE o.id = ?`, Number(m[1]));
      if (!o) throw new HttpError(404, 'Official not found.');
      const reviews = q.all<Omit<PublicReview, 'verified'> & { verified: number }>(
        `SELECT r.id, r.responsiveness, r.integrity, r.competence, r.courtesy, r.timeliness,
                r.service_type, r.interaction_date, r.body, r.created_at,
                r.service_ref IS NOT NULL AS verified,
                p.body AS response, p.created_at AS response_at
         FROM reviews r LEFT JOIN responses p ON p.review_id = r.id
         WHERE r.official_id = ? AND r.status = 'published'
         ORDER BY r.interaction_date DESC`, o.id);
      return { official: publicOfficial(o), stats: scoreFor(o), reviews: reviews.map((r) => ({ ...r, verified: Boolean(r.verified) })) };
    }],

    ['POST', /^\/api\/officials\/(\d+)\/reviews$/, async (req, body, m): Promise<ReviewCreated> => {
      const user = requireUser(req);
      if (user.role !== 'citizen') throw new HttpError(403, 'Officials and moderators cannot post reviews.');
      const official = q.get<OfficialRow>('SELECT * FROM officials WHERE id = ?', Number(m[1]));
      if (!official) throw new HttpError(404, 'Official not found.');

      const ratings = DIMENSION_NAMES.map((d) => {
        const v = Number(body[d]);
        if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, `Rate ${d} from 1 to 5.`);
        return v;
      });
      const serviceType = str(body.service_type).trim();
      if (!serviceType || serviceType.length > 100) throw new HttpError(400, 'Say what service you went for.');

      const date = Date.parse(str(body.interaction_date));
      if (Number.isNaN(date) || date > now() || now() - date > MAX_INTERACTION_AGE_DAYS * 86_400_000)
        throw new HttpError(400, 'Interaction date must be within the last two years.');

      const recent = q.get(
        "SELECT 1 FROM reviews WHERE user_id = ? AND official_id = ? AND created_at > datetime(?, 'unixepoch', ?)",
        user.id, official.id, nowSec(), `-${REVIEW_COOLDOWN_DAYS} days`);
      if (recent) throw new HttpError(429, 'You have already reviewed this official recently.');
      const today = q.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM reviews WHERE user_id = ? AND created_at > datetime(?, 'unixepoch', '-1 day')", user.id, nowSec())!;
      if (today.n >= DAILY_REVIEW_LIMIT) throw new HttpError(429, 'Daily review limit reached.');

      const mod = moderate(body.body);
      if (!mod.ok) throw new HttpError(422, 'Review needs changes.', { errors: mod.errors });

      const ref = body.service_ref ? str(body.service_ref).trim().slice(0, 64) || null : null;
      const { lastInsertRowid: id } = q.run(
        `INSERT INTO reviews (official_id, user_id, ${DIMENSION_NAMES.join(', ')},
                              service_type, service_ref, interaction_date, body, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime(?, 'unixepoch'))`,
        official.id, user.id, ...ratings, serviceType, ref, new Date(date).toISOString().slice(0, 10), mod.body, mod.status, nowSec());
      if (mod.status === 'under_review')
        q.run("INSERT INTO moderation_log (review_id, action, note) VALUES (?, 'held', 'allegation keyword')", id);
      return { id, status: mod.status, notice: mod.notice };
    }],

    ['POST', /^\/api\/reviews\/(\d+)\/flag$/, async (req, body, m) => {
      const user = requireUser(req);
      const reason = str(body.reason).trim();
      if (!reason) throw new HttpError(400, 'Give a reason for flagging.');
      const review = q.get<ReviewRow>('SELECT * FROM reviews WHERE id = ?', Number(m[1]));
      if (!review) throw new HttpError(404, 'Review not found.');
      const ins = q.run('INSERT OR IGNORE INTO flags (review_id, user_id, reason) VALUES (?, ?, ?)', review.id, user.id, reason.slice(0, 500));
      if (ins.changes) {
        q.run('UPDATE reviews SET flag_count = flag_count + 1 WHERE id = ?', review.id);
        if (review.flag_count + 1 >= FLAGS_TO_HOLD && review.status === 'published') {
          q.run("UPDATE reviews SET status = 'under_review' WHERE id = ?", review.id);
          q.run("INSERT INTO moderation_log (review_id, action, note) VALUES (?, 'held', 'flag threshold')", review.id);
        }
      }
      return { flagged: true };
    }],

    // Right of reply — the official responds publicly, once per review (editable).
    ['POST', /^\/api\/reviews\/(\d+)\/response$/, async (req, body, m) => {
      const user = requireUser(req, 'official');
      const review = q.get<ReviewRow>('SELECT * FROM reviews WHERE id = ?', Number(m[1]));
      if (!review || review.official_id !== user.official_id) throw new HttpError(403, 'You can only respond to reviews about you.');
      const mod = moderate(body.body);
      if (!mod.ok) throw new HttpError(422, 'Response needs changes.', { errors: mod.errors });
      q.run('INSERT INTO responses (review_id, official_id, body) VALUES (?, ?, ?) ON CONFLICT(review_id) DO UPDATE SET body = excluded.body',
        review.id, review.official_id, mod.body);
      return { ok: true };
    }],

    // An official claims their profile by matching their service employee code
    // (in production: verified against HRMS / e-HRMS rather than self-asserted).
    ['POST', /^\/api\/officials\/(\d+)\/claim$/, async (req, body, m) => {
      const user = requireUser(req);
      const o = q.get<OfficialRow>('SELECT * FROM officials WHERE id = ?', Number(m[1]));
      if (!o || !o.employee_code || o.employee_code !== str(body.employee_code)) throw new HttpError(403, 'Employee code does not match.');
      if (o.claimed) throw new HttpError(409, 'Profile already claimed.');
      if (q.get('SELECT 1 FROM reviews WHERE user_id = ?', user.id))
        throw new HttpError(403, 'This account has posted reviews and cannot become an official account.');
      q.run('UPDATE officials SET claimed = 1 WHERE id = ?', o.id);
      q.run("UPDATE users SET role = 'official', official_id = ? WHERE id = ?", o.id, user.id);
      return { ok: true };
    }],

    ['GET', /^\/api\/moderation\/queue$/, async (req) => {
      requireUser(req, 'moderator');
      return q.all<ReviewRow & { official_name: string }>(
        `SELECT r.*, o.name AS official_name FROM reviews r JOIN officials o ON o.id = r.official_id
         WHERE r.status = 'under_review' ORDER BY r.created_at`);
    }],

    ['POST', /^\/api\/moderation\/(\d+)$/, async (req, body, m) => {
      const moderator = requireUser(req, 'moderator');
      const action = str(body.action);
      if (action !== 'publish' && action !== 'remove') throw new HttpError(400, 'action must be publish or remove.');
      const note = str(body.note).trim();
      if (!note) throw new HttpError(400, 'A note is required for the audit log.');
      q.run('UPDATE reviews SET status = ? WHERE id = ?', action === 'publish' ? 'published' : 'removed', Number(m[1]));
      q.run('INSERT INTO moderation_log (review_id, actor_id, action, note) VALUES (?, ?, ?, ?)', Number(m[1]), moderator.id, action, note);
      return { ok: true };
    }],

    // Promotion report: per department, officials grouped by grade, each with a band.
    ['GET', /^\/api\/departments\/(\d+)\/promotion-report$/, async (_req, _b, m): Promise<PromotionReport> => {
      const dept = q.get<DepartmentRow>('SELECT * FROM departments WHERE id = ?', Number(m[1]));
      if (!dept) throw new HttpError(404, 'Department not found.');
      const officials = q.all<OfficialWithDeptRow>(`${OFFICIAL_SELECT} WHERE o.department_id = ?`, dept.id);

      const byGrade = new Map<string, { o: OfficialWithDeptRow; s: OfficialStats }[]>();
      for (const o of officials) {
        const key = o.grade ?? 'Ungraded';
        const list = byGrade.get(key) ?? [];
        list.push({ o, s: scoreFor(o) });
        byGrade.set(key, list);
      }

      const grades = [...byGrade].map(([grade, list]) => {
        const bands = promotionBands(list.map((x) => x.s));
        const entries: PromotionEntry[] = list
          .map(({ o, s }) => ({
            ...publicOfficial(o), score: s.score, reviewCount: s.reviewCount, confidence: s.confidence,
            ...bands.get(o.id)!,
          }))
          .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
        return { grade, officials: entries };
      });

      return {
        department: dept,
        note: 'Citizen rating is one input to promotion alongside APAR, seniority and vigilance clearance. It is never the sole basis, and an adverse band requires adequate review volume.',
        grades,
      };
    }],
  ];

  // ---------- dispatcher ----------
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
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
      await serveStatic(url.pathname, res);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      const status = e instanceof HttpError ? e.status : 500;
      const message = e instanceof HttpError ? e.message : 'Server error.';
      send(res, status, { error: message, ...(e instanceof HttpError ? e.extra : {}) });
    }
  };
}

async function readJson(req: IncomingMessage): Promise<Body> {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 20_000) throw new HttpError(413, 'Request too large.');
  }
  if (!data) return {};
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
    return parsed as Body;
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
}

function send(res: ServerResponse, status: number, obj: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(obj));
}

async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
  const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
  const file = join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) throw new HttpError(404, 'Not found.');
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    const data = await readFile(join(PUBLIC_DIR, 'index.html')); // SPA fallback
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(data);
  }
}
