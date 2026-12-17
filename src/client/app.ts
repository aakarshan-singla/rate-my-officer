import { DIMENSION_NAMES } from '../shared/types.ts';
import type {
  ApiError, Department, OfficialProfile, OfficialSummary, PromotionReport, Ratings, ReviewCreated,
} from '../shared/types.ts';

// ---------- DOM helpers ----------
function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
}
const view = $('view');
const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- API ----------
class ApiFailure extends Error {
  readonly errors: string[];
  constructor(body: ApiError) {
    super(body.error);
    this.errors = body.errors ?? [];
  }
}

let token: string | null = localStorage.getItem('ryo_token');

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data: unknown = await res.json();
  if (!res.ok) throw new ApiFailure(data as ApiError);
  return data as T;
}

function scoreBadge(score: number | null, small = false): string {
  const cls = score == null ? 's-none' : score >= 3.8 ? 's-good' : score >= 2.8 ? 's-mid' : 's-bad';
  const title = score == null ? 'Not enough reviews yet' : 'Weighted score out of 5';
  return `<div class="score ${small ? 'small' : ''} ${cls}" title="${title}">${score == null ? '—' : score.toFixed(1)}</div>`;
}

const avgOf = (r: Ratings): number => DIMENSION_NAMES.reduce((a, d) => a + r[d], 0) / DIMENSION_NAMES.length;

// ---------- views ----------
async function listView(): Promise<void> {
  view.innerHTML = `<input id="q" placeholder="Search by name, designation or office…" autofocus /><div id="results"></div>`;
  const input = $<HTMLInputElement>('q');
  const load = async () => {
    const rows = await api<OfficialSummary[]>(`/api/officials?q=${encodeURIComponent(input.value)}`);
    $('results').innerHTML = rows.map((o) => `
      <a href="#/official/${o.id}" class="plain"><div class="card row">
        <div><strong>${esc(o.name)}</strong><div class="muted">${esc(o.designation)} · ${esc(o.office)}<br>${esc(o.department)}, ${esc(o.jurisdiction)}</div></div>
        <div class="center">${scoreBadge(o.score)}<div class="muted">${o.reviewCount} reviews</div></div>
      </div></a>`).join('') || '<p class="muted">No officials found.</p>';
  };
  let t: ReturnType<typeof setTimeout> | undefined;
  input.oninput = () => { clearTimeout(t); t = setTimeout(load, 200); };
  await load();
}

async function officialView(id: string): Promise<void> {
  const { official: o, stats, reviews } = await api<OfficialProfile>(`/api/officials/${id}`);
  const dims = stats.dimensions;
  view.innerHTML = `
    <div class="card row">
      <div><h2 class="flush">${esc(o.name)}</h2>
        <div class="muted">${esc(o.designation)} (${esc(o.grade ?? '—')}) · ${esc(o.office)}<br>${esc(o.department)}, ${esc(o.jurisdiction)}
        ${o.claimed ? ' · <span class="badge">Profile claimed</span>' : ''}</div></div>
      <div class="center">${scoreBadge(stats.score)}<div class="muted">${stats.reviewCount} reviews</div></div>
    </div>
    <div class="card">
      ${dims
        ? `<div class="bars">${DIMENSION_NAMES.map((d) => `<div><span>${cap(d)}</span><div class="bar"><span style="width:${dims[d] * 20}%"></span></div><span>${dims[d].toFixed(1)}</span></div>`).join('')}</div>
           <p class="muted">Confidence ${Math.round(stats.confidence * 100)}% · raw average ${stats.rawAverage} · recent and verified reviews weigh more.</p>`
        : `<p class="muted">Needs at least 5 reviews before a score is published (${stats.reviewCount} so far).</p>`}
    </div>
    <div class="card"><h3 class="flush">Rate this officer</h3><div id="reviewForm"></div></div>
    <h3>Reviews</h3>
    ${reviews.map((r) => `<div class="card">
      <div class="row"><strong>${esc(r.service_type)}</strong>${scoreBadge(avgOf(r), true)}</div>
      <div class="muted">Interaction on ${esc(r.interaction_date)} ${r.verified ? '· <span class="badge">Verified service ref</span>' : ''}</div>
      <p>${esc(r.body)}</p>
      ${r.response ? `<div class="response"><strong>Officer's response</strong><p>${esc(r.response)}</p></div>` : ''}
      <button class="ghost tiny" data-flag="${r.id}">Flag</button>
    </div>`).join('') || '<p class="muted">No reviews yet. Be the first.</p>'}`;

  view.querySelectorAll<HTMLButtonElement>('[data-flag]').forEach((b) => {
    b.onclick = async () => {
      if (!token) return openAuth();
      const reason = prompt('Why should a moderator look at this review?');
      if (!reason) return;
      try {
        await api(`/api/reviews/${b.dataset.flag}/flag`, { reason });
        b.textContent = 'Flagged';
        b.disabled = true;
      } catch (e) {
        alert((e as Error).message);
      }
    };
  });
  renderReviewForm(id);
}

