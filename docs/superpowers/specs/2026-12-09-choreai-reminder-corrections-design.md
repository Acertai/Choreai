# ChoreAI reminder corrections

December 9, 2026

## Goal

Prepare the Today and History branch for release by preserving saved reminder defaults, honoring first-reminder edits on scheduled turns, and spacing repeat notifications by the household member's chosen interval. ChoreAI uses the household time zone for clock times and elapsed hours for repeat intervals.

## Default first reminder

New chores start with a 7:00 AM default. During upgrade, change the original 9:00 AM default only on built-in Kitchen and Trash chores that still have their original revision and default. Preserve custom chores, edited built-in chores, and every personal time override. The admin can continue to set a chore's default with the clock picker. A member's reminder picker displays their effective time from the server and can return to the chore's default.

Update the stored default on an active turn when it still carries the old built-in default and its first reminder has not gone out. Preserve any personal override when calculating the turn's next first reminder. Keep open turns open and preserve completed history and the timing of turns with a prior dispatch.

## Editing the first reminder

For a turn still scheduled to open at its first reminder, recalculate the first reminder and opening together when its assignee changes their time before any dispatch. Choose the first eligible occurrence of the selected household clock time on or after the earliest reminder day. The result must be at or after handoff and the time the edit is saved. If today's selected time has passed, use the next eligible day.

For a turn already open, keep its opening timestamp and update its unsent reminder subject to the existing opening and handoff rules. A saved preference also applies to future turns. Once a reminder has gone out, changing the first reminder preference preserves the current turn's recorded opening and first reminder. Keep authorization and the workflow lock in the existing preference save.

## Repeating reminders

Members can select 1 through 12 whole hours or turn repeats off. Keep the configured first-reminder clock time. Calculate each subsequent due time from the most recent dispatch attempt to that device for that turn. A four-hour repeat following a 10:55 AM dispatch is due at 2:55 PM, even if 10:55 AM was later than the scheduled first reminder. If the worker runs late, send a single due reminder and start the next interval from that dispatch. Existing intervals below an hour become one hour. Keep mute, review-alert, device registration, and completion behavior intact.

## Verification and rollout

- Upgrade a disposable database populated with custom defaults, built-in chores, open and scheduled turns, completed history, and personal preferences. Check that only the intended built-in defaults change.
- Save an earlier and a later first-reminder time on a scheduled turn. Verify both timestamps, a time that already passed, and behavior for an already-open turn and a turn with a prior dispatch.
- Simulate a delayed dispatch and check that no repeat is due before the full interval. Check the exact due time and that completion stops repeats.
- Run the TypeScript and app tests, web export, and Supabase SQL suites. Check the clock and push delivery on a household phone during rollout.
- Verify the production migration history before release. Apply the corrected pending migrations and check the schema before promoting the compatible frontend. A cached older frontend may offer minute intervals that the upgraded database rejects. Refresh the installed web app after deploying.
