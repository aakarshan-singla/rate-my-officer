const view = document.getElementById('view');
const DIMS = ['integrity', 'responsiveness', 'competence', 'timeliness', 'courtesy'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const cap = (s) => s[0].toUpperCase() + s.slice(1);

let token = localStorage.getItem('ryo_token');

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), data);
  return data;
}

function scoreBadge(score, small) {
  const cls = score == null ? 's-none' : score >= 3.8 ? 's-good' : score >= 2.8 ? 's-mid' : 's-bad';
  return `<div class="score ${small ? 'small' : ''} ${cls}" title="${score == null ? 'Not enough reviews yet' : 'Weighted score out of 5'}">${score == null ? '—' : score.toFixed(1)}</div>`;
}

// ---------- views ----------
async function listView() {
  view.innerHTML = `<input id="q" placeholder="Search by name, designation or office…" autofocus /><div id="results"></div>`;
  const q = document.getElementById('q');
  const load = async () => {
    const rows = await api(`/api/officials?q=${encodeURIComponent(q.value)}`);
    document.getElementById('results').innerHTML = rows.map((o) => `
      <a href="#/official/${o.id}" style="color:inherit;text-decoration:none"><div class="card row">
        <div><strong>${esc(o.name)}</strong><div class="muted">${esc(o.designation)} · ${esc(o.office)}<br>${esc(o.department)}, ${esc(o.jurisdiction)}</div></div>
        <div style="text-align:center">${scoreBadge(o.score)}<div class="muted">${o.reviewCount} reviews</div></div>
      </div></a>`).join('') || '<p class="muted">No officials found.</p>';
  };
  let t; q.oninput = () => { clearTimeout(t); t = setTimeout(load, 200); };
  load();
}

async function officialView(id) {
  const { official: o, stats, reviews } = await api(`/api/officials/${id}`);
  view.innerHTML = `
    <div class="card row">
      <div><h2 style="margin:0">${esc(o.name)}</h2>
        <div class="muted">${esc(o.designation)} (${esc(o.grade || '—')}) · ${esc(o.office)}<br>${esc(o.department)}, ${esc(o.jurisdiction)}
        ${o.claimed ? ' · <span class="badge">Profile claimed</span>' : ''}</div></div>
      <div style="text-align:center">${scoreBadge(stats.score)}<div class="muted">${stats.reviewCount} reviews</div></div>
    </div>
    <div class="card">
      ${stats.rated ? `<div class="bars">${DIMS.map((d) => `<div><span>${cap(d)}</span><div class="bar"><span style="width:${stats.dimensions[d] * 20}%"></span></div><span>${stats.dimensions[d].toFixed(1)}</span></div>`).join('')}</div>
        <p class="muted">Confidence ${Math.round(stats.confidence * 100)}% · raw average ${stats.rawAverage} · recent and verified reviews weigh more.</p>`
      : `<p class="muted">Needs at least 5 reviews before a score is published (${stats.reviewCount} so far).</p>`}
    </div>
    <div class="card"><h3 style="margin-top:0">Rate this officer</h3><div id="reviewForm"></div></div>
    <h3>Reviews</h3>
    ${reviews.map((r) => `<div class="card">
      <div class="row"><strong>${esc(r.service_type)}</strong>${scoreBadge(DIMS.reduce((a, d) => a + r[d], 0) / 5, true)}</div>
      <div class="muted">Interaction on ${esc(r.interaction_date)} ${r.verified ? '· <span class="badge">Verified service ref</span>' : ''}</div>
      <p>${esc(r.body)}</p>
      ${r.response ? `<div class="response"><strong>Officer's response</strong><p>${esc(r.response)}</p></div>` : ''}
      <button class="ghost" data-flag="${r.id}" style="font-size:.8rem;padding:4px 10px">Flag</button>
    </div>`).join('') || '<p class="muted">No reviews yet. Be the first.</p>'}`;

  view.querySelectorAll('[data-flag]').forEach((b) => (b.onclick = async () => {
    if (!token) return openAuth();
    const reason = prompt('Why should a moderator look at this review?');
    if (!reason) return;
    try { await api(`/api/reviews/${b.dataset.flag}/flag`, { method: 'POST', body: { reason } }); b.textContent = 'Flagged'; b.disabled = true; }
    catch (e) { alert(e.message); }
  }));
  renderReviewForm(id);
}

