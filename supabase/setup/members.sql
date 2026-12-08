-- Add the four users in Supabase Authentication first, then replace these email placeholders.
do $$
declare
  matched integer;
  distinct_positions integer;
begin
  perform household.lock_settings();

  with roster(email, name, position, is_admin) as (values
    ('dhaivat@example.invalid', 'Dhaivat', 0, true),
    ('drashya@example.invalid', 'Drashya', 1, false),
    ('shubh@example.invalid',   'Shubh',   2, true),
    ('manav@example.invalid',   'Manav',   3, false)
  ), matched_users as (
    select u.id, roster.name, roster.position, roster.is_admin
    from roster join auth.users u on lower(u.email) = lower(roster.email)
  ), inserted as (
    insert into household.members (user_id, name, position, is_admin)
    select id, name, position, is_admin from matched_users
    on conflict (user_id) do nothing
  )
  select count(*), count(distinct position) into matched, distinct_positions from matched_users;

  if matched <> 4 or distinct_positions <> 4 then
    raise exception 'Add all four users in Authentication and replace the four email placeholders.';
  end if;

  insert into household.preferences (member_id, kind, preferred_time)
  select m.user_id, c.kind,
    case when m.name = 'Shubh' and c.kind = 'kitchen' then time '07:00' else time '09:00' end
  from household.members m cross join household.chores c
  on conflict (member_id, kind) do nothing;
end;
$$;
