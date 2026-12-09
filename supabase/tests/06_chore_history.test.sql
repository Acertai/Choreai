begin;
set local plpgsql.check_asserts = on;
set local time zone 'Europe/Berlin';

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid');
\ir ../setup/members.sql

do $$
declare
  shubh constant uuid := '00000000-0000-4000-8000-000000000003';
  phoenix_day constant date := (statement_timestamp() at time zone 'America/Phoenix')::date;
  midnight constant timestamptz := phoenix_day::timestamp at time zone 'America/Phoenix';
  overview jsonb;
  first_page jsonb;
  second_page jsonb;
  cursor_after jsonb;
  seen uuid[];
  expected uuid[];
begin
  perform set_config('request.jwt.claim.sub', shubh::text, true);

  insert into household.assignments (
    chore_id, assignee, day, assigned_at, opens_at, first_reminder_at, completed_at,
    title, instructions, checklist, completion_mode, timing_anchor, delay_days, opening_mode,
    default_reminder_time, earliest_reminder_day
  )
  select c.id, shubh, phoenix_day - 1, midnight - interval '2 hours', midnight - interval '2 hours',
    midnight - interval '1 hour', case when fixture <= 53 then midnight else midnight - interval '1 second' end,
    c.title, c.instructions, c.checklist, c.completion_mode, c.timing_anchor, c.delay_days,
    c.opening_mode, c.default_reminder_time, phoenix_day - 1
  from household.chores c cross join generate_series(1, 55) fixture
  where c.title = 'Trash';

  perform public.chore_start((select id from household.chores where title = 'Kitchen cleanup'), shubh);
  select array_agg(id order by completed_at desc, id asc) into expected
  from household.assignments where completed_at is not null;

  assert to_regprocedure('public.chore_history(timestamp with time zone,uuid)') is not null,
    'History is fetched through a dedicated cursor endpoint';
  assert has_function_privilege('authenticated', 'public.chore_history(timestamp with time zone,uuid)', 'execute')
    and not has_function_privilege('anon', 'public.chore_history(timestamp with time zone,uuid)', 'execute');
  begin
    perform public.chore_history(midnight, null);
    assert false, 'a truncated History cursor should be rejected';
  exception when invalid_parameter_value then
    null;
  end;

  first_page := public.chore_history();
  assert jsonb_array_length(first_page -> 'items') = 50;
  cursor_after := first_page -> 'next_cursor';
  assert (cursor_after ->> 'completed_at')::timestamptz = midnight,
    'the page boundary cuts through rows with the same completion time';
  second_page := public.chore_history((cursor_after ->> 'completed_at')::timestamptz, (cursor_after ->> 'id')::uuid);
  assert jsonb_array_length(second_page -> 'items') = 5;
  assert second_page -> 'next_cursor' = 'null'::jsonb;
  select array_agg((item ->> 'id')::uuid order by ordinal) into seen
  from jsonb_array_elements((first_page -> 'items') || (second_page -> 'items')) with ordinality as elements(item, ordinal);
  assert seen = expected, 'every turn appears once in the same order across cursor pages';

  overview := public.chore_overview();
  assert (overview ->> 'today')::date = phoenix_day;
  assert (overview ->> 'today_completed_count')::integer = 53, 'Today counts all turns completed since Phoenix midnight';
  assert jsonb_array_length(overview -> 'today_completions') = 53;
  assert jsonb_array_length(overview -> 'assignments') = 1, 'unfinished turns remain separate from completions';
  assert not overview ? 'history', 'overview no longer carries the entire History payload';
end;
$$;

rollback;
