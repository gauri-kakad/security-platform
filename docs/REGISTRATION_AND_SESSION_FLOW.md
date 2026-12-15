# Registration and session flow

Three separate things: **account** → **session registration** → **attendance**.

## Accounts
Register by creating an organization (you become administrator), entering an organization code (participant), or using an invitation code (the invited role). Registering enrols you in no session.

## Sessions
1. A creator or administrator creates a session: class/team, topic, duration, join policy (`auto`, `approval`, `invite_only`).
2. Participants join with the code or link `/join/CODE`. The creator's list updates live. "Created by …" comes from the creator's account.
3. Attendance stays **not verified** until verification succeeds.
4. *Start attendance* makes the session `live` and starts the ultrasonic token, which rotates about every two minutes.
5. *End session* records unverified participants as absent (configurable).

## Verification
listen → FFT detects a frequency within 800 Hz → server issues a single-use challenge → participant picks the board option → server checks registration, session state, challenge, expiry, frequency, selection, attempts and restrictions.

## Managing participants
Add by email or ID (known members are added, unknown references get an invitation code), add a whole unit or saved roster, approve, reject, remove, mark invalid, restore, correct an ID, move to another session, renew or revoke invitations, export CSV. Duplicates are refused. Changes are written to the audit log.

| Registration status | Meaning |
|---|---|
| invited | has an invitation, not yet joined |
| registered / joined / active | on the session list; active after verification activity |
| pending | waiting for approval |
| removed / rejected / invalid | excluded, with the change audited |
| expired | invitation lapsed |
