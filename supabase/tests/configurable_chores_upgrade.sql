\set ON_ERROR_STOP on
\ir ../migrations/202612070001_choreai_prototype.sql
\ir ../migrations/202612070002_web_push.sql

set plpgsql.check_asserts = on;
set time zone 'America/Phoenix';

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid');
-- Seed the old table shape before exercising the forward migration.
insert into household.members (user_id, name, position, is_admin) values
  ('00000000-0000-4000-8000-000000000001', 'Dhaivat', 0, true),
  ('00000000-0000-4000-8000-000000000002', 'Drashya', 1, false),
  ('00000000-0000-4000-8000-000000000003', 'Shubh', 2, true),
  ('00000000-0000-4000-8000-000000000004', 'Manav', 3, false);

create temporary table upgrade_fixture (
  pending_assignment uuid,
  pending_proof uuid,
  completed_kitchen uuid,
  active_trash uuid,
  review_delivery uuid
);

do $$
declare
  dhaivat constant uuid := '00000000-0000-4000-8000-000000000001';
  drashya constant uuid := '00000000-0000-4000-8000-000000000002';
  shubh constant uuid := '00000000-0000-4000-8000-000000000003';
  manav constant uuid := '00000000-0000-4000-8000-000000000004';
  first_day constant timestamptz := (current_date - 2 + time '07:00') at time zone 'America/Phoenix';
  first_id uuid;
  pending_id uuid;
  trash_id uuid;
  initial_photo uuid := gen_random_uuid();
  pending_photo uuid := gen_random_uuid();
  claimed record;
  target record;
  review_delivery uuid;
begin
  perform set_config('request.jwt.claim.sub', manav::text, false);
  perform public.chore_save_preferences('kitchen', time '07:45', 30, false);

  perform set_config('request.jwt.claim.sub', shubh::text, false);
  first_id := (household.set_first_assignee('kitchen', shubh, first_day) ->> 'id')::uuid;
  trash_id := (household.set_first_assignee('trash', dhaivat, first_day) ->> 'id')::uuid;
  perform household.finish_trash(trash_id, dhaivat, first_day + interval '30 minutes');
  perform household.submit_photo(first_id, shubh, initial_photo, '/9j/2Q==', first_day + interval '1 hour');
  perform household.vote(initial_photo, dhaivat, 'approve', first_day + interval '1 hour 1 minute');
  perform household.vote(initial_photo, drashya, 'approve', first_day + interval '1 hour 2 minutes');

  select id into strict pending_id from household.assignments where kind = 'kitchen' and completed_at is null;
  perform household.submit_photo(pending_id, manav, pending_photo, '/9j/2Q==', first_day + interval '25 hours');
  perform household.vote(pending_photo, dhaivat, 'approve', first_day + interval '25 hours 1 minute');

  perform set_config('request.jwt.claim.sub', drashya::text, false);
  perform public.chore_register_device('ExpoPushToken[upgrade-review]');
  select * into strict claimed from household.claim_deliveries(first_day + interval '25 hours 2 minutes');
  select * into strict target from household.prepare_delivery(claimed.id, claimed.claim_token, first_day + interval '25 hours 2 minutes');
  assert target.assignment_id = pending_id and target.kind = 'review';
  assert household.record_delivery(claimed.id, claimed.claim_token, 'accepted', 'upgrade-ticket', null);
  review_delivery := claimed.id;

  select id into strict trash_id from household.assignments where kind = 'trash' and completed_at is null;
  insert into upgrade_fixture values (pending_id, pending_photo, first_id, trash_id, review_delivery);
end;
$$;

create temporary table upgrade_turns as
select id, day, assignee, assigned_at, opens_at, first_reminder_at, completed_at from household.assignments;

create temporary table upgrade_proofs as select * from household.proofs;
create temporary table upgrade_votes as select * from household.proof_votes;
create temporary table upgrade_requests as select * from household.review_requests;
create temporary table upgrade_deliveries as select * from household.deliveries;
create temporary table upgrade_targets as select * from household.delivery_targets;

\if :{?baseline_only}
\else
\ir ../migrations/202612080001_configurable_chores.sql
\endif

do $$
declare
  dhaivat constant uuid := '00000000-0000-4000-8000-000000000001';
  drashya constant uuid := '00000000-0000-4000-8000-000000000002';
  manav constant uuid := '00000000-0000-4000-8000-000000000004';
  expected upgrade_fixture;
  kitchen_id uuid;
begin
  assert to_regprocedure('public.chore_create(jsonb,uuid)') is not null,
    'the migrated database supports creating chores';
  select * into strict expected from upgrade_fixture;
  select id into strict kitchen_id from household.chores where title = 'Kitchen cleanup';

  assert (select count(*) from household.assignments) = (select count(*) from upgrade_turns);
  assert not exists (
    select id, day, assignee, assigned_at, opens_at, first_reminder_at, completed_at
    from upgrade_turns
    except
    select id, day, assignee, assigned_at, opens_at, first_reminder_at, completed_at
    from household.assignments
  ), 'existing open and completed turns retain their IDs and timing';
  assert not exists (select * from upgrade_proofs except select * from household.proofs);
  assert not exists (select * from upgrade_votes except select * from household.proof_votes);
  assert not exists (select * from upgrade_requests except select * from household.review_requests);
  assert not exists (select * from upgrade_deliveries except select * from household.deliveries);
  assert not exists (select * from upgrade_targets except select * from household.delivery_targets);
  assert exists (
    select from household.preferences where member_id = manav and chore_id = kitchen_id
      and preferred_time = time '07:45' and repeat_minutes = 30 and not muted
  ), 'personal reminder preferences are linked to the new chore ID';

  perform set_config('request.jwt.claim.sub', drashya::text, false);
  perform public.chore_vote(expected.pending_proof, 'approve');
  assert (select completed_at is not null from household.assignments where id = expected.pending_assignment);
  assert (select count(*) from household.assignments where chore_id = kitchen_id) = 3;
  assert (select assignee from household.assignments where chore_id = kitchen_id and completed_at is null) = dhaivat,
    'a second approval completes the carried-over turn and hands it off once';
  assert (select count(*) from household.proof_votes where proof_id = expected.pending_proof) = 2;
  assert exists (select from household.assignments where id = expected.active_trash and completed_at is null);
end;
$$;
