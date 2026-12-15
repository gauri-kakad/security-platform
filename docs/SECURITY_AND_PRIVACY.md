# Security and privacy

## Controls
- Passwords hashed with bcrypt; signed tokens tied to revocable server sessions.
- Role and organization checks on every request and socket room; client-supplied IDs are verified.
- Cryptographically random codes and challenges; challenges are single use and expire.
- Rate limits on sign-in, joining and verification, keyed per account where possible (a classroom may share one address).
- Helmet headers, CORS allow-list, audit log of administrative and response actions.
- Integration keys are shown once.

## Collected
Sign-in results; request counts per 10-minute window; refused requests; real-time connection events; a random identifier created by the app plus browser and OS family; a salted hash of the network address; verification results and signal measurements.

## Not collected
Files, contacts, messages, browsing history, installed applications, MAC/IMEI or hardware identifiers, location, microphone audio (analysed in the browser only).

Users see this under *My security & privacy*. Administrators can switch telemetry off and set retention. Retention removes events, observations, trust history and notifications; attendance and audit records are kept.

## Response actions
Application-level and reversible where applicable: revoke sign-in, require re-authentication, temporary restriction, account suspension (administrator), restore, notify. Each needs a reason. Nothing blocks networks or touches devices.

## Residual risks
- Acoustic presence is not proven (see README limitations).
- The access token is kept in `localStorage`; a script injection flaw would expose it.
- A device identifier can be cleared by the user, so device history is not proof of identity.
- No multi-factor authentication, email verification or password reset.
- No independent security audit.

Before real use, tell participants what is collected and check the rules that apply to your institution.
