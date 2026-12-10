begin;
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid');
\ir ../setup/members.sql

do $$
declare
  owner constant uuid := '00000000-0000-4000-8000-000000000001';
  zone constant text := 'America/Phoenix';
  config constant jsonb := '{"title":"Test assignment","instructions":"","checklist":[],
    "completion_mode":"done_or_photo","approvals_required":1,"timing_anchor":"completion_date",
    "delay_days":1,"opening_mode":"on_reminder_day","default_reminder_time":"07:00","rotation_member_ids":null}';
  new_chore_id uuid;
  first_turn household.assignments;
  next_turn household.assignments;
  reminder_day date;
  assigned_local timestamp;
  finished_at timestamptz;
begin
  perform set_config('request.jwt.claim.sub', owner::text, true);
  new_chore_id := (public.chore_create(config, owner)->>'id')::uuid;
  select * into strict first_turn from household.assignments where assignments.chore_id = new_chore_id;
  assigned_local := first_turn.assigned_at at time zone zone;
  reminder_day := assigned_local::date + case when assigned_local::time > time '07:00' then 1 else 0 end;
  assert first_turn.earliest_reminder_day = assigned_local::date;
  assert first_turn.opens_at = first_turn.assigned_at;
  assert first_turn.first_reminder_at = (reminder_day + time '07:00') at time zone zone;
  assert household.assignment_json(first_turn, owner, clock_timestamp())->>'status' = 'open';

  finished_at := (public.chore_finish(first_turn.id)->>'completed_at')::timestamptz;
  select * into strict next_turn from household.assignments
  where assignments.chore_id = new_chore_id and completed_at is null;
  assert next_turn.opens_at = (((finished_at at time zone zone)::date + 1)::timestamp at time zone zone);
end;
$$;
rollback;
