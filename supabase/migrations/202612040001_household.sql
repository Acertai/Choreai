create schema household;
revoke all on schema household from public;
alter default privileges in schema household revoke execute on functions from public;

create table household.settings (
  singleton boolean primary key default true check (singleton),
  time_zone text not null default 'America/Phoenix'
);
insert into household.settings default values;

create table household.members (
  user_id uuid primary key references auth.users (id) on delete restrict,
  name text not null unique,
  position smallint not null unique check (position between 0 and 3),
  is_admin boolean not null default false
);

create table household.chores (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 80),
  instructions text not null check (char_length(instructions) <= 500),
  starts_on date not null,
  first_reminder time not null,
  rotation_offset smallint not null check (rotation_offset between 0 and 3),
  archived_at timestamptz
);

create table household.assignments (
  id uuid primary key default gen_random_uuid(),
  chore_id uuid not null references household.chores,
  day date not null,
  assignee uuid not null references household.members,
  title text not null,
  instructions text not null,
  first_reminder_at timestamptz not null,
  completed_at timestamptz,
  unique (chore_id, day)
);

create table household.photos (
  assignment_id uuid primary key references household.assignments on delete cascade,
  jpeg bytea not null check (octet_length(jpeg) between 1 and 614400),
  expires_at timestamptz not null
);
create index photos_expires_at on household.photos (expires_at);

create table household.devices (
  token text primary key check (token ~ '^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]{1,128}\]$'),
  member_id uuid not null references household.members on delete cascade,
  updated_at timestamptz not null default now()
);

create table household.deliveries (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references household.assignments on delete cascade,
  token text not null references household.devices on delete cascade,
  slot integer not null check (slot >= 0),
  attempted_at timestamptz not null default now(),
  outcome text not null default 'sending'
    check (outcome in ('sending', 'accepted', 'delivered', 'failed', 'skipped')),
  ticket_id text,
  error_code text,
  unique (assignment_id, token, slot)
);
create index deliveries_receipt_due on household.deliveries (attempted_at) where outcome = 'accepted';

create function household.local_today()
returns date language sql stable set search_path = '' as $$
  select (now() at time zone time_zone)::date from household.settings;
$$;

create function household.current_member()
returns household.members language plpgsql stable set search_path = '' as $$
declare member household.members;
begin
  select * into member from household.members where user_id = auth.uid();
  if not found then
    raise exception 'This account is not a household member.' using errcode = '42501';
  end if;
  return member;
end;
$$;

create function household.require_admin()
returns void language plpgsql stable set search_path = '' as $$
begin
  if not (household.current_member()).is_admin then
    raise exception 'Only a household admin can manage chores.' using errcode = '42501';
  end if;
end;
$$;

create function household.make_assignments()
returns void language sql set search_path = '' as $$
  insert into household.assignments (chore_id, day, assignee, title, instructions, first_reminder_at)
  select c.id, days.at::date, m.user_id, c.title, c.instructions,
    (days.at::date + c.first_reminder) at time zone s.time_zone
  from household.chores c
  cross join household.settings s
  cross join lateral (
    select max(a.day) as last_assigned from household.assignments a where a.chore_id = c.id
  ) previous
  cross join lateral generate_series(
    greatest(c.starts_on, coalesce(previous.last_assigned + 1, c.starts_on))::timestamp,
    household.local_today()::timestamp, interval '1 day'
  ) days(at)
  join household.members m on m.position = mod(days.at::date - c.starts_on + c.rotation_offset, 4)
  where c.archived_at is null
  on conflict (chore_id, day) do nothing;
$$;

create function household.assignment_json(assignment household.assignments)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', assignment.id, 'day', assignment.day, 'title', assignment.title,
    'instructions', assignment.instructions, 'assignee_id', assignment.assignee,
    'assignee_name', m.name, 'first_reminder_at', assignment.first_reminder_at,
    'completed_at', assignment.completed_at,
    'photo_available', coalesce(p.expires_at > now(), false),
    'photo_expires_at', case when p.expires_at > now() then p.expires_at end
  )
  from household.members m
  left join household.photos p on p.assignment_id = assignment.id
  where m.user_id = assignment.assignee;
