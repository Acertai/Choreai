# ChoreAI Custom Chores Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal** Give household admins in-app chore setup and editing, with personal reminders and an upgrade that preserves active work and history.

**Architecture** Extend the existing private PostgreSQL schema and authenticated RPCs. Keep each chore's current rules on its record and save the applicable rules on each turn. Reuse the existing proof and notification paths for every chore.

**Tech stack** PostgreSQL, Supabase Auth and Edge Functions, Expo, React Native Web, TypeScript, and Deno.

**Spec** [Custom chores design](../specs/2026-12-08-choreai-custom-chores-design.md)

## Global constraints

- Use the single household and America/Phoenix calendar. Kitchen and Trash are configured rows with the behavior in the spec.
- Shared order is the default. Custom order edits affect the next handoff. The assigned person and completion requirements are stable for an existing turn.
- Use versioned forward SQL against the review branch's two migrations. Use disposable data for the test suite and test the upgrade with populated data.
- Retain proof and vote history and the seven-day image expiry. Authorize by authenticated membership, admin role, assignment ownership, or reviewer eligibility as appropriate.
- Support the two timing rules in the spec. Fixed weekdays are a later feature. Whether to import Acertz's existing hosted data is a rollout decision.
- The admin flow creates, starts, and edits chores. Keep stable references so a future archive action can preserve their history.

## Review focus

- Upgrade with a pending proof, one existing approval, customized reminder preferences, and delivery state in place.
- Reorder or edit a chore during a turn, including removal of the current assignee from the custom rotation.
- Approvals from a roommate outside the rotation, simultaneous final votes, and an impossible threshold after rejections.
- Choose a preferred time that has already passed, change it again before delivery, and mute reminders for a turn that opens at its scheduled reminder time.
- Read History across multiple pages with timestamp ties and count all Phoenix completions on Today, including more than 50 in a day.

## 1. Migrate existing data and generalize the database workflows

**Files** Add `supabase/migrations/202612080001_configurable_chores.sql` and `supabase/tests/05_configurable_chores.test.sql`. Add a populated-upgrade fixture under `supabase/tests` with seed and assertion scripts. Update existing SQL tests where signatures change and retain their behavioral assertions.

**Interfaces** `household.chores.id` is a stable UUID. `household.chore_rotation_members(chore_id, member_id, position)` stores overrides. Preferences and assignments reference `chore_id`. A turn's saved rules include title, instructions, checklist, completion mode, approval count, and timing rule. Completion modes are `done`, `photo`, `done_or_photo`, and `photo_with_approval`. Timing anchors are `scheduled_date` and `completion_date`. Opening modes are `at_handoff`, `on_reminder_day`, and `at_reminder_time`.

Expose `chore_create(p_settings jsonb, p_first_member_id uuid)`, `chore_update(p_chore_id uuid, p_settings jsonb, p_expected_revision integer)`, `chore_start(p_chore_id uuid, p_first_member_id uuid)`, and `chore_finish(p_assignment_id uuid)`. Create and update return the saved chore record. Start returns the first assignment. The settings object carries `title`, `instructions`, `checklist` as a string list, `completion_mode`, nullable `approvals_required`, `timing_anchor`, `delay_days`, `opening_mode`, `default_reminder_time`, and nullable ordered `rotation_member_ids`. A null rotation follows the shared order. Preferences use `chore_id` in requests and responses. Assignment results include `chore_id`, saved instructions and checklist, and actions `can_mark_done`, `can_submit_photo`, and `can_vote`. Keep existing photo and vote requests keyed by assignment and proof UUIDs.

