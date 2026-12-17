# Rate Your Officer

> Public service must come with public accountability.

Rate and review government officials the way you'd rate any service provider — and give departments a fair, data-backed citizen signal to feed into promotions.

## What it does

- **Search any official** by name, designation or office, and see a 5-dimension score: integrity, responsiveness, competence, timeliness, courtesy.
- **Verified citizens only** — sign in with a mobile OTP. One account per number; the number is stored only as a salted hash.
- **Review real interactions** — every review states the service sought and the visit date (within 2 years). Adding an application/grievance number marks it *verified* and gives it more weight.
- **Right of reply** — officials claim their profile with their employee code and can respond publicly to each review. Officials can't post reviews.
- **Promotion report** per department and grade, with a band (*Commendable / Meets expectations / Needs improvement / Insufficient data*) and percentile.

## Why the score is hard to game

| Problem | Guard |
|---|---|
| A few angry (or friendly) reviews swing a career | Bayesian shrinkage toward the department mean (prior = 10 reviews) |
| Stale complaints haunt someone forever | Recency decay, 1-year half-life |
| Fake / drive-by reviews | OTP-verified accounts, verified-reference boost, 1 review per official per 180 days, 5 reviews/day cap |
| Thin data | No public score under 5 reviews; no adverse promotion band under 50% confidence |
| Brigading against a review | 3 distinct flags send it to a human moderator; every decision is audit-logged |

## Guardrails for officials

- Only **official-capacity** data is stored: name, designation, grade, office, department. No home address, family or personal phone — ever.
- Reviews containing phone numbers, emails, Aadhaar/PAN-like numbers or home addresses are rejected, as is abusive language.
- Reviews alleging **bribery, harassment or other crimes** are held for a moderator rather than auto-published, and the citizen is pointed to the Vigilance Bureau / CVC, which can actually act on them. An anonymous review site is not a court.
- The promotion signal is **one input** alongside APAR, seniority and vigilance clearance — never the sole basis.

## Run it

100% TypeScript, strict mode. Needs Node ≥ 22.18, which runs `.ts` files natively and ships `node:sqlite`. The only dependencies are TypeScript and `@types/node`, both dev-only.

```bash
npm install
npm run seed       # fictional sample data
npm start          # compiles the browser client, serves http://localhost:3000
npm test           # 15 tests
npm run typecheck  # strict tsc over server, client and tests
```

## Layout

```
src/
  shared/types.ts      API contract shared by server and client
  server/
    app.ts             routes, auth, rate limits, moderation flow
    scoring.ts         Bayesian + recency-weighted score, promotion bands
    moderation.ts      PII / abuse / allegation checks
    db.ts              schema and typed query helpers
    server.ts, seed.ts
  client/app.ts        browser UI (compiled to public/js)
public/                index.html, styles.css
test/                  node:test suites
```

In dev mode the OTP is shown on screen. Moderator login for the seed: `9999999999`.

## API

| Method | Path | |
|---|---|---|
| POST | `/api/auth/otp` · `/api/auth/verify` | phone sign-in |
| GET | `/api/officials?q=&department=` | search |
| GET | `/api/officials/:id` | profile, scores, reviews |
| POST | `/api/officials/:id/reviews` | post a review |
| POST | `/api/officials/:id/claim` | official claims profile |
| POST | `/api/reviews/:id/flag` · `/api/reviews/:id/response` | flag / right of reply |
| GET | `/api/departments/:id/promotion-report` | promotion bands |
| GET/POST | `/api/moderation/queue` · `/api/moderation/:id` | moderator tools |

## Roadmap

- Import official directories from state HRMS / data.gov.in instead of manual entry
- Verify `service_ref` against e-District / RTI / CPGRAMS grievance systems
- SMS gateway for OTPs; multilingual (Hindi, Punjabi) UI and abuse classifier
- Postgres for production; transfer history so ratings follow the officer across postings
