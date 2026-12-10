begin;
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid');
\ir ../setup/members.sql

do $$
declare
  admin constant uuid := '00000000-0000-4000-8000-000000000001';
  member constant uuid := '00000000-0000-4000-8000-000000000002';
  trash constant uuid := '00000000-0000-4000-8000-000000000102';
  revision integer;
  completed uuid;
  active uuid;
  due timestamptz;
begin
  select chore.revision into strict revision from household.chores chore where chore.id = trash;
  perform set_config('request.jwt.claim.sub', admin::text, true);
  completed := (household.start(trash, admin, now() - interval '4 days')->>'id')::uuid;
  perform household.finish(completed, admin, now() - interval '3 days');
  select id, first_reminder_at into strict active, due
    from household.assignments where chore_id = trash and completed_at is null;
  perform set_config('request.jwt.claim.sub', member::text, true);
  perform public.chore_register_device('ExpoPushToken[ArchiveTest]');
  assert exists (select from household.due_delivery_targets(due) where assignment_id = active);
  begin
    perform public.chore_archive(trash, revision);
    raise exception 'A member deleted a chore';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', admin::text, true);
  perform public.chore_archive(trash, revision);
  perform public.chore_archive(trash, revision);
  assert not exists (select from household.due_delivery_targets(due) where assignment_id = active);
  assert not exists (select from jsonb_array_elements(public.chore_overview()->'chores') c
    where c->>'id' = trash::text);
  assert not exists (select from jsonb_array_elements(public.chore_overview()->'assignments') a
    where a->>'id' = active::text);
  assert exists (select from jsonb_array_elements(public.chore_history()->'items') a
    where a->>'id' = completed::text);
  assert public.chore_assignment(completed)->>'status' = 'complete';

  perform set_config('request.jwt.claim.sub', member::text, true);
  begin
    perform household.finish(active, member, due);
    raise exception 'An archived assignment was completed';
  exception when sqlstate 'PT404' then null;
  end;
end;
$$;
rollback;
