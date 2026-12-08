# ChoreAI decision log

Add a dated row when the household confirms or changes a decision. Defaults are implementation choices the household can revisit.

## Kitchen and Trash prototype

On 2026-12-07, the household agreed to these rules. The earlier prototype decisions below are retained as project history.

- Use the shared lineup Dhaivat → Drashya → Shubh → Manav. Shubh and Dhaivat can edit the lineup and select each chore's first assignee. Changes apply at the next handoff.
- Give each roommate personal reminder settings for each chore. The household calendar and reminder times use `America/Phoenix`.
- Require two separate peer approvals to finish a Kitchen turn. A photo submission alerts all three other roommates. Two rejections or an expired pending photo send the same turn back for a fresh upload.
- Complete Trash by tapping **I threw the trash out** or submitting a photo. Assign the next roommate immediately and schedule their first reminder three household calendar days after completion.
- Expire photos after seven days and retain the completion and review history. Work on house cleaning after Kitchen and Trash.
- Use the [prototype spec](docs/superpowers/specs/2026-12-07-choreai-rotation-design.md) for acceptance checks and a fresh local Supabase project for verification.

## Requirements from the household

| Date | Decision |
| --- | --- |
| 2026-12-04 | The app serves Manav, Shubh, Drashya, and Dhaivat. Development and operation should stay within a $0 budget. |
| 2026-12-04 | Remind the assigned person every hour until they upload photo evidence in the app. |
| 2026-12-04 | Use native app notifications and in-app photo uploads. The earlier Telegram proposal was superseded. |
| 2026-12-04 | Delete uploaded evidence weekly to keep storage usage bounded. |
| 2026-12-04 | Target the Apple App Store and Google Play to serve both iPhone and Android users. |
| 2026-12-04 | Keep this decision log in the repository. |
| 2026-12-04 | Make Dhaivat and Shubh the initial schedule admins. This supersedes the earlier choice of Manav. |
| 2026-12-04 | Wait for the current assignee to upload photo proof before handing the chore to the next person. This supersedes rotation by calendar date alone. |
| 2026-12-05 | Let household admins control how often reminders repeat. |
| 2026-12-05 | Use **ChoreAI** as the app's display name. |

## Implementation decisions

| Date | Decision | Reason or effect |
| --- | --- | --- |
| 2026-12-04 | Use a single Expo and React Native codebase with Supabase Auth, Postgres, Edge Functions, and Cron. Expo Push relays notifications through Apple Push Notification service and Firebase Cloud Messaging. | One codebase for both platforms, a managed free-tier backend, and notifications when the app is closed. |
| 2026-12-04 | Start with a private household roster and invite-only email and password sign-in. | The four accounts are provisioned by the owner, with the admin roles set by the roster script. |
| 2026-12-04 | Rotate Manav → Shubh → Drashya → Dhaivat. Each schedule has its own start date, starting person, and first reminder time, which defaults to 9 a.m. | The app can handle multiple daily chores. No chore names or instructions were supplied, so the schedule starts empty. |
| 2026-12-04 | Default the household clock to `America/Phoenix`, configurable before adding chores. | Day boundaries, assignments, and photo cleanup use one household clock across phones. |
| 2026-12-04 | Keep the current assignee and hourly reminders after midnight. A saved photo advances each chore by one position in the roster. Start at most one new turn per chore per household day. | A same-day completion unlocks tomorrow's turn. Completing an overdue assignment can hand off immediately if the next turn is eligible that day. Edits and archiving affect future assignments. |
| 2026-12-04 | When moving an existing schedule to photo-based handoffs, keep its oldest open turn and completion history. Mark extra open turns created by the calendar scheduler as superseded. | The household sees one open turn per chore, and the original database records are retained. |
| 2026-12-04 | Check for due reminders every five minutes and record each attempt per assignment and registered device. Keep the lock-screen text private and link to the chore. | The backend deduplicates sends, skips missed reminders after downtime, and tracks notification errors. A notification already queued by a push provider can still arrive after completion. |
| 2026-12-05 | Use a per-chore reminder frequency of 5, 15, or 30 minutes, or 1, 2, or 4 hours. Default to one hour. | An admin's change applies to the open turn and future turns. The first reminder time stays as assigned, and repeats use the last recorded attempt on each phone. |
| 2026-12-04 | Allow the assignee to take a picture or use their library. Normalize to JPEG on the phone and validate the file on the backend. Keep proof files private and cap each at 600 KiB. Household members can view available proof in the app. | The limit fits the free tier. Authorization and image validation run on the server. |
| 2026-12-04 | Save proof and mark the assignment complete in one Postgres transaction. Store photo bytes in a separate private table. | A failed upload leaves the assignment pending. Retrying a saved upload preserves the original completion. No separate photo-storage service is needed. |
| 2026-12-04 | Clear photos at the next Monday midnight in household time. The cleanup runs independently every five minutes. Keep completion records and show the latest 50 in the app. | Weekly cleanup bounds live storage and preserves history. A Sunday upload may stay visible for only a short time. |
| 2026-12-04 | Support a separate Supabase project for reviewer sign-in and an optional public privacy link. | Apple and Google reviewers can exercise the app with test data while household photos stay private. Configure both before submission. |
| 2026-12-04 | Use `Household Chores` as the working name and `app.householdchores.mobile` as the initial platform identifier. | The release owner can select the final name and identifiers before creating the store listings. |
| 2026-12-04 | Upgrade to Expo SDK 58 and its compatible React Native packages for Xcode 27. | Expo now supplies the UIKit scene lifecycle required on iOS 27 and raises outdated CocoaPods resource bundle deployment targets during installation. |

## Pending release decisions

| Date | Item | Status |
| --- | --- | --- |
| 2026-12-04 | Resolve the $0 budget and store distribution requirements. | Apple normally charges US$99 annually and Google Play US$25 once. Publication needs eligible developer accounts and authorization to submit. [Apple](https://developer.apple.com/programs/) · [Google](https://support.google.com/googleplay/android-developer/answer/6112435) |
| 2026-12-04 | Confirm the first chores and household time zone. | The app supports configuring chores, and the household time zone can be set before creating them. |
| 2026-12-04 | Decide on store visibility and supply a support contact, public privacy URL, reviewer accounts, and platform push credentials. | Source and configuration hooks are in the workspace. Live services and store listings still need setup. [Apple reviewer access](https://developer.apple.com/help/app-review/before-submitting-for-review/complete-review/) · [Google reviewer access](https://support.google.com/googleplay/android-developer/answer/15748846) |
