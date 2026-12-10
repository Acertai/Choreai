begin;
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid');
\ir ../setup/members.sql

do $$
declare
  dhaivat constant uuid := '00000000-0000-4000-8000-000000000001';
  drashya constant uuid := '00000000-0000-4000-8000-000000000002';
  shubh constant uuid := '00000000-0000-4000-8000-000000000003';
  manav constant uuid := '00000000-0000-4000-8000-000000000004';
  kitchen constant uuid := '00000000-0000-4000-8000-000000000101';
  trash constant uuid := '00000000-0000-4000-8000-000000000102';
  handoff timestamptz := clock_timestamp();
  previous household.assignments;
begin
  perform set_config('request.jwt.claim.sub', dhaivat::text, true);
  perform household.start(kitchen, drashya, handoff);
  perform household.start(trash, drashya, handoff);
  select * into strict previous from household.assignments where chore_id = kitchen;
  perform household.complete_assignment(previous, handoff, 'America/Phoenix');
  assert (select assignee = shubh from household.assignments where chore_id = kitchen and completed_at is null);
  perform set_config('request.jwt.claim.sub', manav::text, true);
  perform public.chore_save_preferences(kitchen, time '08:35', null, false);
  perform set_config('request.jwt.claim.sub', dhaivat::text, true);
  perform public.chore_save_lineup(array[shubh, dhaivat, drashya, manav], 0);
  assert (select assignee = manav and (first_reminder_at at time zone 'America/Phoenix')::time = time '08:35'
    from household.assignments where chore_id = kitchen and completed_at is null);
  assert (select assignee = drashya from household.assignments where chore_id = trash and completed_at is null);
end;
$$;
rollback;
