-- Migrate only the original defaults on untouched built-in chores.
-- Keep explicit chore and member times, completed turns, and reminders already sent.
with changed_defaults as (
  update household.chores
  set default_reminder_time = time '07:00', revision = revision + 1
  where kind in ('kitchen', 'trash')
    and revision = 0
    and default_reminder_time = time '09:00'
  returning id, default_reminder_time
), pending_turns as (
  select turn.id, changed.default_reminder_time, household.reminder_at(
    turn.earliest_reminder_day,
    coalesce(pref.preferred_time, changed.default_reminder_time),
    case when opening.moves_with_reminder
      then turn.assigned_at else greatest(turn.assigned_at, turn.opens_at) end,
    settings.time_zone
  ) as reminder_at, opening.moves_with_reminder
  from household.assignments turn
  join changed_defaults changed on changed.id = turn.chore_id
  cross join household.settings settings
  cross join lateral (
    select turn.opening_mode = 'at_reminder_time' and turn.opens_at > transaction_timestamp()
  ) opening(moves_with_reminder)
  left join household.preferences pref on pref.chore_id = turn.chore_id and pref.member_id = turn.assignee
  where turn.completed_at is null
    and turn.default_reminder_time = time '09:00'
    and not exists (
      select from household.delivery_targets target
      where target.assignment_id = turn.id and target.proof_id is null
        and target.last_dispatched_at is not null
    )
)
update household.assignments turn
set default_reminder_time = pending.default_reminder_time,
  first_reminder_at = pending.reminder_at,
  opens_at = case when pending.moves_with_reminder then pending.reminder_at else turn.opens_at end
from pending_turns pending
where turn.id = pending.id;
