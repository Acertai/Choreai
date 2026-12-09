create index assignments_completed_history
  on household.assignments (completed_at desc, id)
  where completed_at is not null;

create function public.chore_history(
  p_before_completed_at timestamptz default null,
  p_before_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  viewer household.members := household.current_member();
  p_at constant timestamptz := statement_timestamp();
begin
  if (p_before_completed_at is null) <> (p_before_id is null) then
    raise exception 'Use both values from the History cursor.' using errcode = '22023';
  end if;

  return (
    with candidates as materialized (
      select turn.*
      from household.assignments turn
      where turn.completed_at is not null
        and turn.completed_at <= coalesce(p_before_completed_at, 'infinity'::timestamptz)
        and (
          p_before_id is null
          or turn.completed_at < p_before_completed_at
          or (turn.completed_at = p_before_completed_at and turn.id > p_before_id)
        )
      order by turn.completed_at desc, turn.id
      limit 51
    ), page as materialized (
      select * from candidates
      order by completed_at desc, id
      limit 50
    )
    select jsonb_build_object(
      'items', coalesce(jsonb_agg(household.assignment_json(page, viewer.user_id, p_at)
        order by page.completed_at desc, page.id), '[]'::jsonb),
      'next_cursor', case when (select count(*) from candidates) = 51 then (
        select jsonb_build_object('completed_at', last_turn.completed_at, 'id', last_turn.id)
        from page last_turn
        order by last_turn.completed_at asc, last_turn.id desc
        limit 1
      ) end
    )
    from page
  );
end;
$$;

revoke execute on function public.chore_history(timestamptz, uuid) from public, anon, authenticated, service_role;
grant execute on function public.chore_history(timestamptz, uuid) to authenticated;

create or replace function public.chore_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  viewer household.members := household.current_member();
  p_at constant timestamptz := statement_timestamp();
begin
  return (
    select jsonb_build_object(
      'today', calendar.today,
      'time_zone', settings.time_zone,
      'member', jsonb_build_object('id',viewer.user_id,'name',viewer.name,'position',viewer.position,'is_admin',viewer.is_admin),
      'members', household.roster_json(),
      'lineup_revision', settings.lineup_revision,
      'chores', (select jsonb_agg(household.chore_json(chore) order by chore.title,chore.id) from household.chores chore),
      'assignments', (select coalesce(jsonb_agg(household.assignment_json(turn,viewer.user_id,p_at)
        order by turn.title,turn.id), '[]'::jsonb)
        from household.assignments turn where turn.completed_at is null),
      'today_completions', completions.items,
      'today_completed_count', completions.total,
      'preferences', (select jsonb_agg(household.preference_json(chore,pref) order by chore.title,chore.id)
        from household.chores chore
        left join household.preferences pref on pref.chore_id=chore.id and pref.member_id=viewer.user_id)
    )
    from household.settings settings
    cross join lateral (
      select (p_at at time zone settings.time_zone)::date as today
    ) calendar
    cross join lateral (
      select count(*) as total, coalesce(jsonb_agg(household.assignment_json(turn, viewer.user_id, p_at)
        order by turn.completed_at desc, turn.id), '[]'::jsonb) as items
      from household.assignments turn
      where turn.completed_at >= (calendar.today::timestamp at time zone settings.time_zone)
        and turn.completed_at < ((calendar.today+1)::timestamp at time zone settings.time_zone)
    ) completions
  );
end;
$$;
