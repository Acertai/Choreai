create or replace function public.chore_create(p_settings jsonb, p_first_member_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  chore household.chores := household.write_chore(null, p_settings, null);
  first_assignment jsonb;
begin
  first_assignment := household.start(chore.id, p_first_member_id);
  update household.assignments
  set opens_at = assigned_at
  where id = (first_assignment->>'id')::uuid
    and opening_mode = 'on_reminder_day' and opens_at > assigned_at;
  return household.chore_json(chore);
end;
$$;
