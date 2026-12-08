begin;
set local plpgsql.check_asserts = on;

do $$
begin
  assert to_regprocedure('public.chore_save_lineup(uuid[],integer)') is not null,
    'the household must provide a revision-checked lineup write';
  assert to_regprocedure('public.chore_save_preferences(text,time,integer,boolean)') is not null,
    'a member must be able to save preferences for one chore';
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid'),
  ('00000000-0000-4000-8000-000000000005', 'outside@example.invalid');

-- Run the real setup script with one email pasted into two slots.
\set seed_sql `cat supabase/setup/members.sql`
select set_config('household_test.duplicate_seed',
  replace(:'seed_sql', 'manav@example.invalid', 'shubh@example.invalid'), true) as duplicate_seed \gset

do $$
declare rejected boolean := false;
begin
  begin
    execute current_setting('household_test.duplicate_seed');
  exception when raise_exception then
    rejected := true;
  end;
  assert rejected, 'roster setup must reject the same Auth account in two slots';
  assert not exists (select from household.members), 'rejected setup must not insert a partial roster';
  assert not exists (select from household.preferences), 'rejected setup must not seed partial preferences';
end;
$$;

\ir ../setup/members.sql

do $$
begin
  assert (select array_agg(name order by position) from household.members)
    = array['Dhaivat', 'Drashya', 'Shubh', 'Manav'], 'default lineup';
  assert (select array_agg(name order by position) from household.members where is_admin)
    = array['Dhaivat', 'Shubh'], 'default admins';
  assert (select time_zone = 'America/Phoenix' and lineup_revision = 0 from household.settings),
    'household time zone and starting revision';
  assert (select array_agg(kind order by kind) from household.chores) = array['kitchen', 'trash'],
    'the two supported chores';
  assert (select count(*) from household.preferences) = 8, 'each member has both preferences';
  assert (
    select bool_and(p.repeat_minutes is null and not p.muted and p.preferred_time =
      case when m.name = 'Shubh' and p.kind = 'kitchen' then time '07:00' else time '09:00' end)
    from household.preferences p join household.members m on m.user_id = p.member_id
  ), 'default reminder times, single delivery and unmuted';
end;
$$;

set local role authenticated;
do $$
declare
  dhaivat constant uuid := '00000000-0000-4000-8000-000000000001';
  drashya constant uuid := '00000000-0000-4000-8000-000000000002';
  shubh constant uuid := '00000000-0000-4000-8000-000000000003';
  manav constant uuid := '00000000-0000-4000-8000-000000000004';
  outsider constant uuid := '00000000-0000-4000-8000-000000000005';
  reordered uuid[] := array[manav, shubh, drashya, dhaivat];
  invalid_roster uuid[];
  result jsonb;
begin
  perform set_config('request.jwt.claim.sub', drashya::text, true);
  begin
    perform public.chore_save_lineup(reordered, 0);
    raise exception 'a non-admin unexpectedly saved a lineup';
  exception when insufficient_privilege then null;
  end;

  begin
    perform * from household.members;
    raise exception 'authenticated members unexpectedly have direct table access';
  exception when insufficient_privilege then null;
  end;

  result := public.chore_save_preferences('kitchen', time '08:45', 15, true);
  assert result = '{"kind":"kitchen","preferred_time":"08:45:00","repeat_minutes":15,"muted":true}'::jsonb,
    'preference write returns the caller''s saved setting';
  begin
    perform public.chore_save_preferences('house', time '08:45', null, false);
    raise exception 'an unknown chore unexpectedly accepted preferences';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.chore_save_preferences('trash', time '08:45', 12, false);
    raise exception 'an unsupported repeat cadence was unexpectedly saved';
  exception when check_violation then null;
  end;
  begin
    perform public.chore_save_preferences('trash', time '24:00', null, false);
    raise exception 'an out-of-day time was unexpectedly saved';
  exception when check_violation then null;
  end;

  perform set_config('request.jwt.claim.sub', outsider::text, true);
  begin
    perform public.chore_save_preferences('trash', time '10:30', null, true);
    raise exception 'a signed-in non-member unexpectedly saved preferences';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.chore_register_device('ExpoPushToken[fictional_token]');
    raise exception 'a signed-in non-member unexpectedly registered a device';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', dhaivat::text, true);
  foreach invalid_roster slice 1 in array array[
    array[manav, shubh, drashya, drashya],
    array[manav, shubh, drashya, outsider],
    array[manav, shubh, drashya, null]
  ] loop
    begin
      perform public.chore_save_lineup(invalid_roster, 0);
      raise exception 'an invalid roster was unexpectedly saved: %', invalid_roster;
    exception when invalid_parameter_value then null;
    end;
  end loop;
  begin
    perform public.chore_save_lineup(array[manav, shubh, drashya], 0);
    raise exception 'an incomplete roster was unexpectedly saved';
  exception when invalid_parameter_value then null;
  end;

  result := public.chore_save_lineup(reordered, 0);
  assert result ->> 'lineup_revision' = '1', 'a successful save increments the revision';
  assert (select array_agg((item ->> 'id')::uuid order by ordinal)
          from jsonb_array_elements(result -> 'members') with ordinality as roster(item, ordinal))
    = reordered, 'the save returns the complete ordered lineup';

  perform public.chore_register_device('ExpoPushToken[fictional_token]');

  perform set_config('request.jwt.claim.sub', shubh::text, true);
  begin
    perform public.chore_save_lineup(array[dhaivat, drashya, shubh, manav], 0);
    raise exception 'a second admin unexpectedly overwrote a newer lineup';
  exception when sqlstate 'PT409' then null;
  end;

  perform public.chore_unregister_device('ExpoPushToken[fictional_token]');
