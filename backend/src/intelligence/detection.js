/**
 * Rule-based early warning over a sliding window of events (pure).
 * Each match states its basis; no confidence percentages are produced.
 */
const WINDOW_MS = 15 * 60e3;

const RULES = {
  BRUTE_FORCE: { title: 'Repeated authentication failures', severity: 'medium', classification: 'Authentication anomaly', recommendation: 'Confirm with the account owner; require additional authentication.' },
  SUCCESS_AFTER_FAILURES: { title: 'Successful sign-in after repeated failures', severity: 'high', classification: 'Potential account compromise', recommendation: 'Verify the sign-in with the owner; revoke the session if not recognised.' },
  RESTRICTED_ACCESS: { title: 'Restricted resource access attempt', severity: 'medium', classification: 'Suspicious session activity', recommendation: 'Review why this account requested the resource.' },
  AUTHZ_FAILURES: { title: 'Repeated authorization failures', severity: 'medium', classification: 'Suspicious session activity', recommendation: 'Review recent requests; restrict access temporarily if unexplained.' },
  REQUEST_BURST: { title: 'Abnormal request burst', severity: 'low', classification: 'Unusual but possibly legitimate', recommendation: 'Check for a refresh loop or script before treating it as hostile.' },
  TOKEN_REPLAY: { title: 'Replayed or cross-session verification', severity: 'medium', classification: 'Suspicious session activity', recommendation: 'Confirm attendance in person; check for shared or forwarded requests.' },
  EXPIRED_TOKENS: { title: 'Repeated expired-token submissions', severity: 'low', classification: 'Unusual but possibly legitimate', recommendation: 'Often a slow network or an idle page; monitor.' },
  DEVICE_MISMATCH: { title: 'Login token used from a different device identifier', severity: 'high', classification: 'Possible session hijacking', recommendation: 'Revoke the application session and request sign-in again.' },
  COMPROMISE_SEQUENCE: { title: 'Failures, then sign-in, then restricted access', severity: 'critical', classification: 'Potential account compromise', recommendation: 'Revoke sessions, require re-authentication and investigate.' },
  BEHAVIOUR_DEVIATION: { title: 'Activity far above this device baseline', severity: 'low', classification: 'Unusual but possibly legitimate', recommendation: 'Compare with the baseline; no action if expected.' },
  POLICY_VIOLATION: { title: 'Recorded policy violation', severity: 'high', classification: 'Confirmed policy violation', recommendation: 'Follow the organization policy; record the decision.' },
  EXTERNAL_HIGH: { title: 'High severity event from an integration', severity: 'high', classification: 'Suspicious session activity', recommendation: 'Review the originating tool.' },
};

/** events: same account (or same device), any order. Returns rule matches. */
function detect(events, { now = Date.now(), windowMs = WINDOW_MS } = {}) {
  const win = events.filter(e => now - new Date(e.ts).getTime() <= windowMs && new Date(e.ts).getTime() <= now)
    .sort((a, b) => new Date(a.ts) - new Date(b.ts));
  const of = (...cats) => win.filter(e => cats.includes(e.category));
  const out = [];
  const add = (ruleId, evidence, basis, severity) => out.push({
    ruleId, ...RULES[ruleId], severity: severity || RULES[ruleId].severity, basis, evidence,
  });

  const fails = of('auth.login_failure');
  if (fails.length >= 5) add('BRUTE_FORCE', fails, `${fails.length} failed sign-ins within 15 minutes (threshold 5)`);

  const success = of('auth.login_success').find(s => fails.filter(f => new Date(f.ts) <= new Date(s.ts)).length >= 3);
  if (success) {
    const before = fails.filter(f => new Date(f.ts) <= new Date(success.ts));
    add('SUCCESS_AFTER_FAILURES', [...before, success], `Sign-in succeeded after ${before.length} failures (threshold 3)`);
  }
  const restricted = of('access.restricted_resource');
  if (restricted.length) add('RESTRICTED_ACCESS', restricted, `${restricted.length} attempt(s) on restricted resources`, restricted.length >= 3 ? 'high' : undefined);

  if (success && restricted.some(r => new Date(r.ts) >= new Date(success.ts))) {
    add('COMPROMISE_SEQUENCE', [...fails, success, ...restricted], 'Ordered sequence: 3+ failures, success, restricted access');
  }
  const denied = of('access.denied');
  if (denied.length >= 5) add('AUTHZ_FAILURES', denied, `${denied.length} authorization failures (threshold 5)`);

  const burst = of('api.request_burst');
  if (burst.length) add('REQUEST_BURST', burst, 'Request rate exceeded the per-minute burst threshold', burst.length >= 3 ? 'medium' : undefined);

  const replay = of('session.token_reuse', 'session.cross_session', 'session.duplicate_response', 'session.invalid_token');
  // One duplicate can be a double tap; reuse or cross-session is meaningful on its own.
  const strong = replay.filter(e => e.category !== 'session.duplicate_response');
  if (strong.length || replay.length >= 3) add('TOKEN_REPLAY', replay, `${replay.length} rejected replay-type submission(s)`, strong.length >= 3 ? 'high' : undefined);

  const expired = of('session.token_expired');
  if (expired.length >= 3) add('EXPIRED_TOKENS', expired, `${expired.length} expired submissions (threshold 3)`);

  const mismatch = of('session.device_mismatch');
  if (mismatch.length) add('DEVICE_MISMATCH', mismatch, 'Authentication token presented with a different application device id');

  const policy = of('policy.violation');
  if (policy.length) add('POLICY_VIOLATION', policy, 'Policy violation event recorded with evidence');

  const dev = of('api.behaviour_deviation');
  if (dev.length) add('BEHAVIOUR_DEVIATION', dev, 'Z-score of 3 or more against the device baseline');

  const external = win.filter(e => String(e.source || '').startsWith('integration:') && ['high', 'critical'].includes(e.severity));
  if (external.length) add('EXTERNAL_HIGH', external, 'Severity assigned by the integrated source');

  return out;
}

module.exports = { detect, RULES, WINDOW_MS };
