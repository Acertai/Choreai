begin;
set local plpgsql.check_asserts = on;
do $$ begin
  assert to_regprocedure('public.chore_create(jsonb,uuid)') is not null,
    'an admin can configure and start a new chore in one transaction';
end $$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001','dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002','drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003','shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004','manav@example.invalid');
\ir ../setup/members.sql

do $$
declare
  a uuid := '00000000-0000-4000-8000-000000000001';
  b uuid := '00000000-0000-4000-8000-000000000002';
  c uuid := '00000000-0000-4000-8000-000000000003';
  d uuid := '00000000-0000-4000-8000-000000000004';
  settings jsonb := '{"title":"Plants","instructions":"Water pots","checklist":["Soil"],"completion_mode":"done","approvals_required":null,
    "timing_anchor":"completion_date","delay_days":0,"opening_mode":"at_handoff","default_reminder_time":"10:00","rotation_member_ids":null}';
  custom jsonb := settings || jsonb_build_object('rotation_member_ids', array[a, b]);
  chore jsonb;
  result jsonb;
  turn household.assignments;
  successor household.assignments;
  upload uuid;
  peer uuid;
  threshold int;
  invalid jsonb;
begin
  perform set_config('request.jwt.claim.sub', b::text, true);
  begin
    perform public.chore_create(custom, a);
    assert false, 'only an admin creates chores';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', a::text, true);
  for invalid in select value from jsonb_array_elements(jsonb_build_array(
    '{"completion_mode":"photo_with_approval","approvals_required":4}'::jsonb, '{"completion_mode":"photo_with_approval","approvals_required":0}'::jsonb,
    '{"title":" "}'::jsonb, '{"checklist":[42]}'::jsonb, '{"delay_days":-1}'::jsonb, '{"rotation_member_ids":[]}'::jsonb,
    jsonb_build_object('rotation_member_ids', array[a, a]), jsonb_build_object('rotation_member_ids', array[gen_random_uuid()])
  )) loop
    begin
      perform public.chore_create(custom || invalid, a);
      assert false, 'invalid settings saved: ' || invalid;
    exception when invalid_parameter_value then null; end;
  end loop;
  begin
    perform public.chore_create(custom, d);
    assert false, 'first assignee must belong to configured rotation';
  exception when invalid_parameter_value then null; end;
  assert (select count(*) from household.chores) = 2, 'invalid creation rolls back all writes';

  chore := public.chore_create(custom, a);
  assert chore->>'initialized' = 'true' and chore->'rotation_member_ids' = to_jsonb(array[a, b]);
  select * into strict turn from household.assignments where chore_id = (chore->>'id')::uuid;
  result := household.assignment_json(turn, a, clock_timestamp());
  assert result->'actions'->>'can_mark_done' = 'true' and result->'actions'->>'can_submit_photo' = 'true',
    'optional photo allows either action';
  perform set_config('request.jwt.claim.sub', b::text, true);
  begin
    perform public.chore_update(turn.chore_id, custom, 0);
    assert false, 'only an admin edits chores';
  exception when insufficient_privilege then null; end;
  begin
    perform public.chore_finish(turn.id);
    assert false, 'only the current assignee finishes a turn';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub', a::text, true);
  chore := public.chore_update(turn.chore_id, custom || jsonb_build_object('title','Herbs','checklist', array['Basil'],
    'completion_mode','done_or_photo','rotation_member_ids', array[d, c]), 0);
  begin
    perform public.chore_update(turn.chore_id, custom, 0);
    assert false, 'a stale admin edit cannot replace the new settings';
  exception when sqlstate 'PT409' then null; end;
  result := public.chore_finish(turn.id);
  assert result->>'title' = 'Plants' and result->'checklist' = '["Soil"]'::jsonb and result->>'status' = 'complete';
  perform public.chore_finish(turn.id);
  assert (select count(*) from household.assignments where chore_id = turn.chore_id) = 2;
  select * into strict successor from household.assignments where chore_id = turn.chore_id and completed_at is null;
  assert successor.assignee = d and successor.title = 'Herbs', 'when removed, current assignee hands off to the first new participant';
  perform public.chore_update(turn.chore_id, custom || jsonb_build_object('title','Herbs','checklist', array['Basil'],
    'completion_mode','photo_with_approval','approvals_required',1,'rotation_member_ids',array[d,c]),
    (chore->>'revision')::integer);
  begin
    perform household.finish(successor.id, d);
    raise exception 'Mandatory photo must refuse Mark done';
  exception when insufficient_privilege then null; end;
  upload := gen_random_uuid();
  result := household.submit_photo(successor.id, d, upload,'/9j/2Q==');
  assert result->>'status' = 'awaiting_approval';
  assert not (result->'actions'->>'can_mark_done')::boolean;
  perform household.submit_photo(successor.id, d, upload,'/9j/2Q==');
  result := household.vote(upload, c, 'approve');
  assert result->>'status' = 'complete';
  assert (select count(*) from household.assignments where chore_id = turn.chore_id) = 3;
  assert (select assignee = c from household.assignments where chore_id = turn.chore_id and completed_at is null);

  perform public.chore_register_device('ExpoPushToken[MemberA]');
  perform set_config('request.jwt.claim.sub', d::text, true);
  perform public.chore_register_device('ExpoPushToken[MemberD]');
  perform set_config('request.jwt.claim.sub', a::text, true);
  for threshold in 1..3 loop
    chore := public.chore_create(custom || jsonb_build_object('completion_mode','done_or_photo','approvals_required', threshold), a);
    select * into strict turn from household.assignments where chore_id = (chore->>'id')::uuid;
    assert exists (select from household.due_delivery_targets(turn.first_reminder_at) where assignment_id = turn.id and kind = 'reminder');
    perform public.chore_save_preferences(turn.chore_id, null, 60, true);
    assert not exists (select from household.due_delivery_targets(turn.first_reminder_at) where assignment_id = turn.id);
    upload := gen_random_uuid();
    perform household.submit_photo(turn.id, a, upload,'/9j/2Q==');
    begin
      perform household.finish(turn.id, a);
      raise exception 'Mark done cannot bypass approval on an optional photo';
    exception when sqlstate 'PT409' then null; end;
    assert (select count(*) from household.review_requests where proof_id = upload) = 3;
    assert exists (select from household.due_delivery_targets(clock_timestamp()) where assignment_id = turn.id and kind = 'review' and recipient_id = d);
    if threshold = 3 then
      result := household.vote(upload, d,'reject');
      assert result->>'status' = 'needs_photo', 'one rejection makes unanimous approval impossible';
      upload := gen_random_uuid();
      perform household.submit_photo(turn.id, a, upload,'/9j/2Q==');
    end if;
    foreach peer in array array[d, c, b] loop
      result := household.vote(upload, peer,'approve');
      if (result->'proof'->>'approvals')::int = threshold then
        assert result->>'status' = 'complete';
        perform household.vote(upload, peer,'approve');
        exit;
      end if;
      assert result->>'status' = 'awaiting_approval';
    end loop;
    assert (select count(*) from household.assignments where chore_id = turn.chore_id) = 2;
    assert not exists (select from household.due_delivery_targets(clock_timestamp())
      where assignment_id = turn.id and kind in ('reminder', 'review'));
    assert (select count(*) from household.due_delivery_targets(clock_timestamp())
      where assignment_id = turn.id and kind = 'approval' and recipient_id = a) = threshold,
      'each approval, including the final vote, notifies only the uploader once';
  end loop;
