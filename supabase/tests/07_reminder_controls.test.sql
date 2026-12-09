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
  owner constant uuid := '00000000-0000-4000-8000-000000000001';
  trash constant uuid := '00000000-0000-4000-8000-000000000102';
  reminder_at timestamptz;
  expected_at timestamptz;
  invalid_minutes integer;
  turn_id uuid;
  saved jsonb;
  claimed record;
begin
  perform set_config('request.jwt.claim.sub', owner::text, true);
  perform public.chore_register_device('ExpoPushToken[Dhaivat]');
  foreach invalid_minutes in array array[0, 30, 90, 780] loop
    begin
      perform public.chore_save_preferences(trash, null, invalid_minutes, false);
      raise exception 'unsupported interval was unexpectedly saved: %', invalid_minutes;
    exception when check_violation then null;
    end;
  end loop;
  assert public.chore_save_preferences(trash, null, 720, false)->>'repeat_minutes' = '720';
  saved := public.chore_save_preferences(trash, null, 240, false);
  assert saved->>'preferred_time' = '07:00:00' and saved->>'uses_default_time' = 'true';
  assert saved->>'repeat_minutes' = '240';

  turn_id := (household.start(trash, owner, '2026-12-07 06:00-07')->>'id')::uuid;
  foreach expected_at in array array[
    timestamptz '2026-12-10 07:00-07', '2026-12-10 11:00-07', '2026-12-10 15:00-07',
    '2026-12-10 19:00-07', '2026-12-10 23:00-07', '2026-12-11 03:00-07'
  ] loop
    assert not exists (select from household.due_delivery_targets(expected_at - interval '1 minute')),
      'nothing is due before the next four-hour slot';
    select due_at into strict reminder_at from household.due_delivery_targets(expected_at);
    assert reminder_at = expected_at, 'repeats follow the first reminder even when a dispatch runs late';
    select * into strict claimed from household.claim_deliveries(expected_at + interval '1 minute');
    assert (select count(*) from household.prepare_delivery(claimed.id, claimed.claim_token, expected_at + interval '1 minute')) = 1;
    assert household.record_delivery(claimed.id, claimed.claim_token, 'ambiguous', null, 'Test');
    assert not exists (select from household.due_delivery_targets(expected_at + interval '1 minute'));
  end loop;

  perform household.finish(turn_id, owner, '2026-12-11 04:00-07');
  assert not exists (select from household.due_delivery_targets('2026-12-11 07:00-07') where assignment_id = turn_id),
    'finished chores stop repeating';
end;
$$;

rollback;