function renderReviewForm(id: string): void {
  const box = $('reviewForm');
  if (!token) {
    box.innerHTML = `<p class="muted">Sign in with your mobile number to post a review.</p><button id="signinToReview">Sign in</button>`;
    $('signinToReview').onclick = openAuth;
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  box.innerHTML = `<form id="rf">
    <div class="stars">${DIMENSION_NAMES.map((d) => `<label>${cap(d)}<select name="${d}" required><option value="">–</option>${[5, 4, 3, 2, 1].map((n) => `<option>${n}</option>`).join('')}</select></label>`).join('')}</div>
    <label>What did you go for? <input name="service_type" placeholder="e.g. Driving licence renewal" required maxlength="100" /></label>
    <label>Date of visit <input type="date" name="interaction_date" max="${today}" required /></label>
    <label>Application / grievance number <span class="muted">(optional — verified reviews count more)</span><input name="service_ref" maxlength="64" /></label>
    <label>What happened? <textarea name="body" rows="4" required minlength="30" placeholder="Describe the service you received. No personal details or abuse."></textarea></label>
    <div id="rfMsg"></div><button>Submit review</button></form>`;

  const form = $<HTMLFormElement>('rf');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const msg = $('rfMsg');
    const body = Object.fromEntries(new FormData(form));
    try {
      const r = await api<ReviewCreated>(`/api/officials/${id}/reviews`, body);
      if (r.notice) {
        msg.innerHTML = `<p class="notice">${esc(r.notice)}</p>`;
        form.reset();
      } else {
        await officialView(id);
      }
    } catch (err) {
      const errors = err instanceof ApiFailure ? err.errors : [];
      msg.innerHTML = `<p class="error">${esc((err as Error).message)}</p>${errors.map((x) => `<p class="error">• ${esc(x)}</p>`).join('')}`;
    }
  };
}

async function departmentsView(): Promise<void> {
  const depts = await api<Department[]>('/api/departments');
  view.innerHTML = `<h2>Departments</h2>${depts.map((d) =>
    `<a href="#/department/${d.id}" class="plain"><div class="card">${esc(d.name)} <span class="muted">· ${esc(d.jurisdiction)}</span></div></a>`).join('')}`;
}

async function departmentView(id: string): Promise<void> {
  const r = await api<PromotionReport>(`/api/departments/${id}/promotion-report`);
  view.innerHTML = `<h2>${esc(r.department.name)} <span class="muted">· ${esc(r.department.jurisdiction)}</span></h2>
    <p class="notice">${esc(r.note)}</p>
    ${r.grades.map((g) => `<div class="card"><h3 class="flush">${esc(g.grade)}</h3><table>
      <tr><th>Officer</th><th>Score</th><th>Reviews</th><th>Promotion signal</th></tr>
      ${g.officials.map((o) => `<tr><td><a href="#/official/${o.id}">${esc(o.name)}</a><div class="muted">${esc(o.designation)}</div></td>
        <td>${o.score ?? '—'}</td><td>${o.reviewCount}</td>
        <td><span class="badge band-${esc(o.band.split(' ')[0])}">${esc(o.band)}</span>${o.percentile != null ? ` <span class="muted">p${o.percentile}</span>` : ''}</td></tr>`).join('')}
    </table></div>`).join('')}`;
}

// ---------- auth ----------
const dlg = $<HTMLDialogElement>('authDialog');
const authForm = $<HTMLFormElement>('authForm');
const authBtn = $<HTMLButtonElement>('authBtn');
let stage: 'phone' | 'code' = 'phone';

function openAuth(): void {
  stage = 'phone';
  authForm.reset();
  $('otpRow').hidden = true;
  $('authSubmit').textContent = 'Send code';
  $('authError').textContent = '';
  dlg.showModal();
}

authForm.onsubmit = async (e: SubmitEvent) => {
  if ((e.submitter as HTMLButtonElement | null)?.value === 'cancel') return;
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(authForm)) as { phone?: string; code?: string };
  try {
    if (stage === 'phone') {
      const r = await api<{ sent: boolean; devCode?: string }>('/api/auth/otp', { phone: fd.phone });
      stage = 'code';
      $('otpRow').hidden = false;
      $('devCode').textContent = r.devCode ? `Dev mode code: ${r.devCode}` : 'Code sent by SMS.';
      $('authSubmit').textContent = 'Verify';
    } else {
      const r = await api<{ token: string }>('/api/auth/verify', { phone: fd.phone, code: fd.code });
      token = r.token;
      localStorage.setItem('ryo_token', token);
      dlg.close();
      updateAuthBtn();
      await route();
    }
  } catch (err) {
    $('authError').textContent = (err as Error).message;
  }
};

function updateAuthBtn(): void {
  authBtn.textContent = token ? 'Sign out' : 'Sign in';
}
authBtn.onclick = () => {
  if (!token) return openAuth();
  token = null;
  localStorage.removeItem('ryo_token');
  updateAuthBtn();
  void route();
};

// ---------- router ----------
async function route(): Promise<void> {
  const h = location.hash.slice(1) || '/';
  let m: RegExpMatchArray | null;
  try {
    if ((m = h.match(/^\/official\/(\d+)/))) await officialView(m[1]!);
    else if ((m = h.match(/^\/department\/(\d+)/))) await departmentView(m[1]!);
    else if (h.startsWith('/departments')) await departmentsView();
    else await listView();
  } catch (e) {
    view.innerHTML = `<p class="error">${esc((e as Error).message)}</p>`;
  }
}

window.onhashchange = () => void route();
updateAuthBtn();
void route();
