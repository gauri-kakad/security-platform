# Architecture

```
Browser (React)                           Server (Express + Socket.io)            MongoDB
useUltrasonic (original FFT)   REST  -->  routes -> services -> models   ---->   collections
useSignalQuality (advisory)    <--  WS    sockets (authorized rooms)
                                          intelligence/ (rules, scoring, correlation)
                                          research/ (experiments)
```

## Layout
| Path | Contents |
|---|---|
| `backend/src/routes` | HTTP endpoints and authorization (replaces the old `controllers/`) |
| `backend/src/services` | sessions, attendance, participants, orgs, events, response, reports, retention, simulator |
| `backend/src/intelligence` | pure functions: `scoring.js`, `detection.js`, `correlation.js` |
| `backend/src/research` | signal simulator, experiments, runner; `vendor/` holds an identical copy of the detector hook |
| `backend/src/models` | original `User`, `Session`, `Attendance`, `Student` (extended) plus `platform.js` |
| `frontend/src/pages` | one file per workspace |

## Data model
Organization → Membership (role per organization) → Unit. Session → SessionParticipant (unique per session and user) → Attendance. Invitation, Challenge, AuthSession (revocable sign-ins), DeviceProfile, Observation, TrustHistory, SecurityEvent → Alert → Incident → ResponseAction. AuditLog, Notification, ResearchRun, Integration.

## Event pipeline
request or socket activity → `SecurityEvent` → detection rules → `Alert` → correlation → `Incident` → trust recalculation → live notification to the organization's security room. The simulator and integration API feed the same pipeline; simulated records are flagged `synthetic`.

## Trust score
`Risk = w1·B + w2·S + w3·A + w4·I`, `Trust = 100 − Risk`.
- B behaviour deviation (z-score against the device's own 10-minute windows; needs 6; z≤2 → 0, z≥6 → 100)
- S session irregularity, A authentication anomalies, I resource impact: `100·(1 − e^(−points/10))`, event points 0/1/3/6/10 by severity
- Weights default to 0.25 each (configurable, normalised). Evidence half-life 24 h. Successful re-authentication reduces related evidence to a quarter. False positives are ignored; resolved evidence counts a quarter.
- An unresolved high alert caps trust at 59, a critical one at 39.
- Levels: Normal, Caution, Elevated Risk, High Risk.

## Correlation
Alerts within 30 minutes are linked when shared evidence scores at least 3 (account 3, device 3, hashed network address 2, resource or session 2, rule 1). Reasons are stored and shown.
