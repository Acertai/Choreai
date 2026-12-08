# ChoreAI Kitchen and Trash Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development to implement this plan task by task. Each task has a separate implementer and reviewer. The coordinator owns the shared contract and checks integration.

**Goal**  
Deliver the Kitchen and Trash prototype with a configurable shared lineup, personal reminders, and peer approvals for Kitchen.

**Architecture**  
The Expo app reads the current household state and submits named actions over the existing Supabase connection. Postgres owns permissions, schedule dates, proof reviews, and handoffs. One scheduled Edge Function delivers both types of push notification.

**Tech stack**  
Expo and React Native, TypeScript, Supabase Auth, PostgreSQL, Supabase Edge Functions and Cron, and Expo Push.

**Spec**  
[ChoreAI kitchen and trash prototype](../specs/2026-12-07-choreai-rotation-design.md)

## Global constraints

- Work on a dedicated prototype branch. Build and verify against a fresh local Supabase project. Hosted deployment and resetting an existing project are separate decisions.
- Build Kitchen and Trash. House cleaning is out of scope.
- Use one shared lineup and an independent active turn per chore. Changing the saved lineup leaves each current assignee in place. Use the new order at the next handoff.
- Seed Dhaivat → Drashya → Shubh → Manav with Dhaivat and Shubh as admins. Never store the lineup or admin decisions in mobile code.
- Interpret calendar dates and chosen times in `America/Phoenix`. Kitchen requires two peer approvals. Trash starts the successor’s first reminder three household calendar days after actual completion.
- Expire both chores’ photo bytes seven days from upload. Preserve completion and review records.
- Keep the existing mobile authentication, proof picker, notification permissions, and sign-out behavior.

## Shared interfaces

Use `kitchen` and `trash` as stable chore keys. Keep mobile reads under the current overview and detail functions so the app can retrieve all current state without scheduling anything on read.

| Operation | Inputs and result |
|---|---|
| `chore_overview()` | Returns household date and zone, viewer, ordered roster, lineup revision, both chores’ setup state and active turns, two viewer preferences, and completion history. |
| `chore_assignment(p_assignment_id uuid)` | Returns chore key, assignee, scheduled day, first reminder, completion time, turn status, current proof ID and expiry, review counts, viewer vote, and allowed viewer actions. |
| `chore_save_lineup(p_member_ids uuid[], p_expected_revision int)` | Admin-only. Validates the full roster and replaces its order together. Returns the revised lineup and revision. A stale revision returns a conflict. |
| `chore_set_first_assignee(p_kind text, p_member_id uuid)` | Admin-only. Creates and returns the first assignment for one uninitialized chore. Retrying the same selection returns the original assignment. |
| `chore_save_preferences(p_kind text, p_preferred_time time, p_repeat_minutes int, p_muted boolean)` | Updates only the caller’s preference. Null repeat means one reminder. Returns the saved preference. |
| `submit-photo` | Authenticated existing Edge Function. Accepts `assignmentId`, a client-generated `uploadId`, and `photo`. Validates JPEG and calls a service-only transaction. Returns the updated assignment. |
| `chore_vote(p_proof_id uuid, p_decision text)` | Accepts `approve` or `reject` from an eligible peer. Repeating the same vote returns current state. Rejects stale or conflicting votes. Returns the updated assignment. |
| `chore_finish_trash(p_assignment_id uuid)` | Assignee-only. Marks Trash done and creates its successor in one transaction. Retrying returns the same completion. |
| `chore_photo(p_proof_id uuid)` | Returns photo bytes to a signed-in household member only while that submission has an available, unexpired photo. |
| `chore_register_device(p_token text)` and `chore_unregister_device(p_token text)` | Keep the existing mobile registration contract. |

The assignment read exposes `scheduled`, `open`, `awaiting_approval`, `needs_photo`, or `complete`. In addition to a current proof ID, a completed turn can report whether it had a photo, so the app can distinguish an expired photo from a Trash completion without one.

