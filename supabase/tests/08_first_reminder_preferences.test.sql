begin;
set local plpgsql.check_asserts = on;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid');
\ir ../setup/members.sql

do $$
declare
  assignee constant uuid := '00000000-0000-4000-8000-000000000001';
  kitchen constant uuid := '00000000-0000-4000-8000-000000000101';
  zone constant text := 'America/Phoenix';
  today constant date := (clock_timestamp() at time zone zone)::date;
  tomorrow constant date := today + 1;
  yesterday constant date := today - 1;
  expected timestamptz;
  original_opening timestamptz;
  claim record;
  saved jsonb;
  turn household.assignments;
begin
  perform set_config('request.jwt.claim.sub', assignee::text, true);
  update household.chores set opening_mode = 'at_reminder_time', default_reminder_time = '07:00'
    where id = kitchen;
  perform household.start(kitchen, assignee, (tomorrow + time '06:00') at time zone zone);
  perform public.chore_register_device('ExpoPushToken[Dhaivat]');

  saved := public.chore_save_preferences(kitchen, time '06:30', 120, false);
  assert saved->>'preferred_time' = '06:30:00' and saved->>'repeat_minutes' = '120';
  select * into strict turn from household.assignments where chore_id = kitchen;
  expected := (tomorrow + time '06:30') at time zone zone;
  assert turn.opens_at = expected and turn.first_reminder_at = expected,
    'the earlier time opens and reminds on the same day';
  assert not exists (select from household.due_delivery_targets(expected - interval '1 second')
    where assignment_id = turn.id);
  assert exists (select from household.due_delivery_targets(expected)
    where assignment_id = turn.id and due_at = expected), 'delivery follows the rescheduled time';

  perform public.chore_save_preferences(kitchen, time '08:15', 120, false);
  select * into strict turn from household.assignments where chore_id = kitchen;
  expected := (tomorrow + time '08:15') at time zone zone;
  assert turn.opens_at = expected and turn.first_reminder_at = expected,
    'a later time delays both the unopened turn and first reminder';

  perform public.chore_save_preferences(kitchen, time '05:30', 120, false);
  select * into strict turn from household.assignments where chore_id = kitchen;
  expected := (tomorrow + 1 + time '05:30') at time zone zone;
  assert turn.opens_at = expected and turn.first_reminder_at = expected,
    'a new clock time before handoff moves to the following household day';

  update household.assignments set assigned_at = (yesterday + time '06:00') at time zone zone,
    opens_at = (tomorrow + time '05:30') at time zone zone,
    first_reminder_at = (tomorrow + time '05:30') at time zone zone, earliest_reminder_day = today
  where id = turn.id;
  perform public.chore_save_preferences(kitchen, time '00:00', 120, false);
  select * into strict turn from household.assignments where chore_id = kitchen;
  expected := (tomorrow + time '00:00') at time zone zone;
  assert turn.opens_at = expected and turn.first_reminder_at = expected,
    'a clock time that already elapsed today does not backdate an unopened turn';

  original_opening := (yesterday + time '07:00') at time zone zone;
  update household.assignments set opens_at = original_opening,
    first_reminder_at = original_opening, earliest_reminder_day = yesterday where id = turn.id;
  perform public.chore_save_preferences(kitchen, time '08:00', 120, false);
  select * into strict turn from household.assignments where chore_id = kitchen;
  expected := (yesterday + time '08:00') at time zone zone;
  assert turn.opens_at = original_opening and turn.first_reminder_at = expected,
    'an open turn stays open when its unsent reminder gets a new clock time';

  select * into strict claim from household.claim_deliveries(expected);
  assert (select count(*) from household.prepare_delivery(claim.id, claim.claim_token, expected)) = 1;
  assert household.record_delivery(claim.id, claim.claim_token, 'ambiguous', null, 'Test');
  perform public.chore_save_preferences(kitchen, time '09:00', 240, false);
  select * into strict turn from household.assignments where chore_id = kitchen;
  assert turn.opens_at = original_opening and turn.first_reminder_at = expected,
    'editing preferences after dispatch does not reschedule the first reminder';
end;
$$;

rollback;
