# ChoreAI kitchen and trash prototype

ChoreAI tells four roommates whose turn it is to clean the kitchen or take out the trash. The household can see each chore’s current assignee and completion history. Reminders follow the assignee’s preferences.

## Shared lineup and setup

- Start with Dhaivat → Drashya → Shubh → Manav → Dhaivat.
- Shubh and Dhaivat are admins. They can save a new order and independently choose the first assignee for each chore during setup. The other roommates can view the lineup.
- Both chores use the saved lineup, but each tracks its own turn. Saving a new lineup leaves any assigned turn and its pending reminders with the current assignee. The next handoff follows the saved lineup from that assignee’s position.
- Store the household time zone as `America/Phoenix`. Calendar dates and clock times use that time zone.

## Kitchen cleanup

- Schedule one turn per household day. When all turns finish on schedule, someone who cleans Monday is up again Friday.
- The current assignee uploads a private photo. An approval request goes to each of the other three roommates.
- Reviewers use the household checklist before approving. Dishes are put away or loaded into the dishwasher, the sink is clear, and the counters are wiped.
- Only those other roommates can vote. Each can approve or reject once per submission. Two distinct approvals complete the turn. One rejection leaves the other two free to approve.
- The second approval completes the turn and hands off to the next assignee in a single database transaction. Their turn opens on the later of the day after the previous turn’s scheduled date and the approval date. Send the reminder at the first preferred time on or after that opening date and at or after approval. A roommate can complete their open turn before that reminder arrives.
- A second rejection or an expired pending photo returns the same turn to the assignee for a replacement photo. Prior votes stay attached to the old submission. A replacement starts its own vote count and sends new approval requests.

## Trash

- The assignee owns the turn until they tap **I threw the trash out** or submit a photo. Either completes the turn immediately, and a photo requires no votes.
- The assignee marks Trash done after taking the bag out and putting a fresh liner in the bin.
- A completion immediately hands off to the next roommate in the app. Their first push is three household calendar days after the previous completion date, at their preferred trash reminder time. Monday completion means a Thursday reminder. The handoff itself sends no push.
- The assignee can finish before or after the first reminder. Each new countdown uses the actual completion date.

## Reminders and photos

- Each roommate can choose a time, a repeat frequency, or turn reminders off independently for each chore. Muting a chore does not change its lineup or assignment.
- Send repeat reminders only while the job still needs action from its assignee. Pause kitchen cleanup reminders while its photo is awaiting approval. Approval requests are separate from chore reminders and respect the device’s notification permissions.
- Create one approval request per reviewer per submission. Send it to that reviewer’s registered devices on the next scheduler run. If a turn is already complete or a submission no longer needs that reviewer’s vote when a push is due, skip it. A push already accepted by the provider can still arrive.
- Photos from either chore expire seven days after upload. Access ends at expiry, and scheduled cleanup deletes the image bytes. Completion history, submissions, and votes remain.
- Keep member data and photos private. The app signs in with Supabase Auth. Postgres checks membership, assignee and admin permissions, and owns all handoffs. The Expo push worker delivers notifications due in the database.

## Scope and prototype defaults

- Build Kitchen and Trash. House cleaning is separate work.
- Use a fresh local Supabase database for the prototype. The hosted database’s contents are unknown. Switching or resetting a hosted project requires a separate decision.
- Let the first Kitchen assignee start on the setup date and remind them at their next preferred time. Remind the first Trash assignee three household calendar days after the setup date.
- Use the existing reminder interval choices of 5, 15, 30, 60, 120, and 240 minutes, plus a setting for no repeats. Prefill Shubh’s Kitchen time with 7 a.m. and other times with the existing 9 a.m. default. Default to one reminder per turn, with delivery available after the user enables pushes on the phone.
- A saved preference change applies to unsent reminders for that member and chore. An open assignment stays with its current assignee.
- The prior direct-upload completion behavior and the Monday batch photo expiry are superseded by these rules.

## Acceptance checks

- Four test accounts can complete both chores end to end on a fresh local database. A full Kitchen rotation starting with Shubh on Monday returns to Shubh on Friday at 7 a.m. when each turn is approved on schedule.
- Kitchen proof stays pending after one rejection and one approval. The second distinct peer approval records one completion and one handoff. Duplicate submissions, concurrent votes, and votes on an old proof cannot create an extra handoff.
- Dhaivat marks Trash done Monday. Drashya sees his turn immediately and has his first reminder scheduled for Thursday at his chosen time. Both Done and photo completion follow the same rule.
- The database rejects unauthorized lineup changes, preference edits for another roommate, proof uploads by someone other than the assignee, self-votes, and photo reads from outside the household. A lineup edit preserves both current assignees.
- Pending Kitchen reviews remain visible in the app with phone notifications disabled. The worker rechecks eligibility before sending. Photo access ends seven days after upload while completion history remains readable.
- Verify camera upload, background notification delivery, and opening a Kitchen review from an alert on the phones the household will use before relying on the app.
