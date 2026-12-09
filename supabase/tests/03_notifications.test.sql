begin;
set local plpgsql.check_asserts = on;
set local time zone 'America/Phoenix';

do $$
begin
  assert to_regprocedure('public.chore_claim_deliveries()') is not null,
    'the scheduler needs one claim RPC for reminders and review requests';
  assert has_function_privilege('service_role', 'public.chore_claim_deliveries()', 'execute')
     and not has_function_privilege('authenticated', 'public.chore_claim_deliveries()', 'execute')
     and not has_function_privilege('anon', 'public.chore_prepare_delivery(uuid,uuid)', 'execute')
     and not has_function_privilege('authenticated', 'public.chore_record_delivery(uuid,uuid,text,text,text)', 'execute'),
    'only the service worker can claim, prepare and record deliveries';
end;
$$;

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
  setup_at constant timestamptz := '2026-12-07 06:30-07';
  uploaded_at constant timestamptz := '2026-12-07 08:05-07';
  proof_id constant uuid := '00000000-0000-4000-8000-000000000011';
  replacement constant uuid := '00000000-0000-4000-8000-000000000012';
  expiring_proof constant uuid := '00000000-0000-4000-8000-000000000013';
  kitchen_id uuid;
  trash_id uuid;
  successor_id uuid;
  claimed record;
  abandoned record;
  dispatching record;
  target record;
  review_tokens text[] := '{}';
  recovered_review_tokens text[] := '{}';