## Subagent tasks and dependencies

### Task 1 — Local schema, roster, and preferences

**Owner**  
Database implementer. Starts the prototype branch and defines the base schema used by Tasks 2 and 3.

**Files**  
Create `supabase/migrations/202612070001_choreai_prototype.sql` for the clean local baseline and `supabase/tests/01_household.test.sql`. Consolidate the three superseded prototype migrations on this branch. Their definitions remain accessible in Git. Adapt `supabase/setup/members.sql` for the new preferred order and admin roles. Use fictional credentials in local tests.

- [ ] Write and run failing database tests. Verify the seeded order, non-admin write denial, exact roster permutation validation, stale reorder rejection, and preference isolation for both users and chores.
- [ ] Define the private tables for members, the two chores, per-user preferences, and assignments. Reuse the existing device register/unregister functions and explicit membership checks.
- [ ] Implement lineup and preference writes, including a transaction that makes the complete new lineup visible together. Serialize configuration writes and handoffs with a consistent database lock order.
- [ ] Rerun the database suite on a fresh local instance. Review the diff for schema minimality, permission grants, and the absence of hosted changes.

### Task 2 — Kitchen proof review, Trash completion, and app reads

**Owner**  
Workflow implementer. Starts after Task 1’s schema and roles are reviewed.

**Files**  
Extend the local baseline, update `supabase/functions/submit-photo/index.ts`, and add `supabase/tests/02_rotation.test.sql`. This task owns the notification request records produced by workflow transactions. Task 3 handles their dispatch.

- [ ] Write failing tests with fixed Phoenix timestamps. Verify independent first assignees, Tuesday 09:00 reminder after Tuesday 08:59 approval, Wednesday 09:00 reminder after Tuesday 09:01 approval, and a Trash completion Monday at 23:59 Phoenix that produces a Thursday reminder.
- [ ] Implement independent setup and a single workflow transaction for each handoff. Enforce one active turn per chore and one scheduled Kitchen turn per household date. A Trash assignee can complete even before their first reminder.
- [ ] Implement retry-safe photo submissions and proof-scoped votes. A new Kitchen upload creates three review requests together with the attempt. Two approvals complete once, one rejection does not block the other two voters, and two rejections or pending expiry reopen the same assignment for a fresh photo. Only the assignee can upload or complete their own turn.
- [ ] Implement expiry on reads and scheduled byte cleanup. Keep the proof metadata, approvals, and completed history. Implement the read contracts above, with allowed actions determined in Postgres.
- [ ] Pass the timing cases and add checks for wrong-account access, duplicate upload and completion, concurrent second approvals producing one successor, new votes on expired or replaced photos, same-turn voting reset for a new upload, and a lineup edit during an open turn.

### Task 3 — Reminder and approval delivery

**Owner**  
Notification implementer. Starts after Task 2 defines turn and approval request eligibility. Reuses the existing Expo provider, Cron setup, and device registration.

**Files**  
Extend the local baseline and update `supabase/functions/send-reminders/index.ts` and `supabase/setup/schedule.sql`. Add `supabase/tests/03_notifications.test.sql` and `supabase/functions/send-reminders/index.test.ts`.

**Worker contract**  
`chore_claim_deliveries()` returns a bounded batch of delivery IDs and claim tokens. `chore_prepare_delivery(p_delivery_id uuid, p_claim_token uuid)` moves a valid claim into dispatch and returns a recipient token, message kind, and assignment ID. A stale claim yields no target. `chore_record_delivery(p_delivery_id uuid, p_claim_token uuid, p_outcome text, p_ticket_id text, p_error_code text)` records the result only for the matching claim. Preserve the existing receipt handling and invalid-token cleanup where compatible.

