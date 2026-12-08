create schema household;
revoke all on schema household from public, anon, authenticated, service_role;

create table household.settings (
  singleton boolean primary key default true check (singleton),
  time_zone text not null default 'America/Phoenix',
  lineup_revision integer not null default 0 check (lineup_revision >= 0)
);
insert into household.settings default values;

create table household.members (
  user_id uuid primary key references auth.users (id) on delete restrict,
  name text not null unique,
  position smallint not null check (position between 0 and 3),
  is_admin boolean not null default false,
  unique (position) deferrable initially immediate
);

create table household.chores (
  kind text primary key check (kind in ('kitchen', 'trash')),
  title text not null
);
insert into household.chores (kind, title) values ('kitchen', 'Kitchen cleanup'), ('trash', 'Trash');

create table household.preferences (
  member_id uuid not null references household.members on delete cascade,
  kind text not null references household.chores,
  preferred_time time not null default '09:00' check (preferred_time < time '24:00'),
  repeat_minutes integer check (repeat_minutes in (5, 15, 30, 60, 120, 240)),
  muted boolean not null default false,
  primary key (member_id, kind)
);

create table household.assignments (
  id uuid primary key default gen_random_uuid(),
  kind text not null references household.chores,
  day date not null,
  assignee uuid not null references household.members,
  assigned_at timestamptz not null,
  opens_at timestamptz not null,
  first_reminder_at timestamptz not null,
  completed_at timestamptz,
  check (first_reminder_at >= greatest(assigned_at, opens_at)),
  check (completed_at >= greatest(assigned_at, opens_at))
);
create unique index assignments_active_kind on household.assignments (kind) where completed_at is null;
create unique index assignments_kitchen_day on household.assignments (day) where kind = 'kitchen';

create table household.devices (
  token text primary key check (token ~ '^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]{1,128}\]$'),
  member_id uuid not null references household.members on delete cascade,
  updated_at timestamptz not null default now()
);

create function household.local_today()
returns date language sql stable set search_path = '' as $$
  select (now() at time zone time_zone)::date from household.settings;
$$;

-- Configuration and handoff transactions lock this row before touching assignments.
create function household.lock_settings()
returns household.settings language sql volatile set search_path = '' as $$
  select * from household.settings for update;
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

create function household.roster_json()
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', user_id, 'name', name, 'position', position, 'is_admin', is_admin
  ) order by position), '[]'::jsonb)
  from household.members;
$$;

create function public.chore_save_lineup(p_member_ids uuid[], p_expected_revision int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  settings household.settings;
  roster_size integer;
  revised integer;
begin
  perform household.require_admin();
  settings := household.lock_settings();
  if p_expected_revision is distinct from settings.lineup_revision then
    raise exception 'The lineup changed. Refresh it before saving again.' using errcode = 'PT409';
  end if;

  select count(*) into roster_size from household.members;
  if array_ndims(p_member_ids) is distinct from 1
     or cardinality(p_member_ids) <> roster_size
     or (select count(distinct user_id) from household.members where user_id = any(p_member_ids)) <> roster_size then
    raise exception 'Include each household member exactly once.' using errcode = '22023';
  end if;

  update household.members as member set position = lineup.ordinal - 1
  from unnest(p_member_ids) with ordinality as lineup(member_id, ordinal)
  where member.user_id = lineup.member_id;

  update household.settings set lineup_revision = lineup_revision + 1 returning lineup_revision into revised;
  return jsonb_build_object('members', household.roster_json(), 'lineup_revision', revised);
end;
$$;

create function public.chore_save_preferences(
  p_kind text, p_preferred_time time, p_repeat_minutes int, p_muted boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  member household.members := household.current_member();
  saved household.preferences;
begin
  perform household.lock_settings();
  if not exists (select from household.chores where kind = p_kind) then
    raise exception 'Choose Kitchen or Trash.' using errcode = '22023';
  end if;

  insert into household.preferences (member_id, kind, preferred_time, repeat_minutes, muted)
  values (member.user_id, p_kind, p_preferred_time, p_repeat_minutes, p_muted)
  on conflict (member_id, kind) do update
    set preferred_time = excluded.preferred_time, repeat_minutes = excluded.repeat_minutes, muted = excluded.muted
  returning * into saved;

  return to_jsonb(saved) - 'member_id';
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

revoke execute on all functions in schema household from public, anon, authenticated, service_role;
revoke execute on function
  public.chore_save_lineup(uuid[], int), public.chore_save_preferences(text, time, int, boolean),
  public.chore_register_device(text), public.chore_unregister_device(text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.chore_save_lineup(uuid[], int), public.chore_save_preferences(text, time, int, boolean),
  public.chore_register_device(text), public.chore_unregister_device(text)
  to authenticated;
