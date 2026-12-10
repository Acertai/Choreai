create or replace function public.chore_save_lineup(p_member_ids uuid[], p_expected_revision int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  settings household.settings;
  roster_size integer;
  revised integer;
  saved_at timestamptz;
begin
  perform household.require_admin();
  settings := household.lock_settings();
  if p_expected_revision is distinct from settings.lineup_revision then
    raise exception 'The lineup changed. Refresh it before saving again.' using errcode = 'PT409';
  end if;

  select count(*) into roster_size from household.members;
  if array_ndims(p_member_ids) is distinct from 1
     or cardinality(p_member_ids) <> roster_size
     or (select count(distinct user_id) from household.members where user_id = any(p_member_ids)) <> roster_size then
    raise exception 'Include each household member exactly once.' using errcode = '22023';
  end if;

  update household.members as member set position = lineup.ordinal - 1
  from unnest(p_member_ids) with ordinality as lineup(member_id, ordinal)
  where member.user_id = lineup.member_id;

  saved_at := clock_timestamp();
  with upcoming as (
    select turn.id, successor.user_id, turn.opening_mode,
      household.reminder_at(turn.earliest_reminder_day,
        coalesce(pref.preferred_time, turn.default_reminder_time),
        greatest(turn.assigned_at, saved_at, case when turn.opening_mode <> 'at_reminder_time' then turn.opens_at end),
        settings.time_zone) as first_reminder
    from household.assignments turn
    join lateral (
      select previous.assignee from household.assignments previous
      where previous.chore_id = turn.chore_id and previous.completed_at is not null
      order by previous.completed_at desc, previous.id limit 1
    ) previous on true
    join household.members predecessor on predecessor.user_id = previous.assignee
    cross join lateral (
      select candidate.user_id from household.members candidate
      order by candidate.position <= predecessor.position, candidate.position limit 1
    ) successor
    left join household.preferences pref on pref.member_id = successor.user_id and pref.chore_id = turn.chore_id
    where turn.completed_at is null and turn.opens_at > saved_at
      and successor.user_id <> turn.assignee
      and not exists (select from household.chore_rotation_members custom where custom.chore_id = turn.chore_id)
  )
  update household.assignments turn
  set assignee = upcoming.user_id, first_reminder_at = upcoming.first_reminder,
    opens_at = case when upcoming.opening_mode = 'at_reminder_time' then upcoming.first_reminder else turn.opens_at end
  from upcoming where upcoming.id = turn.id;

  update household.settings
  set lineup_revision = lineup_revision + 1
  where singleton
  returning lineup_revision into revised;
  return jsonb_build_object('members', household.roster_json(), 'lineup_revision', revised);
end;
$$;