$$;

create function public.chore_overview()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  member household.members := household.current_member();
  today date := household.local_today();
begin
  perform household.make_assignments();
  return jsonb_build_object(
    'today', today,
    'time_zone', (select time_zone from household.settings),
    'member', jsonb_build_object('id', member.user_id, 'name', member.name, 'is_admin', member.is_admin),
    'members', (select jsonb_agg(jsonb_build_object('name', m.name, 'position', m.position) order by position) from household.members m),
    'assignments', coalesce((
      select jsonb_agg(household.assignment_json(a) order by a.day desc, a.title)
      from household.assignments a where a.completed_at is null or a.day = today
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(household.assignment_json(a) order by a.completed_at desc)
      from (select * from household.assignments where completed_at is not null
            order by completed_at desc limit 50) a
    ), '[]'::jsonb),
    'chores', coalesce((
      select jsonb_agg(to_jsonb(c) - 'archived_at' order by c.title)
      from household.chores c where c.archived_at is null and member.is_admin
    ), '[]'::jsonb)
  );
end;
$$;

create function public.chore_assignment(p_assignment_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform household.current_member();
  return (select household.assignment_json(a) from household.assignments a where a.id = p_assignment_id);
end;
$$;

create function public.chore_save(
  p_chore_id uuid, p_title text, p_instructions text, p_starts_on date,
  p_first_reminder time, p_rotation_offset smallint
) returns uuid language plpgsql security definer set search_path = '' as $$
declare saved_id uuid;
begin
  perform household.require_admin();
  if p_chore_id is null then
    if p_starts_on < household.local_today() then
      raise exception 'Choose today or a future date for a new chore.';
    end if;
    insert into household.chores (title, instructions, starts_on, first_reminder, rotation_offset)
    values (btrim(p_title), btrim(p_instructions), p_starts_on, p_first_reminder, p_rotation_offset)
    returning id into saved_id;
  else
    update household.chores
    set title = btrim(p_title), instructions = btrim(p_instructions),
        starts_on = p_starts_on, first_reminder = p_first_reminder, rotation_offset = p_rotation_offset
    where id = p_chore_id and archived_at is null
    returning id into saved_id;
    if saved_id is null then raise exception 'This chore schedule is no longer active.'; end if;
  end if;
  perform household.make_assignments();
  return saved_id;
end;
$$;

create function public.chore_archive(p_chore_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform household.require_admin();
  update household.chores set archived_at = now() where id = p_chore_id and archived_at is null;
end;
$$;

create function public.chore_register_device(p_token text)
returns void language plpgsql security definer set search_path = '' as $$
declare member household.members := household.current_member();
begin
  insert into household.devices (token, member_id) values (p_token, member.user_id)
  on conflict (token) do update set member_id = excluded.member_id, updated_at = now();
end;
$$;

create function public.chore_unregister_device(p_token text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform household.current_member();
  delete from household.devices where token = p_token and member_id = auth.uid();
end;
$$;

create function public.chore_photo(p_assignment_id uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
begin
  perform household.current_member();
  return (select encode(jpeg, 'base64') from household.photos
          where assignment_id = p_assignment_id and expires_at > now());
end;
$$;

create function public.chore_complete(p_assignment_id uuid, p_member_id uuid, p_jpeg_base64 text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  assignment household.assignments;
  home_zone text;
  proof_expiry timestamptz;
begin
  select * into assignment from household.assignments
  where id = p_assignment_id and assignee = p_member_id for update;
  if not found then
    raise exception 'Only the assigned household member can submit proof.' using errcode = '42501';
  end if;
  if assignment.completed_at is null then
    select time_zone into home_zone from household.settings;
    proof_expiry := (date_trunc('week', now() at time zone home_zone) + interval '1 week') at time zone home_zone;
    insert into household.photos (assignment_id, jpeg, expires_at)
    values (assignment.id, decode(p_jpeg_base64, 'base64'), proof_expiry);
    update household.assignments set completed_at = now() where id = assignment.id returning * into assignment;
  end if;
  return household.assignment_json(assignment);
end;
$$;

create function public.chore_claim_reminders()
returns table (id uuid) language plpgsql security definer set search_path = '' as $$
begin
  perform household.make_assignments();
  return query
    with due as (
      select a.id as assignment_id, d.token,
        floor(extract(epoch from (now() - a.first_reminder_at)) / 3600)::integer as slot
      from household.assignments a
      join household.devices d on d.member_id = a.assignee
      where a.completed_at is null and a.first_reminder_at <= now()
    )
    insert into household.deliveries as delivery (assignment_id, token, slot)
    select due.assignment_id, due.token, due.slot from due
    where not exists (
      select 1 from household.deliveries prior
      where prior.assignment_id = due.assignment_id and prior.token = due.token and prior.slot = due.slot
    )
    order by due.assignment_id, due.token limit 50
    on conflict (assignment_id, token, slot) do nothing
    returning delivery.id;
end;
$$;

create function public.chore_reminder_target(p_delivery_id uuid)
returns table (assignment_id uuid, title text, token text)
language sql stable security definer set search_path = '' as $$
  select a.id, a.title, d.token
  from household.deliveries d
  join household.assignments a on a.id = d.assignment_id
  join household.devices device on device.token = d.token and device.member_id = a.assignee
  where d.id = p_delivery_id and d.outcome = 'sending' and a.completed_at is null
  and floor(extract(epoch from (now() - a.first_reminder_at)) / 3600)::integer = d.slot;
$$;

create function public.chore_update_delivery(p_delivery_id uuid, p_outcome text, p_ticket_id text, p_error_code text)
returns void language plpgsql security definer set search_path = '' as $$
declare failed_token text;
begin
  update household.deliveries set outcome = p_outcome, ticket_id = p_ticket_id, error_code = p_error_code
  where id = p_delivery_id
  returning token into failed_token;
  if p_error_code = 'DeviceNotRegistered' then
    delete from household.devices device
    where device.token = failed_token
      and device.updated_at <= (select attempted_at from household.deliveries where id = p_delivery_id);
  end if;
end;
$$;

create function public.chore_due_receipts()
returns table (id uuid, ticket_id text, stale boolean)
language sql stable security definer set search_path = '' as $$
  select d.id, d.ticket_id, d.attempted_at < now() - interval '23 hours'
  from household.deliveries d where d.outcome = 'accepted' and d.ticket_id is not null
  and d.attempted_at <= now() - interval '15 minutes'
  order by d.attempted_at limit 300;
$$;

create function public.chore_purge()
returns void language sql security definer set search_path = '' as $$
  delete from household.photos where expires_at <= now();
  delete from household.deliveries where attempted_at < now() - interval '30 days';
$$;

revoke execute on function public.chore_overview(), public.chore_assignment(uuid),
  public.chore_save(uuid, text, text, date, time, smallint), public.chore_archive(uuid),
  public.chore_register_device(text), public.chore_unregister_device(text), public.chore_photo(uuid)
  from public, anon, authenticated;
grant execute on function public.chore_overview(), public.chore_assignment(uuid),
  public.chore_save(uuid, text, text, date, time, smallint), public.chore_archive(uuid),
  public.chore_register_device(text), public.chore_unregister_device(text), public.chore_photo(uuid) to authenticated;

revoke execute on function public.chore_complete(uuid, uuid, text), public.chore_claim_reminders(),
  public.chore_reminder_target(uuid), public.chore_update_delivery(uuid, text, text, text),
  public.chore_due_receipts(), public.chore_purge()
  from public, anon, authenticated;
grant execute on function public.chore_complete(uuid, uuid, text), public.chore_claim_reminders(),
  public.chore_reminder_target(uuid), public.chore_update_delivery(uuid, text, text, text),
  public.chore_due_receipts(), public.chore_purge() to service_role;
