# API

Base `/api`. JSON. Headers: `Authorization: Bearer <token>`, `X-Org-Id` (active organization), `X-Device-Key` (random app identifier). Errors: `{ message, code? }`. Every endpoint checks role and organization on the server.

Roles: A administrator, C creator, P participant, S security analyst.

## Accounts
| Method and path | Notes |
|---|---|
| POST `/auth/register` | `{name,email,password,title,mode: create_org|join_org|invite|none, orgName, orgType, orgCode, inviteCode, identifier}` |
| POST `/auth/login`, `/auth/logout`, `/auth/reauth`; GET `/auth/me` | revocable sign-in sessions |
| GET `/me/notifications`, POST `/me/notifications/read`, GET `/me/privacy` | own data |

## Organizations
| Path | Role |
|---|---|
| POST `/orgs`, POST `/orgs/join` | signed in |
| GET `/orgs/current`; PATCH and POST `/orgs/current/purge` | any; A |
| GET `/orgs/members`; PATCH `/orgs/members/:id` | A,C; A |
| GET/POST `/orgs/invitations`, DELETE `/orgs/invitations/:id` | A |
| GET `/orgs/units`; POST, DELETE `/:id` | any; A |
| GET `/orgs/audit`; GET/POST/PATCH `/orgs/integrations` | A |

## Sessions
| Path | Notes |
|---|---|
| POST `/sessions/join` `{code}` | registers only |
| GET `/sessions/mine` | participant view |
| GET `/sessions?q&state&sort&page`, POST `/sessions` | A,C |
| GET `/sessions/:id`; POST `/:id/start`; PUT `/:id/end` | managers of the session |
| POST `/:id/participants` | `{reference|references}`, `{unitId}` or `{rosterClass}` |
| PATCH `/:id/participants/:pid`; POST `.../reassign` | corrections |
| POST `/:id/invitations/:iid/resend|revoke` | |
| POST `/:id/retransmit`; GET `/:id/export` | request signal again; CSV |
| Legacy: POST `/sessions/start`, GET `/sessions/active`, GET `/sessions/:id/attendance` | kept |

## Attendance
| Path | Notes |
|---|---|
| POST `/attendance/challenge` `{sessionId}` | returns `nonce` and options |
| POST `/attendance/verify` | `{sessionId,nonce,detectedFrequency,selectedOptionId,signal?}` |
| GET `/attendance/my`, `/attendance/export` | filters `subject,startDate,endDate,status` |

Verification codes: `INVALID_SESSION, NOT_ENROLLED, DUPLICATE, NOT_LIVE, NO_DETECTION, CHALLENGE_REQUIRED, TOKEN_REUSED, INVALID_CHALLENGE, CROSS_SESSION, EXPIRED, ATTEMPTS_EXCEEDED, FREQ_MISMATCH, WRONG_SELECTION, REAUTH_REQUIRED, RESTRICTED`.

## Roster (legacy)
GET `/teacher/classes`, `/teacher/analytics`; GET/POST/PUT/DELETE `/teacher/students`; GET `/student/profile`.

## Security (A, S)
GET `/security/devices`, `/devices/:id`, `/relationships`, `/events`, `/alerts`, `/incidents`, `/incidents/:id`, `/accounts`, `/scenarios`.
PATCH `/security/incidents/:id` `{status,assigneeId,note,resolution}`.
POST `/security/actions` `{type,userId,reason,incidentId?,minutes?}` with type `revoke_session, require_reauth, restrict_access, suspend_account, restore_access, notify_admin`.
POST `/security/simulate` `{scenario}`; POST `/security/reset-demo` `{confirm:"RESET"}` (A).
Filters: `data=real|simulated|all`, `severity`, `q`, `page`.

## Reports and research
GET `/reports/overview`, `/reports/attendance?groupBy=session|participant|unit&format=csv`, `/reports/security?data=real|simulated&format=csv&table=devices`.
GET `/research/experiments`; POST `/research/:id/run`; GET `/research/runs`, `/runs/:id`, `/runs/:id/export?format=csv|json`.

## Integration ingest
```
POST /api/integrations/events
X-Integration-Key: <key shown once at creation>
{"events":[{"category":"...","severity":"low","resource":"...","outcome":"...","userEmail":"...","timestamp":"..."}]}
```
`GET /health` is public.

## Socket.io
Connect with `auth: {token, deviceKey}`.
- Client: `teacher:join-session`, `student:join-session`, `teacher:end-session` `{sessionId}`; `security:subscribe` `{orgId}`.
- Server: `session:new`, `session:token-refresh`, `session:ended`, `session:attendance-update`, `participants:changed`, `participant:status`, `session:retransmit-request`, `notification:new`, `security:event`, `security:alert`, `incident:updated`, `device:trust`, `research:done`, `error:unauthorized`.