- [ ] Write failing SQL and fake-provider tests. Check mute for chore reminders, independent approval delivery to the other three, one delivery per request and eligible device under concurrent claims, expiry or completion after claim, and no repeat-cadence advance when preparation skips a send.
- [ ] Use one delivery path for both message types, with a separate request key per approval submission and recipient. At preparation, recheck ownership, proof eligibility, expiry, and device registration before sending.
- [ ] Recover abandoned claims that never began their provider call. Record an ambiguous send separately and avoid blindly replaying it. Keep enough state to prevent duplicate logical requests after attempt log cleanup. A missed periodic run must not send a backlog of reminders.
- [ ] Preserve the five-minute scheduler cadence and independent photo cleanup. Reuse assignment links for notification taps. Expose provider failure counts explicitly and verify a full provider outage does not look like zero errors.
- [ ] Run local SQL tests and Deno worker tests against a fake provider.

### Task 4 — Mobile setup, preferences, completion, and review

**Owner**  
Mobile implementer. Starts after the database read and write contracts are stable. The coordinator can review this task alongside worker verification after Tasks 1 and 2 pass.

**Files**  
Update `App.tsx`, `src/backend.ts`, `src/models.ts`, `src/ChoreDetail.tsx`, and the generic editor route. Add `src/RotationSettings.tsx` and `src/ReminderSettings.tsx` only if needed to keep settings readable. Extend the existing mobile tests under `tests/`.

- [ ] Write failing mobile tests for status mapping, allowed actions, proof attempt changes, and preserving the Today count through a Kitchen upload awaiting review.
- [ ] Replace generic chore creation and editing with a shared lineup view. Admins can reorder all four roommates and select Kitchen and Trash’s first assignees separately. Show a conflict and refresh if another admin saved a newer lineup.
- [ ] Add personal Kitchen and Trash reminder controls. Display the household time zone, review notification behavior, and the existing device-level notification controls.
- [ ] Add the Kitchen approval view with its review checklist and the Trash completion actions with fresh-liner guidance. Make pending reviews discoverable from Today with device notifications disabled. Attach a vote and image preview to the current proof ID. Refresh the assignment after a mutation, foreground transition, or notification tap.
- [ ] Run `pnpm test` and `pnpm typecheck`. Review permissions, retry handling, and the existing auth and notification behavior.

### Task 5 — Integration verification and setup documentation

**Owner**  
Integration implementer and a separate whole-branch reviewer. Starts after Tasks 1–4 pass their own checks.

**Files**  
Update `README.md` and `DECISIONS.md` with the new local setup and supported workflows. Keep operational steps separate from product rules in the spec.

- [ ] Exercise a fresh local install with four test accounts. Initialize the two chores with different owners. Save a new order while both turns are active and verify that only subsequent handoffs use it.
- [ ] Complete Kitchen with one rejection and two approvals. Verify one completion, one next assignee, and retained history after the photo expires. Run all four Kitchen turns from Shubh’s Monday through his return on Friday at 7 a.m. Complete Trash once with Done and once with a photo. Verify Dhaivat’s Monday completion immediately hands off to Drashya, with his first reminder due Thursday at his chosen time.
- [ ] Run all local SQL and Deno tests, `pnpm test`, `pnpm typecheck`, and Android and iOS bundle exports. Verify device notification taps, camera and library upload, and notification delivery if a configured development build is available. Record any physical-device behavior left unverified.
- [ ] Review the complete diff against the spec. Keep any publish, push, or hosted database changes separate from local verification.

## Review focus

| Failure mode | Owning check |
|---|---|
| Two admins reorder from different versions | Task 1 rejects the stale revision and presents the current lineup through Task 4. |
| Someone votes from a notification for an expired or replaced photo | Tasks 2 and 3 reject or skip it, and Task 4 refreshes the current assignment. |
| Concurrent final approvals or repeated Trash completion | Task 2 verifies exactly one completion and successor. |
| A roommate mutes reminders, a token changes, a photo expires, or a turn completes after a worker claim | Task 3 rechecks eligibility before dispatch and leaves cadence intact on skips. |
| A Phoenix completion date differs from the UTC date | Task 2 verifies that the household date anchors the next reminder. |
