-- Run on a fresh local database as an owner allowed to install dblink and
-- connect through the server's local Unix socket.
begin;
do $$
begin
  if exists (select from household.members) then
    raise exception 'The concurrency test requires an empty household.';
  end if;
end;
$$;
create extension dblink;
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid');
\ir ../setup/members.sql

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
select (public.chore_start('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000003') ->> 'id') as kitchen_id \gset
set local role service_role;
select public.chore_submit_photo(:'kitchen_id', '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000006', '/9j/2Q==') as pending \gset
set local role authenticated;
select public.chore_vote('00000000-0000-4000-8000-000000000006', 'approve') as initial_vote \gset
commit;

begin;
set local plpgsql.check_asserts = on;
do $$
declare
  connection text := format('dbname=%L host=%L port=%L user=%L', current_database(),
    split_part(current_setting('unix_socket_directories'), ',', 1), current_setting('port'), current_user);
  approval constant text := $vote$select public.chore_vote('00000000-0000-4000-8000-000000000006', 'approve')$vote$;
  test_deadline timestamptz := clock_timestamp() + interval '5 seconds';
begin
  perform household.lock_settings();
  perform dblink_connect('second_approval_a', connection || ' application_name=second_approval_a');
  perform dblink_connect('second_approval_b', connection || ' application_name=second_approval_b');
  perform dblink_exec('second_approval_a', $remote$
    set role authenticated; set statement_timeout = '15s';
    set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002'
  $remote$);
  perform dblink_exec('second_approval_b', $remote$
    set role authenticated; set statement_timeout = '15s';
    set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000004'
  $remote$);
  assert dblink_send_query('second_approval_a', approval) = 1, 'Drashya starts the deciding approval';
  assert dblink_send_query('second_approval_b', approval) = 1, 'Manav starts a competing deciding approval';

  loop
    perform pg_stat_clear_snapshot();
    exit when (
      select count(*) from pg_stat_activity
      where datname = current_database() and application_name in ('second_approval_a', 'second_approval_b')
        and wait_event_type = 'Lock'
    ) = 2;
    assert clock_timestamp() < test_deadline, 'both approvals must overlap and wait on the workflow lock';
    perform pg_sleep(0.02);
  end loop;
end;
$$;
commit;

set plpgsql.check_asserts = on;
do $$
declare
  contender text;
  result jsonb;
  successes integer := 0;
  stale_votes integer := 0;
begin
  foreach contender in array array['second_approval_a', 'second_approval_b'] loop
    begin
      select assignment into strict result from dblink_get_result(contender) as response(assignment jsonb);
      assert result ->> 'status' = 'complete' and result -> 'proof' ->> 'approvals' = '2',
        'the first contender commits the second approval and completes the turn';
      successes := successes + 1;
    exception when sqlstate 'PT409' then
      stale_votes := stale_votes + 1;
    end;
    perform dblink_disconnect(contender);
  end loop;
  assert successes = 1 and stale_votes = 1, 'only one of the competing second approvals wins';
  assert (select count(*) from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101') = 2,
    'two simultaneous second approvals create exactly one successor';
  assert (select assignee = '00000000-0000-4000-8000-000000000004'::uuid
          from household.assignments where chore_id = '00000000-0000-4000-8000-000000000101' and completed_at is null),
    'the single successor follows the household lineup';
end;
$$;

begin;
select id as successor_id from household.assignments
where chore_id = '00000000-0000-4000-8000-000000000101' and completed_at is null and assignee = '00000000-0000-4000-8000-000000000004' \gset
delete from household.review_requests where proof_id = '00000000-0000-4000-8000-000000000006';
delete from household.proof_votes where proof_id = '00000000-0000-4000-8000-000000000006';
delete from household.proofs where id = '00000000-0000-4000-8000-000000000006';
delete from household.assignments where id in (:'kitchen_id', :'successor_id');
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
