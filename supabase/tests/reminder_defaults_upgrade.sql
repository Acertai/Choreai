-- Run against an empty disposable Supabase database with Auth already present.
\set ON_ERROR_STOP on
\ir ../migrations/202612070001_choreai_prototype.sql
\ir ../migrations/202612070002_web_push.sql
\ir ../migrations/202612080001_configurable_chores.sql
\ir ../migrations/202612080002_chore_history.sql
\ir ../migrations/202612090001_reminder_controls.sql
\ir ../migrations/202612090002_lineup_save.sql

set plpgsql.check_asserts = on;
set time zone 'America/Phoenix';

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid');
\ir ../setup/members.sql

begin;
update household.chores
set default_reminder_time = time '08:30', revision = 1
where kind = 'trash';
insert into household.chores (title, completion_mode, timing_anchor, delay_days, opening_mode, default_reminder_time)
values ('Custom evening chore', 'done', 'completion_date', 0, 'at_handoff', time '18:30'),
       ('Custom morning chore', 'done', 'completion_date', 0, 'at_handoff', time '09:00');
insert into household.chores (title, completion_mode, timing_anchor, delay_days, opening_mode)
values ('Chore with implicit default', 'done', 'completion_date', 0, 'at_handoff');

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
select household.start(id, '00000000-0000-4000-8000-000000000001', '2026-12-10 06:00-07')
from household.chores where kind in ('kitchen', 'trash');
create temporary table before_default_upgrade as select * from household.assignments;

\ir ../migrations/202612090003_default_first_reminder.sql

do $$
begin
  assert (select default_reminder_time = time '07:00' from household.chores where kind = 'kitchen'),
    'the untouched built-in Kitchen gets the new default';
  assert (select default_reminder_time = time '08:30' and revision = 1 from household.chores where kind = 'trash'),
    'an edited built-in chore keeps its default and revision';
  assert (select default_reminder_time = time '18:30' from household.chores where title = 'Custom evening chore');
  assert (select default_reminder_time = time '09:00' from household.chores where title = 'Custom morning chore'),
    'even a custom chore with the old built-in time retains its setting';
  assert (select default_reminder_time = time '07:00' from household.chores where title = 'Chore with implicit default');
  assert (select default_reminder_time = time '07:00' and first_reminder_at = '2026-12-10 07:00-07'
    from household.assignments where kind = 'kitchen'), 'pending untimed Kitchen uses the new default';
  assert (select turn.opens_at = original.opens_at
    from household.assignments turn join before_default_upgrade original on original.id = turn.id
    where turn.kind = 'kitchen'), 'moving the first reminder leaves the opening day unchanged';
  assert (select to_jsonb(turn) = to_jsonb(original)
    from household.assignments turn join before_default_upgrade original on original.id = turn.id
    where turn.kind = 'trash'), 'the edited chore also keeps its active turn';
end $$;
rollback;

begin;
do $$
declare
  owner constant uuid := '00000000-0000-4000-8000-000000000001';
  kitchen constant uuid := '00000000-0000-4000-8000-000000000101';
  trash constant uuid := '00000000-0000-4000-8000-000000000102';
  finished_id uuid;
  dispatch record;
begin
  perform set_config('request.jwt.claim.sub', owner::text, true);
  perform public.chore_register_device('ExpoPushToken[default-upgrade]');
  perform household.start(kitchen, owner, '2026-12-10 06:00-07');
  select * into strict dispatch from household.claim_deliveries('2026-12-10 09:00-07');
  perform household.prepare_delivery(dispatch.id, dispatch.claim_token, '2026-12-10 09:00-07');
  assert household.record_delivery(dispatch.id, dispatch.claim_token, 'ambiguous', null, 'Test');

  finished_id := (household.start(trash, owner, '2026-12-10 06:00-07')->>'id')::uuid;
  perform household.finish(finished_id, owner, '2026-12-10 10:00-07');
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
  perform public.chore_save_preferences(trash, time '08:45', null, false);
end $$;
create temporary table before_default_upgrade as select * from household.assignments;

\ir ../migrations/202612090003_default_first_reminder.sql

do $$
begin
  assert (select count(*) = 2 and bool_and(to_jsonb(turn) = to_jsonb(original))
    from household.assignments turn join before_default_upgrade original on original.id = turn.id
    where turn.kind = 'kitchen' or turn.completed_at is not null),
    'completed turns and turns with a dispatched reminder retain their snapshots';
  assert (select default_reminder_time = time '07:00' and first_reminder_at = '2026-12-13 08:45-07'
    from household.assignments where kind = 'trash' and completed_at is null),
    'pending turns reflect the new default while preserving the assignee override';
  assert (select preferred_time = time '08:45' from household.preferences
    where member_id = '00000000-0000-4000-8000-000000000002'
      and chore_id = '00000000-0000-4000-8000-000000000102');
end $$;
rollback;
