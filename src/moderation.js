// Automated checks applied to every review before it goes public.
// They protect both sides: officials from doxxing and abuse, citizens from
// accidentally publishing their own private data.

const PII_PATTERNS = [
  { kind: 'phone number', re: /(?:\+?91[\s-]?)?\b[6-9]\d{9}\b/ },
  { kind: 'email address', re: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/ },
  { kind: 'Aadhaar-like number', re: /\b\d{4}\s?\d{4}\s?\d{4}\b/ },
  { kind: 'PAN-like number', re: /\b[A-Z]{5}\d{4}[A-Z]\b/ },
  { kind: 'home address', re: /\b(?:house|h\.?\s?no\.?|flat)\s*(?:no\.?)?\s*\d+/i },
];

// Small seed list; a real deployment would plug in a multilingual classifier.
const ABUSE = [
  'idiot', 'bastard', 'scum', 'pig', 'moron', 'chutiya', 'kamina', 'harami', 'kutta', 'saala',
];

// Allegations of crime are not suppressed — but they are held for a human
// moderator, and the citizen is pointed to the body that can actually act.
const ALLEGATION = [
  'bribe', 'bribery', 'corrupt', 'rishwat', 'ghoos', 'kickback', 'extort', 'harass', 'assault', 'threat',
];

export const LIMITS = { minBody: 30, maxBody: 2000 };

export function moderate(text) {
  const body = String(text ?? '').trim();
  const errors = [];

  if (body.length < LIMITS.minBody) errors.push(`Review must be at least ${LIMITS.minBody} characters — describe what happened.`);
  if (body.length > LIMITS.maxBody) errors.push(`Review must be under ${LIMITS.maxBody} characters.`);

  for (const { kind, re } of PII_PATTERNS) {
    if (re.test(body)) errors.push(`Remove the ${kind}. Reviews cover official conduct only — no personal details.`);
  }

  const lower = body.toLowerCase();
  const abusive = ABUSE.filter((w) => new RegExp(`\\b${w}\\b`).test(lower));
  if (abusive.length) errors.push('Keep it civil: criticise the service, not the person.');

  if (errors.length) return { ok: false, errors };

  const allegation = ALLEGATION.some((w) => lower.includes(w));
  return {
    ok: true,
    body,
    status: allegation ? 'under_review' : 'published',
    notice: allegation
      ? 'Your review mentions a serious allegation, so a moderator will check it before it is published. ' +
        'To get action, also file a complaint with the state Vigilance Bureau or the CVC portal (portal.cvc.gov.in).'
      : null,
  };
}