begin
  perform set_config('request.jwt.claim.sub', dhaivat::text, true);
  perform public.chore_register_device('ExpoPushToken[Dhaivat]');
  perform public.chore_save_preferences('00000000-0000-4000-8000-000000000101', time '09:00', null, true);
  kitchen_id := (household.start('00000000-0000-4000-8000-000000000101', shubh, setup_at) ->> 'id')::uuid;
  trash_id := (household.start('00000000-0000-4000-8000-000000000102', dhaivat, setup_at) ->> 'id')::uuid;
  perform set_config('request.jwt.claim.sub', drashya::text, true);
  perform public.chore_register_device('ExpoPushToken[Drashya]');
  perform public.chore_register_device('ExpoPushToken[DrashyaTablet]');
  perform set_config('request.jwt.claim.sub', manav::text, true);
  perform public.chore_register_device('ExpoPushToken[Manav]');
  perform set_config('request.jwt.claim.sub', shubh::text, true);
  perform public.chore_register_device('ExpoPushToken[Shubh]');

  assert not exists (select from household.claim_deliveries('2026-12-07 06:59-07')),
    'a job does not send before the first reminder instant';
  select * into strict claimed from household.claim_deliveries('2026-12-07 07:00-07');
  perform public.chore_save_preferences('00000000-0000-4000-8000-000000000101', time '08:00', 60, false);
  assert (public.chore_assignment(kitchen_id) ->> 'first_reminder_at')::timestamptz = '2026-12-07 08:00-07',
    'rescheduling an unsent first reminder updates the assignment shown in the app';
  assert not exists (select from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-07 07:01-07')),
    'preparation rechecks a first reminder moved later after claim';
  assert not exists (select from household.claim_deliveries('2026-12-07 07:59-07')),
    'the worker obeys the updated unsent reminder instant';

  select * into strict claimed from household.claim_deliveries('2026-12-07 08:00-07');
  perform public.chore_save_preferences('00000000-0000-4000-8000-000000000101', time '08:00', 60, true);
  assert not exists (select from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-07 08:01-07')),
    'muting a chore after claim suppresses its push';
  assert not exists (select from household.claim_deliveries('2026-12-07 08:01-07')),
    'muted chores cannot be claimed';

  perform public.chore_save_preferences('00000000-0000-4000-8000-000000000101', time '08:00', 60, false);
  select * into strict claimed from household.claim_deliveries('2026-12-07 08:02-07');
  select * into strict target from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-07 08:02-07');
  assert target.kind = 'reminder' and target.assignment_id = kitchen_id and target.token = 'ExpoPushToken[Shubh]',
    'a skipped preparation does not delay the original reminder when eligibility returns';
  assert household.record_delivery(claimed.id, claimed.claim_token, 'accepted', 'kitchen-ticket', null),
    'the worker can record an accepted reminder';
  assert not household.record_delivery(claimed.id, gen_random_uuid(), 'failed', 'kitchen-ticket', 'DeviceNotRegistered'),
    'recording a receipt requires the original claim token';
  perform public.chore_register_device('ExpoPushToken[ShubhTablet]');
  perform public.chore_save_preferences('00000000-0000-4000-8000-000000000101', time '08:05', 60, false);
  assert not exists (select from household.due_delivery_targets('2026-12-07 08:04-07')),
    'a newly registered device follows the current preference even after another device’s first push';
  perform public.chore_unregister_device('ExpoPushToken[ShubhTablet]');

  perform household.submit_photo(kitchen_id, shubh, proof_id, '/9j/2Q==', uploaded_at);
  for claimed in select * from household.claim_deliveries('2026-12-07 08:30-07') loop
    select * into strict target from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-07 08:30-07');
    assert target.kind = 'review' and target.assignment_id = kitchen_id,
      'a live Kitchen review pauses the assignee’s repeats';
    review_tokens := array_append(review_tokens, target.token);
    assert household.record_delivery(claimed.id, claimed.claim_token, 'ambiguous', null, 'ExpoRequestFailed'),
      'a send with an unknown outcome consumes the logical review delivery';
  end loop;
  assert (select array_agg(token order by token collate "C") from unnest(review_tokens) as tokens(token)) =
    array['ExpoPushToken[Dhaivat]', 'ExpoPushToken[DrashyaTablet]', 'ExpoPushToken[Drashya]', 'ExpoPushToken[Manav]'],
    'review alerts go to all three peers and their devices even when a peer muted Kitchen reminders';
  assert not exists (select from household.claim_deliveries('2026-12-07 08:40-07')),
    'the same review is not repeated after an ambiguous send';
  assert (select count(*) from household.due_receipts('2026-12-07 08:40-07')) = 1,
    'accepted tickets remain available for receipt polling';

  perform household.vote(proof_id, dhaivat, 'reject', '2026-12-07 08:40-07');
  perform household.vote(proof_id, drashya, 'reject', '2026-12-07 08:41-07');
  select * into strict claimed from household.claim_deliveries('2026-12-07 09:00-07');
  perform public.chore_save_preferences('00000000-0000-4000-8000-000000000101', time '08:05', 60, true);
  assert not exists (select from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-07 09:01-07')),
    'a claimed repeat can be skipped when the assignee mutes the chore';
  perform public.chore_save_preferences('00000000-0000-4000-8000-000000000101', time '08:05', 60, false);
  assert exists (select from household.due_delivery_targets('2026-12-07 09:01-07') where kind = 'reminder'),
    'skipping a repeat leaves its existing cadence due when the chore is unmuted';
  select * into strict claimed from household.claim_deliveries('2026-12-09 08:41-07');
  select * into strict target from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-09 08:41-07');
  assert target.kind = 'reminder' and target.token = 'ExpoPushToken[Shubh]',
    'the assignee resumes after rejection';
  assert household.record_delivery(claimed.id, claimed.claim_token, 'failed', null, 'MessageTooBig'),
    'a definitive provider rejection is recorded';
  assert not exists (select from household.claim_deliveries('2026-12-09 08:42-07')),
    'a missed run does not send a backlog of old repeats';

  perform household.submit_photo(kitchen_id, shubh, replacement, '/9j/2Q==', '2026-12-09 08:42-07');
  create temp table review_claims on commit drop as select * from household.claim_deliveries('2026-12-09 08:43-07');
  assert (select count(*) from review_claims) = 4, 'a replacement proof creates new deliveries for all current peers';
  perform household.vote(replacement, dhaivat, 'approve', '2026-12-09 08:44-07');
  perform public.chore_register_device('ExpoPushToken[DrashyaTablet]');
  for claimed in select * from review_claims loop
    for target in select * from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-09 08:44-07') loop
      recovered_review_tokens := array_append(recovered_review_tokens, target.token);
      assert household.record_delivery(claimed.id, claimed.claim_token, 'accepted', target.token, null),
        'the remaining review can obtain a receipt ticket';
    end loop;
  end loop;
  assert (select array_agg(token order by token) from unnest(recovered_review_tokens) as tokens(token)) =
    array['ExpoPushToken[Drashya]', 'ExpoPushToken[Manav]'],
    'preparation skips a current voter and a token transferred to another roommate';

  perform set_config('request.jwt.claim.sub', manav::text, true);
  perform public.chore_register_device('ExpoPushToken[Manav]');
  assert (
    select household.record_delivery(id, claim_token, 'failed', ticket_id, 'DeviceNotRegistered')
    from household.due_receipts('2026-12-09 09:00-07') where ticket_id = 'ExpoPushToken[Manav]'
  ), 'an Expo receipt can close an accepted delivery';
  assert exists (select from household.devices where token = 'ExpoPushToken[Manav]' and member_id = manav),
    'a delayed DeviceNotRegistered receipt cannot delete a newer device registration';

  perform public.chore_register_device('ExpoPushToken[ManavPhone]');
  select * into strict claimed from household.claim_deliveries('2026-12-09 09:00-07');
  perform household.vote(replacement, drashya, 'approve', '2026-12-09 09:01-07');
  assert not exists (select from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-09 09:01-07')),
    'an outstanding review claim cannot send after the second approval completes the turn';
  select id into strict successor_id from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101' and completed_at is null;
  perform household.submit_photo(successor_id, manav, expiring_proof, '/9j/2Q==', '2026-12-10 00:00-07');
  assert not exists (select from household.due_delivery_targets('2026-12-10 06:59-07') where assignment_id = trash_id),
    'Trash sends no reminder before the third local day’s preferred time';
  assert exists (select from household.due_delivery_targets('2026-12-10 07:00-07')
    where assignment_id = trash_id and kind = 'reminder'), 'Trash is due on the third local day at its preferred time';
  create temp table expiring_claims on commit drop as select * from household.claim_deliveries('2026-12-16 23:54-07');
  select * into strict abandoned from expiring_claims
    where id in (select delivery.id from household.deliveries delivery join household.delivery_targets intent
                 on intent.id = delivery.target_id where intent.proof_id = expiring_proof and intent.token = 'ExpoPushToken[Drashya]');
  select * into strict dispatching from expiring_claims
    where id in (select delivery.id from household.deliveries delivery join household.delivery_targets intent
                 on intent.id = delivery.target_id where intent.proof_id = expiring_proof and intent.token = 'ExpoPushToken[Dhaivat]');
  select * into strict target from household.prepare_delivery(dispatching.id, dispatching.claim_token, '2026-12-16 23:54-07');
  assert not exists (select from household.prepare_delivery(dispatching.id, dispatching.claim_token, '2026-12-16 23:54-07')),
    'a second caller using the same claim cannot enter dispatch';
  select * into strict claimed from household.claim_deliveries('2026-12-16 23:59-07') where id = abandoned.id;
  assert (select outcome = 'ambiguous' from household.deliveries where id = dispatching.id),
    'an abandoned dispatch is marked ambiguous instead of reclaimed';
  update household.deliveries set claimed_at = '2026-11-01 00:00-07' where id = dispatching.id;
  perform household.prune_deliveries('2026-12-16 23:59-07');
  assert not exists (select from household.deliveries where id = dispatching.id), 'retention prunes old attempt history';
  assert not exists (select from household.due_delivery_targets('2026-12-16 23:59-07') due
    where due.proof_id = expiring_proof and due.token = 'ExpoPushToken[Dhaivat]'),
    'pruning old attempts leaves durable review deduplication for the same device';
  assert claimed.claim_token <> abandoned.claim_token, 'an abandoned pre-dispatch claim is recovered with a fresh token';
  assert not exists (select from household.prepare_delivery(abandoned.id, abandoned.claim_token, '2026-12-16 23:59-07')),
    'the previous worker cannot use a recovered claim';
  assert not exists (select from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-17 00:00-07')),
    'preparation skips a proof at the seven-day expiry boundary';

  select delivery.id, delivery.claim_token into strict claimed from household.deliveries delivery
  join household.delivery_targets intent on intent.id = delivery.target_id
  where intent.assignment_id = trash_id and intent.proof_id is null;
  perform household.finish(trash_id, dhaivat, '2026-12-17 00:00-07');
  assert not exists (select from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-17 00:00-07')),
    'a Trash reminder claimed before completion cannot dispatch after handoff';

  select id into strict trash_id from household.assignments where chore_id = '00000000-0000-4000-8000-000000000102' and completed_at is null;
  create temp table due_after_handoff on commit drop as select * from household.claim_deliveries('2026-12-20 09:00-07');
  select due.* into strict claimed from due_after_handoff due where id in (
    select delivery.id from household.deliveries delivery join household.delivery_targets intent
    on intent.id = delivery.target_id where intent.assignment_id = trash_id
  );
  select * into strict target from household.prepare_delivery(claimed.id, claimed.claim_token, '2026-12-20 09:00-07');
  assert household.record_delivery(claimed.id, claimed.claim_token, 'failed', null, 'DeviceNotRegistered'),
    'a definitive invalid token clears its current registration';
  assert not exists (select from household.devices where token = target.token), 'an unchanged invalid token is deleted';
  perform set_config('request.jwt.claim.sub', drashya::text, true);
  perform public.chore_register_device(target.token);
  perform household.prune_deliveries('2027-01-21 09:00-07');
  assert not exists (select from household.due_delivery_targets('2027-01-21 09:00-07') where assignment_id = trash_id),
    'the default no-repeat reminder stays sent after dispatch history has aged out';
end;
$$;
rollback;

-- Use two independent transactions to verify that the same due devices cannot
-- be claimed by overlapping scheduler runs.
begin;
create extension dblink;
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid');
\ir ../setup/members.sql
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
select (household.start('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000003', '2026-12-07 06:30-07') ->> 'id') as kitchen_id \gset
select household.submit_photo(:'kitchen_id', '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000011', '/9j/2Q==', '2026-12-07 08:05-07') as proof \gset
insert into household.devices(token, member_id) values
  ('ExpoPushToken[A]', '00000000-0000-4000-8000-000000000001'),
  ('ExpoPushToken[B]', '00000000-0000-4000-8000-000000000001'),
  ('ExpoPushToken[C]', '00000000-0000-4000-8000-000000000002'),
  ('ExpoPushToken[D]', '00000000-0000-4000-8000-000000000004');
commit;

begin;
set local plpgsql.check_asserts = on;
do $$
declare
  connection text := format('dbname=%L host=%L port=%L user=%L', current_database(),
    split_part(current_setting('unix_socket_directories'), ',', 1), current_setting('port'), current_user);
  claim_sql constant text := $claim$select * from household.claim_deliveries('2026-12-07 08:05-07')$claim$;
  deadline timestamptz := clock_timestamp() + interval '5 seconds';
begin
  perform dblink_connect('claim_a', connection || ' application_name=claim_a');
  perform dblink_connect('claim_b', connection || ' application_name=claim_b');
  perform dblink_exec('claim_a', 'begin');
  assert (select count(*) from dblink('claim_a', claim_sql) as result(id uuid, claim_token uuid)) = 4,
    'the first scheduler claims each registered review device once';
  perform dblink_exec('claim_b', 'set statement_timeout = ''15s''');
  assert dblink_send_query('claim_b', claim_sql) = 1, 'the competing claim begins before the first commits';

  loop
    perform pg_stat_clear_snapshot();
    exit when exists (select from pg_stat_activity where datname = current_database()
      and application_name = 'claim_b' and wait_event_type = 'Lock');
    assert clock_timestamp() < deadline, 'the second claim overlaps the first claim transaction';
    perform pg_sleep(0.02);
  end loop;

  perform dblink_exec('claim_a', 'commit');
  assert not exists (select from dblink_get_result('claim_b') as result(id uuid, claim_token uuid)),
    'the competing scheduler cannot claim the same proof, recipient and device';
  perform dblink_disconnect('claim_a');
  perform dblink_disconnect('claim_b');

  insert into household.devices(token, member_id)
  select 'ExpoPushToken[Extra' || device || ']', '00000000-0000-4000-8000-000000000001'::uuid
  from generate_series(1, 53) as registration(device);
  assert (select count(*) from household.claim_deliveries('2026-12-07 08:05-07')) = 50,
    'one run claims at most 50 due devices';
  assert (select count(*) from household.claim_deliveries('2026-12-07 08:05-07')) = 3,
    'the remaining due devices are available to the next worker';
end;
$$;
rollback;

begin;
delete from household.deliveries delivery using household.delivery_targets target
where delivery.target_id = target.id and target.assignment_id = :'kitchen_id';
delete from household.delivery_targets where assignment_id = :'kitchen_id';
delete from household.review_requests where proof_id = '00000000-0000-4000-8000-000000000011';
delete from household.proofs where id = '00000000-0000-4000-8000-000000000011';
delete from household.assignments where id = :'kitchen_id';
delete from household.members where user_id in (
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000002',
  '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000004'
);
delete from auth.users where id in (
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000002',
  '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000004'
);
drop extension dblink;
commit;