function renderReviewForm(id) {
  const box = document.getElementById('reviewForm');
  if (!token) { box.innerHTML = `<p class="muted">Sign in with your mobile number to post a review.</p><button id="signinToReview">Sign in</button>`; document.getElementById('signinToReview').onclick = openAuth; return; }
  const today = new Date().toISOString().slice(0, 10);
  box.innerHTML = `<form id="rf">
    <div class="stars">${DIMS.map((d) => `<label>${cap(d)}<select name="${d}" required><option value="">–</option>${[5, 4, 3, 2, 1].map((n) => `<option>${n}</option>`).join('')}</select></label>`).join('')}</div>
    <label>What did you go for? <input name="service_type" placeholder="e.g. Driving licence renewal" required maxlength="100" /></label>
    <label>Date of visit <input type="date" name="interaction_date" max="${today}" required /></label>
    <label>Application / grievance number <span class="muted">(optional — verified reviews count more)</span><input name="service_ref" maxlength="64" /></label>
    <label>What happened? <textarea name="body" rows="4" required minlength="30" placeholder="Describe the service you received. No personal details or abuse."></textarea></label>
    <div id="rfMsg"></div><button>Submit review</button></form>`;
  document.getElementById('rf').onsubmit = async (e) => {
    e.preventDefault();
    const msg = document.getElementById('rfMsg');
    const body = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api(`/api/officials/${id}/reviews`, { method: 'POST', body });
      if (r.notice) { msg.innerHTML = `<p class="notice">${esc(r.notice)}</p>`; e.target.reset(); }
      else officialView(id);
    } catch (err) {
      msg.innerHTML = `<p class="error">${esc(err.message)}</p>${(err.errors || []).map((x) => `<p class="error">• ${esc(x)}</p>`).join('')}`;
    }
  };
}

async function departmentsView() {
  const depts = await api('/api/departments');
  view.innerHTML = `<h2>Departments</h2>${depts.map((d) => `<a href="#/department/${d.id}" style="color:inherit"><div class="card">${esc(d.name)} <span class="muted">· ${esc(d.jurisdiction)}</span></div></a>`).join('')}`;
}

async function departmentView(id) {
  const r = await api(`/api/departments/${id}/promotion-report`);
  view.innerHTML = `<h2>${esc(r.department.name)} <span class="muted">· ${esc(r.department.jurisdiction)}</span></h2>
    <p class="notice">${esc(r.note)}</p>
    ${r.grades.map((g) => `<div class="card"><h3 style="margin-top:0">${esc(g.grade)}</h3><table>
      <tr><th>Officer</th><th>Score</th><th>Reviews</th><th>Promotion signal</th></tr>
      ${g.officials.map((o) => `<tr><td><a href="#/official/${o.id}">${esc(o.name)}</a><div class="muted">${esc(o.designation)}</div></td>
        <td>${o.score ?? '—'}</td><td>${o.reviewCount}</td>
        <td><span class="badge band-${esc(o.band.split(' ')[0])}">${esc(o.band)}</span>${o.percentile != null ? ` <span class="muted">p${o.percentile}</span>` : ''}</td></tr>`).join('')}
    </table></div>`).join('')}`;
}

// ---------- auth ----------
const dlg = document.getElementById('authDialog');
const form = document.getElementById('authForm');
let stage = 'phone';
function openAuth() { stage = 'phone'; form.reset(); document.getElementById('otpRow').hidden = true; document.getElementById('authSubmit').textContent = 'Send code'; document.getElementById('authError').textContent = ''; dlg.showModal(); }
form.onsubmit = async (e) => {
  if (e.submitter?.value === 'cancel') return;
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(form));
  try {
    if (stage === 'phone') {
      const r = await api('/api/auth/otp', { method: 'POST', body: { phone: fd.phone } });
      stage = 'code';
      document.getElementById('otpRow').hidden = false;
      document.getElementById('devCode').textContent = r.devCode ? `Dev mode code: ${r.devCode}` : 'Code sent by SMS.';
      document.getElementById('authSubmit').textContent = 'Verify';
    } else {
      const r = await api('/api/auth/verify', { method: 'POST', body: { phone: fd.phone, code: fd.code } });
      token = r.token; localStorage.setItem('ryo_token', token);
      dlg.close(); updateAuthBtn(); route();
    }
  } catch (err) { document.getElementById('authError').textContent = err.message; }
};
const authBtn = document.getElementById('authBtn');
function updateAuthBtn() { authBtn.textContent = token ? 'Sign out' : 'Sign in'; }
authBtn.onclick = () => { if (token) { token = null; localStorage.removeItem('ryo_token'); updateAuthBtn(); route(); } else openAuth(); };

// ---------- router ----------
async function route() {
  const h = location.hash.slice(1) || '/';
  let m;
  try {
    if ((m = h.match(/^\/official\/(\d+)/))) await officialView(m[1]);
    else if ((m = h.match(/^\/department\/(\d+)/))) await departmentView(m[1]);
    else if (h.startsWith('/departments')) await departmentsView();
    else await listView();
  } catch (e) { view.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
window.onhashchange = route;
updateAuthBtn();
route();
