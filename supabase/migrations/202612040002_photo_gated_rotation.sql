alter table household.assignments
  add column superseded_at timestamptz,
  add constraint assignments_completed_or_superseded
    check (completed_at is null or superseded_at is null);

-- Keep the oldest outstanding turn for each chore and retain the old rows for audit.
with pending as (
  select id, row_number() over (partition by chore_id order by day, id) as turn
  from household.assignments
  where completed_at is null
)
update household.assignments a
set superseded_at = now()
from pending
where a.id = pending.id and pending.turn > 1;

alter table household.assignments drop constraint assignments_chore_id_day_key;

create unique index assignments_one_turn_per_day
  on household.assignments (chore_id, day) where superseded_at is null;

create unique index assignments_one_open_turn
  on household.assignments (chore_id)
  where completed_at is null and superseded_at is null;

create function household.make_assignments(p_chore_id uuid)
returns void language sql set search_path = '' as $$
  with eligible as materialized (
    select c.*, household.local_today() as today
    from household.chores c
    where c.archived_at is null
      and c.starts_on <= household.local_today()
      and (p_chore_id is null or c.id = p_chore_id)
      and not exists (
        select 1 from household.assignments a
        where a.chore_id = c.id and a.superseded_at is null
          and (a.completed_at is null or a.day >= household.local_today())
      )
    order by c.id
    for no key update of c
  )
  insert into household.assignments (chore_id, day, assignee, title, instructions, first_reminder_at)
  select c.id, c.today, m.user_id, c.title, c.instructions,
    greatest((c.today + c.first_reminder) at time zone s.time_zone, now())
  from eligible c
  cross join household.settings s
  left join lateral (
    select assignee.position
    from household.assignments a
    join household.members assignee on assignee.user_id = a.assignee
    where a.chore_id = c.id and a.completed_at is not null
    order by a.completed_at desc, a.day desc, a.id desc
    limit 1
  ) previous on true
  join household.members m on m.position = coalesce(mod(previous.position + 1, 4), c.rotation_offset)
  on conflict do nothing;
$$;

create or replace function household.make_assignments()
returns void language sql set search_path = '' as $$
  select household.make_assignments(null::uuid);
$$;

create or replace function public.chore_overview()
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
      from household.assignments a
      where a.superseded_at is null and (a.completed_at is null or a.day = today)
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(household.assignment_json(a) order by a.completed_at desc)
      from (select * from household.assignments where completed_at is not null
            order by completed_at desc limit 50) a
    ), '[]'::jsonb),
    'chores', coalesce((
      select jsonb_agg(
        to_jsonb(c) - 'archived_at' || jsonb_build_object('rotation_started', exists (
          select 1 from household.assignments a where a.chore_id = c.id and a.superseded_at is null
        ))
        order by c.title
      )
      from household.chores c where c.archived_at is null and member.is_admin
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.chore_assignment(p_assignment_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform household.current_member();
  return (
    select household.assignment_json(a) from household.assignments a
    where a.id = p_assignment_id and a.superseded_at is null
  );
end;
$$;

create or replace function public.chore_save(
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
    update household.chores c
    set title = btrim(p_title), instructions = btrim(p_instructions),
        starts_on = p_starts_on, first_reminder = p_first_reminder,
        rotation_offset = case when exists (
          select 1 from household.assignments a where a.chore_id = c.id and a.superseded_at is null
        ) then c.rotation_offset else p_rotation_offset end
    where c.id = p_chore_id and c.archived_at is null
    returning c.id into saved_id;
    if saved_id is null then raise exception 'This chore schedule is no longer active.'; end if;
  end if;
  perform household.make_assignments(saved_id);
  return saved_id;
end;
$$;

create or replace function public.chore_complete(p_assignment_id uuid, p_member_id uuid, p_jpeg_base64 text)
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
  if assignment.superseded_at is not null then
    raise exception 'This chore turn is no longer active. Refresh your chores.' using errcode = '42501';
  end if;
  if assignment.completed_at is null then
    select time_zone into home_zone from household.settings;
    proof_expiry := (date_trunc('week', now() at time zone home_zone) + interval '1 week') at time zone home_zone;
    insert into household.photos (assignment_id, jpeg, expires_at)
    values (assignment.id, decode(p_jpeg_base64, 'base64'), proof_expiry);
    update household.assignments set completed_at = now() where id = assignment.id returning * into assignment;
    perform household.make_assignments(assignment.chore_id);
  end if;
  return household.assignment_json(assignment);
end;
$$;

create or replace function public.chore_claim_reminders()
returns table (id uuid) language plpgsql security definer set search_path = '' as $$
begin
  perform household.make_assignments();
  return query
    with due as (
      select a.id as assignment_id, d.token,
        floor(extract(epoch from (now() - a.first_reminder_at)) / 3600)::integer as slot
      from household.assignments a
      join household.devices d on d.member_id = a.assignee
      where a.completed_at is null and a.superseded_at is null and a.first_reminder_at <= now()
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

create or replace function public.chore_reminder_target(p_delivery_id uuid)
returns table (assignment_id uuid, title text, token text)
language sql stable security definer set search_path = '' as $$
  select a.id, a.title, d.token
  from household.deliveries d
  join household.assignments a on a.id = d.assignment_id
  join household.devices device on device.token = d.token and device.member_id = a.assignee
  where d.id = p_delivery_id and d.outcome = 'sending' and a.completed_at is null and a.superseded_at is null
  and floor(extract(epoch from (now() - a.first_reminder_at)) / 3600)::integer = d.slot;
$$;