end $$;

-- A personal edit may move an unsent reminder but the turn's release stays fixed.
do $$
declare
  a uuid := '00000000-0000-4000-8000-000000000001';
  kitchen uuid := '00000000-0000-4000-8000-000000000101';
  chore jsonb;
  turn household.assignments;
  setup_at timestamptz := '2026-12-07 10:00-07';
begin
  select value into strict chore from jsonb_array_elements(public.chore_overview()->'chores') where value->>'id' = kitchen::text;
  perform public.chore_update(kitchen, chore || '{"opening_mode":"at_reminder_time","default_reminder_time":"11:00"}',
    (chore->>'revision')::integer);
  perform public.chore_save_preferences(kitchen, time '09:00', null, true);
  perform household.start(kitchen, a, setup_at);
  select * into strict turn from household.assignments where chore_id = kitchen;
  assert turn.day = '2026-12-07' and turn.opens_at = '2026-12-08 09:00-07' and turn.first_reminder_at = turn.opens_at;
  assert household.assignment_json(turn, a, turn.opens_at-interval '1 second')->>'status' = 'scheduled';
  assert household.assignment_json(turn, a, turn.opens_at)->>'status' = 'open', 'muting does not change release';
  perform public.chore_save_preferences(kitchen, time '07:00', null, false);
  select * into strict turn from household.assignments where chore_id = kitchen;
  assert turn.opens_at = '2026-12-08 09:00-07' and turn.first_reminder_at >= turn.opens_at;
  assert not exists (select from household.due_delivery_targets(turn.opens_at-interval '1 second') where assignment_id = turn.id);