- [ ] Write the populated-upgrade fixture. Seed the first two migrations with four accounts, both chores, completed history, personal preferences, and a live Kitchen photo with one vote. Save assignment, proof, and delivery IDs. After the new migration assert that each ID, vote, timestamp, and preference survives, and that a second valid approval completes the pending turn exactly once.
- [ ] Write SQL behavior tests for all four completion modes, approval counts of one through three for the four-person fixture, an invalid threshold, too many rejections, replacement photo, duplicate or concurrent writes, unauthorized calls, custom order excluding a reviewer, open-time and mute cases, and the Monday → Friday Kitchen and Monday → Thursday Trash examples. Run against the current baseline to establish the missing behavior.
- [ ] Add the UUIDs, saved rule fields, and the custom position table. Backfill both configured chores and existing rows before enforcing the new foreign keys. Keep existing assignment, proof, review, and delivery primary keys. Enforce one active assignment per chore. Allow the roster to have a different number of roommates by replacing the four-position constraint and fixed roster validation.
- [ ] Reuse the existing transactional completion and proof flow. Apply the current turn's saved completion rules. Derive the next assignee from the live shared or custom rotation, then schedule and save the next turn using the chore's current settings and the next assignee's preferences. Validate admin inputs and reviewer thresholds inside the write transaction. When approvals become impossible, allow a replacement on the same turn. Add the private permission and grant changes for every new RPC.
- [ ] Reuse the existing delivery claims and receipts. Add the turn's saved `chore_title` to the prepare result alongside `web_push`. Test that due targets for newly created chores respect completion, reminder preferences, and approval state.
- [ ] Apply both existing migrations and the new one to a fresh disposable test database. Separately load the populated-upgrade fixture before applying the new migration. Run all SQL files in `supabase/tests` and commit the passing database changes.

## 2. Wire the admin, roommate, and push workflows

**Files** `App.tsx`, `src/backend.ts`, `src/models.ts`, `src/RotationSettings.tsx`, new `src/ChoreSettings.tsx`, `src/ReminderSettings.tsx`, `src/ChoreDetail.tsx`, `supabase/functions/send-reminders/index.ts`, its test, and affected client tests.

**Interfaces** Use the UUID-based RPCs from task 1. Render the saved instructions and completion actions from the assignment response. Send reminders and review requests with the supplied chore title and the assignment UUID used when opening a notification.

- [ ] Add verification for a granted admin creating a named chore with instructions, a custom order, and a first assignee. Verify that a participant saves their reminder time, an eligible roommate outside the rotation can approve, and the saved title shows in the notification. Add worker assertions with both Expo and Web Push test providers.
- [ ] Build the admin form from the existing fields, buttons, and settings layout. Confirm the order and first assignee before saving. Use assignment actions for the completion buttons, display the saved instructions and checklist, and use UUIDs for preference lookups and all chore-specific editing. Keep the existing Kitchen and Trash setup, photo handling, and notification links available through the generalized flows.
- [ ] Run `pnpm typecheck`, `pnpm test`, `pnpm build:web`, the Edge Function checks, and the Deno reminder tests. Exercise create, edit, submit, review, rotation, and personal settings from the local web app as different roommates. Commit the working frontend and notifications together.

## 3. Bound History reads for launch

**Files** Add `supabase/migrations/202612080002_chore_history.sql` and `supabase/tests/06_chore_history.test.sql`. Modify `src/backend.ts`, `src/models.ts`, `App.tsx`, and the Today and History tests.

**Interfaces** `chore_history(p_before_completed_at timestamptz default null, p_before_id uuid default null)` returns `items` and a nullable `next_cursor` with `completed_at` and `id`. Use a 50-row page ordered by `completed_at desc, id asc`. The overview returns `today_completed_count` and today's completed rows separately from unfinished assignments.

- [ ] Write SQL tests with 51 or more completions, a tie across the page boundary, and completions on both sides of Phoenix midnight. Assert no duplicate or skipped row and an exact Today count independently of the History page size.
- [ ] Add the completed-turn index on `(completed_at desc, id asc)` and an authenticated cursor query. Have History load only when opened and fetch the next page on request. Fetch the separate Today count and that day's rows without reading the old history.
- [ ] Run the SQL and app suites, smoke-test History across pages, and compare `EXPLAIN (ANALYZE, BUFFERS)` and response size on synthetic history. Commit the pagination separately.

## Final branch check

- [ ] Rehearse the full upgrade against populated data and the full chain against a fresh local Supabase database. Verify all four accounts can sign in, pending Kitchen reviews and Trash handoffs still work, and the web build preserves manifest and notification behavior. Export iOS and Android bundles to verify the shared client still builds.
- [ ] Review permissions, duplicate handoffs, date boundaries, and stale writes across the finished branch. Record the test commands and any physical-phone or hosted behavior that still needs to be exercised at rollout.
