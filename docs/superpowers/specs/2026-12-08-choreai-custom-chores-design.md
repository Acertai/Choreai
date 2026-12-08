# Custom chores in ChoreAI

Draft for household review, December 8, 2026.

## Goal

Any roommate with the household admin role can create and configure chores in the app. Chore titles, instructions, checklists, rotation, completion requirements, and reminder defaults are saved as chore settings. Kitchen cleanup and Trash use the same settings as chores created later. Each roommate controls their own reminder preferences for each chore.

## Rotation

The admin names the chore, reviews the rotation, chooses the first assignee, and saves the setup. The rotation can follow the shared household lineup or use a custom ordered list of participating roommates.

### Approaches considered

We chose a live shared lineup as the default. Copying the lineup into every chore would let schedules drift and require separate edits whenever the household reorders.

Shared lineup updates take effect at the next handoff for chores using that lineup. Each chore keeps track of its own current turn. The next roommate follows the current assignee in the applicable order, wrapping to the first member at the end. If a custom lineup has dropped the current assignee, the first roommate in the new order takes the next turn.

## Completion and review

An admin can write instructions and add a checklist for the assignee and reviewers to reference. They choose one of four ways to complete the chore.

- The assignee taps **Mark done**.
- The assignee uploads a photo.
- Either a tap or a photo completes the turn.
- The assignee uploads a photo that needs an admin-configured number of approvals.

For the approval option, any other household member can review, including roommates outside the rotation. Every eligible reviewer gets a review request, and each can vote once per upload. The admin can choose between one approval and the number of eligible reviewers. If enough reviewers reject that approval is no longer possible, or if the photo expires, the current assignee can upload a replacement. Photos expire seven days after upload. Completion history and votes are retained.

## Turn timing and reminders

The admin sets the delay in household calendar days, the date it is counted from, and a default clock time. The delay can be anchored to the previous turn's scheduled date or to the day the previous turn actually completed. For approval chores, completion is when the required approval is recorded. The next assignee is selected at completion and can act when their turn opens.

For a scheduled-date rule, if the calculated date has already passed at handoff, use the handoff date as the earliest reminder day. Save that resulting date as the new turn's scheduled date so it becomes the anchor for its successor. For a completion-date rule, add the delay to the actual completion day. When the preferred clock time for that day has passed, use the next day at that time. During initial setup, use the setup date as the first scheduled date. Apply a completion-based delay to the first reminder using the setup date as its starting point.

The admin can open the next turn at handoff, on the earliest reminder day, or at the calculated first reminder time. A turn can open as early as handoff. The first assignee uses the same opening choice with setup as the handoff. Household calendar timing uses America/Phoenix.

Each roommate can set a time, repeat interval, or mute preference for each chore. The admin's default time applies until the roommate has set their own. Muting affects notification delivery only. Approval requests are separate from turn reminders and respect device notification permissions.

## Existing chores

Kitchen cleanup and Trash become editable records with their current rules prefilled. Keep existing assignments, preferences, proofs, votes, and history when moving to the configurable model.

| Chore | Completion | First reminder | Turn opens |
| --- | --- | --- | --- |
| Kitchen cleanup | Photo, two approvals, existing cleanup checklist | One calendar day after the prior scheduled turn, at the next assignee's preferred time, after the previous turn is approved | On the resulting day, once the previous turn is approved |
| Trash | Tap or photo, with the existing instructions | Three calendar days after actual completion, at the next assignee's preferred time | At handoff, so the next roommate can finish early |

When Kitchen turns finish on schedule, a Monday assignee is up again Friday in the four-person lineup. When Trash finishes on Monday, the next roommate sees the turn right away and gets their first reminder Thursday.

## Proposed defaults for a first release

- Rotation edits determine the next assignee. Changes to a chore's checklist, completion rule, and timing apply to future turns so the current assignee and reviewers have stable instructions.
- A personal reminder edit can update unsent reminders, subject to the current turn's opening time. If opening was tied to its first reminder time, use the opening time assigned to that turn even after an edit.
- The first release covers the two date rules above. A fixed weekday schedule for weekend house cleaning can be designed when we take up that chore.

## Database and rollout

ChoreAI serves one private household. Keep one set of household settings and make the roster work with a variable number of roommates. The first rollout can use the same four provisioned accounts.

Give each chore a stable ID. A chore stores the editable rules. A turn records who was assigned, which requirements applied, and when the work was completed. Preferences belong to a roommate and a chore. Proofs belong to a turn, and votes belong to a specific proof. Archiving a chore preserves its history.

Add a migration from the current Kitchen and Trash schema and test it both on a fresh database and on one populated with accounts, active turns, approvals, photos, and history. Apply the complete migration chain to the new hosted project once the configurable model passes those checks.

After launch, apply new schema changes to that same project with versioned migrations. Keep applied migration files in Git. For a change that replaces a field or table, add the new structure, copy the existing data, switch the app over, then retire the old structure in a later migration. Rehearse each upgrade on a populated test database before applying it to the hosted project.

## Checks before calling it done

- A roommate granted the admin role can create a chore entirely from the app, enter its instructions, preview the order, choose the first assignee, and finish a full rotation. The chore detail screen shows the saved instructions and alerts identify the chore by its saved title. A shared reorder applies on the next handoff. A custom rotation can leave people out and keeps its own order.
- Each roommate can choose their own reminder preferences for the new chore. They can act on their assigned chores. The backend restricts admin actions, proof uploads, and review votes to the appropriate household members.
- A reviewer outside a custom rotation can approve. A duplicate vote or a retried completion cannot advance the turn twice. If approval becomes impossible, a replacement photo starts a fresh review of the same turn.
- Verify that early completion, a delayed first reminder, and a muted reminder each behave as specified. Check both Kitchen and Trash examples against the existing history and preferences after migrating.