end $$;
-- A fifth roommate participates in both the live lineup and the independent
-- review pool. Reordering the shared lineup during an open turn takes effect
-- at its next handoff.
insert into auth.users (id, email) values ('00000000-0000-4000-8000-000000000005','fifth@example.invalid');
insert into household.members (user_id, name, position) values ('00000000-0000-4000-8000-000000000005','Fifth', 4);
do $$
declare
  roster uuid[];
  first_member uuid := '00000000-0000-4000-8000-000000000001';
  chore jsonb;
  settings jsonb := '{"title":"Sweeping","instructions":"","checklist":[],"completion_mode":"done",
    "approvals_required":null,"timing_anchor":"scheduled_date","delay_days":0,"opening_mode":"at_handoff",
    "default_reminder_time":"09:00","rotation_member_ids":null}';
  assigned household.assignments;
  expected uuid;
begin
  perform set_config('request.jwt.claim.sub', first_member::text, true);
  chore := public.chore_create(settings, first_member);
  select array_agg(user_id order by position desc) into roster from household.members;
  perform public.chore_save_lineup(roster, 0);
  foreach expected in array array_prepend(first_member, roster) loop
    select * into strict assigned from household.assignments where chore_id = (chore->>'id')::uuid and completed_at is null;
    assert assigned.assignee = expected, 'a five-member shared rotation wraps to its first assignee';
    perform set_config('request.jwt.claim.sub', expected::text, true);
    perform public.chore_finish(assigned.id);
  end loop;
  chore := public.chore_create(settings || '{"completion_mode":"photo_with_approval","approvals_required":4}', first_member);
  assert chore->>'approvals_required' = '4';
end $$;

-- Change a pending proof's chore settings while the turn awaits two reviewers.
-- The proof keeps its two-vote requirement, title, and notification text.
do $$
declare
  a uuid := '00000000-0000-4000-8000-000000000001';
  b uuid := '00000000-0000-4000-8000-000000000002';
  c uuid := '00000000-0000-4000-8000-000000000003';
  d uuid := '00000000-0000-4000-8000-000000000004';
  settings jsonb := '{"title":"Laundry","instructions":"Fold towels","checklist":[],"completion_mode":"photo_with_approval",
    "approvals_required":2,"timing_anchor":"scheduled_date","delay_days":2,"opening_mode":"at_handoff",
    "default_reminder_time":"09:00","rotation_member_ids":null}';
  chore jsonb;
  turn household.assignments;
  proof uuid := gen_random_uuid();
  claimed record;
  delivered record;
  result jsonb;
begin
  perform set_config('request.jwt.claim.sub', a::text, true);
  chore := public.chore_create(settings, a);
  select * into strict turn from household.assignments where chore_id = (chore->>'id')::uuid;
  perform household.submit_photo(turn.id, a, proof,'/9j/2Q==');
  perform public.chore_update(turn.chore_id, settings || '{"title":"Clean towels","approvals_required":1,"delay_days":3}', 0);
  perform public.chore_claim_deliveries();
  select delivery.id, delivery.claim_token into strict claimed
    from household.deliveries delivery join household.delivery_targets target on target.id = delivery.target_id
    where target.assignment_id = turn.id and target.recipient_id = d;
  select * into strict delivered from public.chore_prepare_delivery(claimed.id, claimed.claim_token);
  assert delivered.kind = 'review' and delivered.chore_title = 'Laundry';
  result := household.vote(proof, b,'approve');
  assert result->>'status' = 'awaiting_approval' and result->>'approvals_required' = '2';
  result := household.vote(proof, c,'approve');
  assert result->>'status' = 'complete';
  select * into strict turn from household.assignments where chore_id = (chore->>'id')::uuid and completed_at is null;
  assert turn.title = 'Clean towels' and turn.approvals_required = 1 and turn.day = household.local_today()+3;
