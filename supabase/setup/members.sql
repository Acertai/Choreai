-- Add the four users in Supabase Authentication first, then replace these email placeholders.
do $$
declare valid_roster boolean;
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
  ), validation as (
    select count(*) = 4 and count(distinct position) = 4 and count(distinct id) = 4 as valid
    from matched_users
  ), inserted as (
    insert into household.members (user_id, name, position, is_admin)
    select id, name, position, is_admin from matched_users
    where (select valid from validation)
    on conflict (user_id) do nothing
  )
  select valid into valid_roster from validation;

  if not valid_roster then
    raise exception 'Add four distinct users in Authentication and use each email once.';
  end if;

  insert into household.preferences (member_id, kind, preferred_time)
  select m.user_id, c.kind,
    case when m.name = 'Shubh' and c.kind = 'kitchen' then time '07:00' else time '09:00' end
  from household.members m cross join household.chores c
  on conflict (member_id, kind) do nothing;
end;
$$;
