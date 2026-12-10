create or replace function public.chore_create(p_settings jsonb, p_first_member_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  chore household.chores := household.write_chore(null, p_settings, null);
  settings household.settings := household.lock_settings();
  first_assignment jsonb;
begin
  first_assignment := household.start(chore.id, p_first_member_id);
  update household.assignments turn
  set opens_at = turn.assigned_at,
      earliest_reminder_day = (turn.assigned_at at time zone settings.time_zone)::date,
      first_reminder_at = household.reminder_at(
        (turn.assigned_at at time zone settings.time_zone)::date,
        coalesce((select pref.preferred_time from household.preferences pref
          where pref.chore_id = turn.chore_id and pref.member_id = turn.assignee), turn.default_reminder_time),
        turn.assigned_at, settings.time_zone)
  where turn.id = (first_assignment->>'id')::uuid
    and turn.opening_mode = 'on_reminder_day';
  return household.chore_json(chore);
end;
$$;
