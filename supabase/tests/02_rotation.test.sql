begin;
set local plpgsql.check_asserts = on;

do $$
begin
  assert to_regprocedure('public.chore_start(uuid,uuid)') is not null,
    'an admin can independently start either chore';
  assert to_regprocedure('public.chore_vote(uuid,text)') is not null,
    'an eligible peer can vote on a proof';
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid'),
  ('00000000-0000-4000-8000-000000000005', 'outside@example.invalid');
\ir ../setup/members.sql

-- Call the same internal transactions as the RPCs with fixed Phoenix times.
do $$
declare
  dhaivat constant uuid := '00000000-0000-4000-8000-000000000001';
  drashya constant uuid := '00000000-0000-4000-8000-000000000002';
  shubh constant uuid := '00000000-0000-4000-8000-000000000003';
  manav constant uuid := '00000000-0000-4000-8000-000000000004';
  setup_at constant timestamptz := '2026-12-07 06:30-07';
  uploaded_at constant timestamptz := '2026-12-07 09:00-07';
  jpeg constant text := '/9j/2Q==';
  kitchen_id uuid;
  trash_id uuid;
  proof_id uuid := gen_random_uuid();
  result jsonb;
begin
  perform set_config('request.jwt.claim.sub', drashya::text, true);
  begin
    perform household.start('00000000-0000-4000-8000-000000000101', shubh, setup_at);
    raise exception 'member without admin access unexpectedly initialized a chore';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', dhaivat::text, true);
  result := household.start('00000000-0000-4000-8000-000000000101', shubh, setup_at);
  kitchen_id := (result ->> 'id')::uuid;
  assert (result ->> 'first_reminder_at')::timestamptz = '2026-12-07 07:00-07', 'first Kitchen reminder follows its own owner preference';
  assert (household.start('00000000-0000-4000-8000-000000000101', shubh, setup_at) ->> 'id')::uuid = kitchen_id,
    'setup retry with the same first assignee returns the original assignment';
  begin
    perform household.start('00000000-0000-4000-8000-000000000101', dhaivat, setup_at);
    raise exception 'a different first assignee unexpectedly replaced an initialized chore';
  exception when sqlstate 'PT409' then null;
  end;

  perform public.chore_save_preferences('00000000-0000-4000-8000-000000000102', time '10:15', null, false);
  result := household.start('00000000-0000-4000-8000-000000000102', dhaivat, setup_at);
  trash_id := (result ->> 'id')::uuid;
  assert (result ->> 'first_reminder_at')::timestamptz = '2026-12-10 10:15-07', 'first Trash reminder starts three local dates after setup';
  assert (select count(*) from household.assignments where completed_at is null) = 2,
    'both independent chore turns are active';
  assert (result -> 'actions' ->> 'can_mark_done')::boolean, 'Trash assignee can finish before the first reminder';

  begin
    perform household.submit_photo(kitchen_id, dhaivat, proof_id, jpeg, uploaded_at);
    raise exception 'non-assignee unexpectedly uploaded proof';
  exception when insufficient_privilege then null;
  end;

  result := household.submit_photo(kitchen_id, shubh, proof_id, jpeg, uploaded_at);
  assert result ->> 'status' = 'awaiting_approval' and (result -> 'proof' ->> 'id')::uuid = proof_id,
    'Kitchen submission pauses the assignment pending peer approval';
  assert (result -> 'proof' ->> 'expires_at')::timestamptz = '2026-12-14 09:00-07', 'photo expires seven days from upload';
  assert (result ->> 'photo_remaining_ms')::bigint = 604800000, 'photo lifetime is relative to the server read time';
  assert (select array_agg(recipient_id order by recipient_id) from household.review_requests where review_requests.proof_id = (result -> 'proof' ->> 'id')::uuid)
    = array[dhaivat, drashya, manav], 'each other roommate has exactly one review request';
  assert (select bool_and(due_at = uploaded_at) from household.review_requests), 'reviews are due at upload';
  assert household.submit_photo(kitchen_id, shubh, proof_id, jpeg, uploaded_at + interval '1 minute') -> 'proof' = result -> 'proof',
    'upload retry reuses the attempt and expiry';
  assert (select count(*) from household.review_requests) = 3, 'retry does not send new review requests';
  begin
    perform household.submit_photo(kitchen_id, shubh, gen_random_uuid(), jpeg, uploaded_at + interval '1 minute');
    raise exception 'a pending proof was unexpectedly replaced';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    perform household.vote(proof_id, shubh, 'approve', uploaded_at + interval '1 minute');
    raise exception 'assignee unexpectedly voted on their own submission';
  exception when insufficient_privilege then null;
  end;

  result := household.vote(proof_id, manav, 'reject', '2026-12-07 09:05-07');
  assert result -> 'proof' ->> 'viewer_vote' = 'reject', 'assignment identifies the viewer vote';
  result := household.vote(proof_id, dhaivat, 'approve', '2026-12-07 09:06-07');
  assert result ->> 'status' = 'awaiting_approval', 'one rejection and one approval leave the third voter eligible';
  assert (result -> 'proof' ->> 'approvals')::int = 1 and (result -> 'proof' ->> 'rejections')::int = 1, 'votes are counted independently';
  begin
    perform household.vote(proof_id, dhaivat, 'reject', '2026-12-07 09:07-07');
    raise exception 'a peer unexpectedly changed their vote';
  exception when sqlstate 'PT409' then null;
  end;

  result := household.vote(proof_id, drashya, 'approve', '2026-12-08 06:59-07');
  assert result ->> 'status' = 'complete' and (result ->> 'completed_at')::timestamptz = '2026-12-08 06:59-07', 'second approval completes the original turn';
  assert household.vote(proof_id, drashya, 'approve', '2026-12-08 07:01-07') - 'photo_remaining_ms' = result - 'photo_remaining_ms',
    'retrying the deciding vote returns the same completion';
  assert (select count(*) from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101') = 2, 'only one successor is recorded';
  assert (select row(assignee, day, first_reminder_at) = row(manav, date '2026-12-08', timestamptz '2026-12-08 07:00-07')
          from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101' and completed_at is null),
    '06:59 approval on Tuesday opens Tuesday and sends at 07:00 Phoenix';

  perform set_config('request.jwt.claim.sub', drashya::text, true);
  perform public.chore_save_preferences('00000000-0000-4000-8000-000000000102', time '08:45', null, false);
  begin
    perform household.finish(trash_id, drashya, '2026-12-07 23:59-07');
    raise exception 'non-assignee unexpectedly finished Trash';
  exception when insufficient_privilege then null;
  end;
  result := household.finish(trash_id, dhaivat, '2026-12-07 23:59-07');
  assert result ->> 'status' = 'complete' and not (result ->> 'had_photo')::boolean, 'Done completes without a photo';
  assert household.finish(trash_id, dhaivat, '2026-12-08 00:01-07') = result, 'Done retry leaves the original completion';
  assert (select count(*) from household.assignments where chore_id = '00000000-0000-4000-8000-000000000102') = 2, 'Trash retry does not create another successor';
  assert (select row(assignee, day, opens_at, first_reminder_at) =
           row(drashya, date '2026-12-10', timestamptz '2026-12-07 23:59-07', timestamptz '2026-12-10 08:45-07')
          from household.assignments where chore_id = '00000000-0000-4000-8000-000000000102' and completed_at is null),
    'Monday 23:59 Phoenix opens the Trash successor immediately with a Thursday reminder at their chosen time';

  select id into trash_id from household.assignments where chore_id = '00000000-0000-4000-8000-000000000102' and completed_at is null;
  result := household.submit_photo(trash_id, drashya, gen_random_uuid(), jpeg, '2026-12-08 07:00-07');
  assert result ->> 'status' = 'awaiting_approval' and (result ->> 'had_photo')::boolean;
  assert (select count(*) from household.review_requests) = 6, 'Trash photos also create review requests';
  result := household.vote((result->'proof'->>'id')::uuid, dhaivat, 'approve', '2026-12-08 07:01-07');
  assert result->>'status' = 'complete';
  assert (select first_reminder_at from household.assignments where chore_id = '00000000-0000-4000-8000-000000000102' and completed_at is null)
    = '2026-12-11 07:00-07', 'Trash photo successor uses the actual completion date';
end;
$$;

-- Independent fixture for the late-approval boundary and Monday-to-Friday rotation.
do $$
declare
  dhaivat constant uuid := '00000000-0000-4000-8000-000000000001';
  drashya constant uuid := '00000000-0000-4000-8000-000000000002';
  shubh constant uuid := '00000000-0000-4000-8000-000000000003';
  manav constant uuid := '00000000-0000-4000-8000-000000000004';
  jpeg constant text := '/9j/2Q==';
  day_at timestamptz := '2026-12-07 08:00-07';
  turn household.assignments;
  proof_id uuid;
  peer_id uuid;
begin
  delete from household.review_requests;
  delete from household.proof_votes;
  delete from household.proofs;
  delete from household.assignments;
  perform set_config('request.jwt.claim.sub', shubh::text, true);
  perform household.start('00000000-0000-4000-8000-000000000101', shubh, '2026-12-07 06:30-07');
  for index in 1..4 loop
    select * into turn from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101' and completed_at is null;
    proof_id := gen_random_uuid();
    perform household.submit_photo(turn.id, turn.assignee, proof_id, jpeg, day_at);
    for peer_id in select user_id from household.members where user_id <> turn.assignee order by position limit 2 loop
      perform household.vote(proof_id, peer_id, 'approve', day_at + interval '1 minute');
    end loop;
    day_at := day_at + interval '24 hours';
  end loop;
  assert (select row(assignee, day, first_reminder_at) = row(shubh, date '2026-12-11', timestamptz '2026-12-11 07:00-07')
          from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101' and completed_at is null),
    'one on-time turn per day returns Monday''s cleaner on Friday at their preferred time';

  delete from household.review_requests;
  delete from household.proof_votes;
  delete from household.proofs;
  delete from household.assignments;
  perform household.start('00000000-0000-4000-8000-000000000101', shubh, '2026-12-07 06:30-07');
  select * into turn from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101' and completed_at is null;
  proof_id := gen_random_uuid();
  perform household.submit_photo(turn.id, shubh, proof_id, jpeg, '2026-12-07 08:00-07');
  perform household.vote(proof_id, dhaivat, 'approve', '2026-12-08 07:00-07');
  perform household.vote(proof_id, drashya, 'approve', '2026-12-08 07:01-07');
  assert (select row(assignee, day, opens_at, first_reminder_at) =
           row(manav, date '2026-12-08', timestamptz '2026-12-08 07:01-07', timestamptz '2026-12-09 07:00-07')
          from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101' and completed_at is null),
    '07:01 approval opens Tuesday but shifts the reminder to Wednesday at 07:00 Phoenix';
end;
$$;

do $$
declare
  dhaivat constant uuid := '00000000-0000-4000-8000-000000000001';
  drashya constant uuid := '00000000-0000-4000-8000-000000000002';
  shubh constant uuid := '00000000-0000-4000-8000-000000000003';
  manav constant uuid := '00000000-0000-4000-8000-000000000004';
  jpeg constant text := '/9j/2Q==';
  first_proof uuid := gen_random_uuid();
  second_proof uuid := gen_random_uuid();
  third_proof uuid := gen_random_uuid();
  kitchen_id uuid;
  trash_id uuid;
  turn household.assignments;
  result jsonb;
begin
  delete from household.review_requests;
  delete from household.proof_votes;
  delete from household.proofs;
  delete from household.assignments;
  perform set_config('request.jwt.claim.sub', dhaivat::text, true);
  kitchen_id := (household.start('00000000-0000-4000-8000-000000000101', shubh, '2026-12-07 06:30-07') ->> 'id')::uuid;
  trash_id := (household.start('00000000-0000-4000-8000-000000000102', manav, '2026-12-07 06:30-07') ->> 'id')::uuid;
  perform household.submit_photo(kitchen_id, shubh, first_proof, jpeg, '2026-12-07 08:00-07');
  perform household.vote(first_proof, dhaivat, 'reject', '2026-12-07 08:01-07');
  result := household.vote(first_proof, drashya, 'reject', '2026-12-07 08:02-07');
  assert result ->> 'status' = 'needs_photo' and result -> 'proof' ->> 'state' = 'rejected',
    'two rejections reopen the original assignment without changing assignees';
  assert (select count(*) from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101') = 1, 'rejection does not hand off the assignment';

  result := household.submit_photo(kitchen_id, shubh, second_proof, jpeg, '2026-12-07 08:03-07');
  assert result ->> 'id' = kitchen_id::text and result -> 'proof' ->> 'id' = second_proof::text,
    'a new photo is a new proof on the same assignment';
  assert (result -> 'proof' ->> 'rejections')::int = 0, 'the replacement starts with no votes';
  begin
    perform household.vote(first_proof, manav, 'approve', '2026-12-07 08:04-07');
    raise exception 'a replaced proof unexpectedly accepted a vote';
  exception when sqlstate 'PT409' then null;
  end;
  select * into turn from household.assignments where id = kitchen_id;
  assert (household.assignment_json(turn, shubh, '2026-12-14 08:02:59-07') ->> 'photo_remaining_ms')::bigint = 1000,
    'one second of photo access remains just before expiry';
  result := household.assignment_json(turn, shubh, '2026-12-14 08:03-07');
  assert result ->> 'status' = 'needs_photo' and not (result ->> 'photo_available')::boolean
    and (result -> 'actions' ->> 'can_submit_photo')::boolean,
    'at the expiry boundary reads reopen the turn and hide the bytes before cleanup';
  assert (result ->> 'photo_remaining_ms')::bigint = 0, 'expired photos have no remaining lifetime';
  assert household.photo(second_proof, '2026-12-14 08:02:59-07') = jpeg,
    'photo remains accessible immediately before expiry';
  assert household.photo(second_proof, '2026-12-14 08:03-07') is null,
    'photo access stops exactly at expiry';
  begin
    perform household.vote(second_proof, manav, 'approve', '2026-12-14 08:03-07');
    raise exception 'an expired proof unexpectedly accepted a vote';
  exception when sqlstate 'PT409' then null;
  end;

  perform household.purge_photos('2026-12-14 08:03-07');
  assert (select count(*) from household.proofs proof where proof.jpeg is null) = 2, 'purge clears expired bytes';
  assert (select count(*) from household.proof_votes) = 2, 'purge preserves past votes';
  assert (select count(*) from household.review_requests) = 6, 'purge preserves review request identity';

  result := household.submit_photo(kitchen_id, shubh, third_proof, jpeg, '2026-12-14 08:04-07');
  assert result -> 'proof' ->> 'id' = third_proof::text, 'assignee can replace an expired proof on the same turn';
  perform public.chore_save_lineup(array[dhaivat, shubh, drashya, manav], 0);
  assert (select assignee from household.assignments where id = kitchen_id) = shubh, 'lineup save does not move the current Kitchen assignee';
  assert (select assignee from household.assignments where id = trash_id) = manav, 'lineup save does not move the current Trash assignee';
  perform household.vote(third_proof, dhaivat, 'approve', '2026-12-14 08:05-07');
  perform household.vote(third_proof, manav, 'approve', '2026-12-14 08:06-07');
  assert (select assignee from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101' and completed_at is null) = drashya,
    'handoff uses the latest lineup from the current assignee';
  select * into turn from household.assignments where id = kitchen_id;
  perform household.purge_photos('2026-12-21 08:04-07');
  result := household.assignment_json(turn, dhaivat, '2026-12-21 08:04-07');
  assert result ->> 'status' = 'complete' and (result ->> 'had_photo')::boolean
    and not (result ->> 'photo_available')::boolean and result -> 'proof' ->> 'approvals' = '2',
    'a completed turn keeps its proof and review history after its bytes expire';
end;
$$;

-- Public entry points derive the current time and the signed-in viewer.
delete from household.review_requests;
delete from household.proof_votes;
delete from household.proofs;
delete from household.assignments;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';

select (public.chore_start('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000001') ->> 'id') as kitchen_id \gset
select set_config('household_test.kitchen_id', :'kitchen_id', true) \gset
select set_config('household_test.proof_id', gen_random_uuid()::text, true) \gset

do $$
declare
  overview jsonb := public.chore_overview();
  turn jsonb := public.chore_assignment(current_setting('household_test.kitchen_id')::uuid);
begin
  assert overview ->> 'time_zone' = 'America/Phoenix', 'overview returns the household timezone';
  assert overview ->> 'today' = (clock_timestamp() at time zone 'America/Phoenix')::date::text,
    'overview uses the current local date';
  assert overview -> 'member' ->> 'name' = 'Dhaivat' and jsonb_array_length(overview -> 'members') = 4,
    'overview includes the signed-in viewer and full roster';
  assert jsonb_array_length(overview -> 'chores') = 2 and overview -> 'chores' -> 0 ->> 'initialized' = 'true'
    and overview -> 'chores' -> 1 ->> 'initialized' = 'false', 'overview distinguishes setup for both chores';
  assert jsonb_array_length(overview -> 'assignments') = 1
    and jsonb_array_length(overview -> 'today_completions') = 0
    and jsonb_array_length(public.chore_history() -> 'items') = 0,
    'overview exposes active turns separately from Today completions and History';
  assert jsonb_array_length(overview -> 'preferences') = 2, 'overview includes both preferences';
  assert turn ->> 'status' = 'open' and turn -> 'actions' ->> 'can_submit_photo' = 'true',
    'the assignee can upload an open turn';
  begin
    perform public.chore_submit_photo(
      current_setting('household_test.kitchen_id')::uuid, '00000000-0000-4000-8000-000000000001',
      current_setting('household_test.proof_id')::uuid, '/9j/2Q=='
    );
    raise exception 'an app role unexpectedly executed the service-only photo RPC';
  exception when insufficient_privilege then null;
  end;
end;
$$;

set local role service_role;
select public.chore_submit_photo(
  :'kitchen_id', '00000000-0000-4000-8000-000000000001',
  current_setting('household_test.proof_id')::uuid, '/9j/2Q=='
) as pending \gset

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000005';
do $$
begin
  begin
    perform public.chore_overview();
    raise exception 'an outsider unexpectedly read household state';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.chore_assignment(current_setting('household_test.kitchen_id')::uuid);
    raise exception 'an outsider unexpectedly read an assignment';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.chore_photo(current_setting('household_test.proof_id')::uuid);
    raise exception 'an outsider unexpectedly read proof bytes';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.chore_vote(current_setting('household_test.proof_id')::uuid, 'approve');
    raise exception 'an outsider unexpectedly voted';
  exception when insufficient_privilege then null;
  end;
end;
$$;

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
do $$
declare
  proof_id constant uuid := current_setting('household_test.proof_id')::uuid;
  turn jsonb := public.chore_assignment(current_setting('household_test.kitchen_id')::uuid);
begin
  assert (turn -> 'actions' ->> 'can_vote')::boolean, 'a household reviewer can vote';
  assert public.chore_photo(proof_id) = '/9j/2Q==', 'a household reviewer can read an unexpired photo';
  turn := public.chore_vote(proof_id, 'approve');
  assert not (turn -> 'actions' ->> 'can_vote')::boolean and turn -> 'proof' ->> 'viewer_vote' = 'approve',
    'reviewer loses the vote action after voting';
end;
$$;

rollback;