end $$;

-- The earliest scheduled day is clamped when handoff is overdue. Future turns
-- then count from that resulting date, even if they finish ahead of it.
do $$
declare
  a uuid := '00000000-0000-4000-8000-000000000001';
  chore household.chores;
  previous household.assignments;
  assigned household.assignments;
begin
  select * into strict chore from household.chores where title = 'Sweeping' and completion_mode = 'done_or_photo';
  update household.chores set delay_days = 2 where id = chore.id returning * into chore;
  delete from household.assignments where chore_id = chore.id;
  previous := household.new_turn(chore, a, null,'2026-12-01 09:00-07','America/Phoenix');
  perform household.finish(previous.id, a,'2026-12-07 10:30-07');
  select * into strict assigned from household.assignments where chore_id = chore.id and completed_at is null;
  assert assigned.day = '2026-12-07' and assigned.opens_at = '2026-12-07 10:30-07' and assigned.first_reminder_at = '2026-12-08 09:00-07';
  perform household.finish(assigned.id, assigned.assignee,'2026-12-07 11:00-07');
  select * into strict assigned from household.assignments where chore_id = chore.id and completed_at is null;
  assert assigned.day = '2026-12-09' and assigned.first_reminder_at = '2026-12-09 09:00-07';
end $$;

-- Validate the delay before committing a configuration whose successor cannot be scheduled.
do $$
declare
  member_id uuid := '00000000-0000-4000-8000-000000000001';
  settings jsonb := '{"title":"Calendar limit","instructions":"","checklist":[],"completion_mode":"done",
    "approvals_required":null,"timing_anchor":"scheduled_date","delay_days":36500,"opening_mode":"at_handoff",
    "default_reminder_time":"09:00","rotation_member_ids":null}';
  chore_id_value uuid;
  turn household.assignments;
  rejected_create boolean;
  rejected_update boolean;
  invalid_delay integer;
begin
  perform set_config('request.jwt.claim.sub', member_id::text, true);
  chore_id_value := (public.chore_create(settings, member_id)->>'id')::uuid;
  foreach invalid_delay in array array[2147483647, 36501] loop
    rejected_create := false;
    rejected_update := false;
    begin
      perform public.chore_create(settings || jsonb_build_object('delay_days', invalid_delay), member_id);
    exception when invalid_parameter_value then rejected_create := true;
    end;
    begin
      perform public.chore_update(chore_id_value, settings || jsonb_build_object('delay_days', invalid_delay), 0);
    exception when invalid_parameter_value then rejected_update := true;
    end;
    assert rejected_create and rejected_update,
      format('invalid delay %s: create rejected=%s, update rejected=%s', invalid_delay, rejected_create, rejected_update);
  end loop;
  assert (select revision = 0 and delay_days = 36500 from household.chores where id = chore_id_value);
  select * into strict turn from household.assignments where chore_id = chore_id_value and completed_at is null;
  perform public.chore_finish(turn.id);
  assert (select day = turn.day + 36500 from household.assignments where chore_id = chore_id_value and completed_at is null),
    'the original valid schedule hands off after rejected edits';
end $$;

do $$
declare rpc text;
begin
  foreach rpc in array array['public.chore_create(jsonb,uuid)','public.chore_update(uuid,jsonb,integer)',
    'public.chore_start(uuid,uuid)','public.chore_finish(uuid)','public.chore_save_preferences(uuid,time,integer,boolean)'] loop
    assert has_function_privilege('authenticated', rpc,'execute');
    assert not has_function_privilege('anon', rpc,'execute');
    assert not has_function_privilege('service_role', rpc,'execute');
  end loop;
  assert not has_function_privilege('authenticated','household.write_chore(uuid,jsonb,integer)','execute');
end $$;
rollback;
