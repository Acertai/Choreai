-- Update the household default while preserving personal reminder times.
update household.chores
set default_reminder_time = time '07:00', revision = revision + 1
where default_reminder_time <> time '07:00';

-- Keep the cadence of reminders already sent and avoid closing an open chore.
with pending_turns as (
  select turn.id, turn.opens_at, turn.default_reminder_time, household.reminder_at(
    turn.earliest_reminder_day,
    coalesce(pref.preferred_time, time '07:00'),
    case when turn.opening_mode = 'at_reminder_time' and turn.opens_at > transaction_timestamp()
      then turn.assigned_at else greatest(turn.assigned_at, turn.opens_at) end,
    settings.time_zone
  ) as reminder_at
  from household.assignments turn
  cross join household.settings settings
  left join household.preferences pref on pref.chore_id = turn.chore_id and pref.member_id = turn.assignee
  where turn.completed_at is null
    and not exists (
      select from household.delivery_targets target
      where target.assignment_id = turn.id and target.proof_id is null
        and target.last_dispatched_at is not null
    )
)
update household.assignments turn
set default_reminder_time = time '07:00',
  first_reminder_at = pending.reminder_at,
  opens_at = case
    when turn.opening_mode = 'at_reminder_time' and pending.opens_at > transaction_timestamp()
      then pending.reminder_at else pending.opens_at end
from pending_turns pending
where turn.id = pending.id
  and (turn.default_reminder_time <> time '07:00' or turn.first_reminder_at <> pending.reminder_at);
