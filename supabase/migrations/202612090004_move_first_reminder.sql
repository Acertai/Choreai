create or replace function public.chore_save_preferences(
  p_chore_id uuid, p_preferred_time time, p_repeat_minutes integer, p_muted boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  member household.members := household.current_member();
  settings household.settings := household.lock_settings();
  saved_at constant timestamptz := clock_timestamp();
  chore household.chores;
  previous_time time;
  saved household.preferences;
begin
  select * into chore from household.chores where id = p_chore_id;
  if not found then raise exception 'Choose a chore.' using errcode = '22023'; end if;

  select pref.preferred_time into previous_time
  from household.preferences pref
  where pref.member_id = member.user_id and pref.chore_id = p_chore_id;

  insert into household.preferences(member_id, chore_id, kind, preferred_time, repeat_minutes, muted)
  values(member.user_id, chore.id, chore.kind, p_preferred_time, p_repeat_minutes, p_muted)
  on conflict (member_id, chore_id) do update set preferred_time = excluded.preferred_time,
    repeat_minutes = excluded.repeat_minutes, muted = excluded.muted returning * into saved;

  with pending as (
    select turn.id, turn.assigned_at, turn.opens_at, turn.earliest_reminder_day,
      coalesce(saved.preferred_time, turn.default_reminder_time) as preferred_time,
      turn.opening_mode = 'at_reminder_time' and turn.opens_at > saved_at as move_opening
    from household.assignments turn
    where turn.chore_id = p_chore_id and turn.assignee = member.user_id
      and turn.completed_at is null
      and coalesce(previous_time, turn.default_reminder_time)
        <> coalesce(saved.preferred_time, turn.default_reminder_time)
      and not exists (
        select from household.delivery_targets target where target.assignment_id = turn.id
          and target.proof_id is null and target.last_dispatched_at is not null
      )
  ), rescheduled as (
    select pending.id, pending.move_opening, household.reminder_at(
      pending.earliest_reminder_day, pending.preferred_time,
      greatest(pending.assigned_at, case when pending.move_opening then saved_at else pending.opens_at end),
      settings.time_zone
    ) as reminder_at
    from pending
  )
  update household.assignments turn
  set first_reminder_at = rescheduled.reminder_at,
    opens_at = case when rescheduled.move_opening then rescheduled.reminder_at else turn.opens_at end
  from rescheduled where turn.id = rescheduled.id;

  return household.preference_json(chore, saved);
end $$;
