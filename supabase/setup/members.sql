-- Add the four users in Supabase Authentication first, then replace these email placeholders.
do $$
declare matched integer;
begin
  insert into household.members (user_id, name, position, is_admin)
  select u.id, roster.name, roster.position, roster.is_admin
  from (values
    ('manav@example.invalid',   'Manav',   0, false),
    ('shubh@example.invalid',   'Shubh',   1, true),
    ('drashya@example.invalid', 'Drashya', 2, false),
    ('dhaivat@example.invalid', 'Dhaivat', 3, true)
  ) as roster(email, name, position, is_admin)
  join auth.users u on lower(u.email) = lower(roster.email)
  on conflict (user_id) do update
    set name = excluded.name, position = excluded.position, is_admin = excluded.is_admin;
  get diagnostics matched = row_count;
  if matched <> 4 then
    raise exception 'Add all four users in Authentication and replace the four email placeholders.';
  end if;
end;
$$;

-- If needed, choose the household's IANA time zone before creating the first chore.
-- update household.settings set time_zone = 'America/Phoenix';