end;
$$;

reset role;
\ir ../setup/members.sql

do $$
begin
  assert (select array_agg(name order by position) from household.members)
    = array['Manav', 'Shubh', 'Drashya', 'Dhaivat'], 'the full new order persists after a stale save and seed retry';
  assert (select lineup_revision from household.settings) = 1, 'failed saves and seed retry leave the revision alone';
  assert (
    select count(*) = 1 and bool_and(p.preferred_time = time '08:45' and p.repeat_minutes = 15 and p.muted)
    from household.preferences p join household.members m on m.user_id = p.member_id
    where m.name = 'Drashya' and p.kind = 'kitchen'
  ), 'the edited preference persists after setup is rerun';
  assert (
    select bool_and(p.repeat_minutes is null and not p.muted and p.preferred_time =
      case when m.name = 'Shubh' and p.kind = 'kitchen' then time '07:00' else time '09:00' end)
    from household.preferences p join household.members m on m.user_id = p.member_id
    where (m.name, p.kind) <> ('Drashya', 'kitchen')
  ), 'editing one preference leaves other chores and members alone';
  assert (select count(*) from household.devices where token = 'ExpoPushToken[fictional_token]') = 1,
    'another member cannot unregister a device';
end;
$$;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
select public.chore_unregister_device('ExpoPushToken[fictional_token]');
reset role;

do $$
declare
  member_id constant uuid := '00000000-0000-4000-8000-000000000001';
  kitchen_open constant timestamptz := '2026-12-07 00:00-07';
  trash_open constant timestamptz := '2026-12-07 08:00-07';
begin
  assert not exists (select from household.devices), 'the device owner can unregister it';

  insert into household.assignments (kind, day, assignee, assigned_at, opens_at, first_reminder_at)
  values ('kitchen', date '2026-12-07', member_id, kitchen_open, kitchen_open, '2026-12-07 09:00-07'),
         ('trash', date '2026-12-07', member_id, trash_open, trash_open, '2026-12-10 09:00-07');
  begin
    insert into household.assignments (kind, day, assignee, assigned_at, opens_at, first_reminder_at)
    values ('kitchen', date '2026-12-08', member_id, kitchen_open, kitchen_open + interval '1 day', '2026-12-08 09:00-07');
    raise exception 'two active turns for the same chore were unexpectedly allowed';
  exception when unique_violation then null;
  end;

  update household.assignments set completed_at = '2026-12-07 08:15-07';
  begin
    insert into household.assignments (kind, day, assignee, assigned_at, opens_at, first_reminder_at)
    values ('kitchen', date '2026-12-07', member_id, kitchen_open, kitchen_open, '2026-12-07 09:00-07');
    raise exception 'two Kitchen turns on the same date were unexpectedly allowed';
  exception when unique_violation then null;
  end;
  insert into household.assignments (kind, day, assignee, assigned_at, opens_at, first_reminder_at)
  values ('trash', date '2026-12-07', member_id, trash_open, trash_open, '2026-12-10 09:00-07');
end;
$$;

set local role anon;
do $$
begin
  begin
    perform public.chore_save_preferences('kitchen', time '09:00', null, false);
    raise exception 'an anonymous role unexpectedly gained access to preference writes';
  exception when insufficient_privilege then null;
  end;
end;
$$;

rollback;
