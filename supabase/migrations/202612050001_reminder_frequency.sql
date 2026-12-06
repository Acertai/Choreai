alter table household.chores
  add column reminder_interval_minutes integer not null default 60
    check (reminder_interval_minutes in (5, 15, 30, 60, 120, 240));

create function public.chore_save(
  p_chore_id uuid, p_title text, p_instructions text, p_starts_on date,
  p_first_reminder time, p_rotation_offset smallint, p_reminder_interval_minutes integer
) returns uuid language plpgsql security definer set search_path = '' as $$
declare saved_id uuid;
begin
  saved_id := public.chore_save(
    p_chore_id, p_title, p_instructions, p_starts_on, p_first_reminder, p_rotation_offset
  );
  update household.chores
  set reminder_interval_minutes = p_reminder_interval_minutes
  where id = saved_id;
  return saved_id;
end;
$$;

revoke execute on function public.chore_save(uuid, text, text, date, time, smallint, integer)
  from public, anon, authenticated;
grant execute on function public.chore_save(uuid, text, text, date, time, smallint, integer)
  to authenticated;

create or replace function household.assignment_json(assignment household.assignments)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', assignment.id, 'day', assignment.day, 'title', assignment.title,
    'instructions', assignment.instructions, 'assignee_id', assignment.assignee,
    'assignee_name', m.name, 'first_reminder_at', assignment.first_reminder_at,
    'reminder_interval_minutes', c.reminder_interval_minutes,
    'completed_at', assignment.completed_at,
    'photo_available', coalesce(p.expires_at > now(), false),
    'photo_expires_at', case when p.expires_at > now() then p.expires_at end
  )
  from household.members m
  join household.chores c on c.id = assignment.chore_id
  left join household.photos p on p.assignment_id = assignment.id
  where m.user_id = assignment.assignee;
$$;

create or replace function public.chore_claim_reminders()
returns table (id uuid) language plpgsql security definer set search_path = '' as $$
begin
  perform household.make_assignments();
  return query
    with due as (
      select a.id as assignment_id, d.token, coalesce(previous.slot + 1, 0) as slot,
        coalesce(
          date_trunc('minute', previous.attempted_at) + make_interval(mins => c.reminder_interval_minutes),
          a.first_reminder_at
        ) as due_at
      from household.assignments a
      join household.chores c on c.id = a.chore_id
      join household.devices d on d.member_id = a.assignee
      left join lateral (
        select delivery.slot, delivery.attempted_at
        from household.deliveries delivery
        where delivery.assignment_id = a.id and delivery.token = d.token
        order by delivery.slot desc
        limit 1
      ) previous on true
      where a.completed_at is null and a.superseded_at is null
    )
    insert into household.deliveries as delivery (assignment_id, token, slot)
    select due.assignment_id, due.token, due.slot from due
    where due.due_at <= now()
    order by due.due_at, due.assignment_id, due.token limit 50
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
  join household.chores c on c.id = a.chore_id
  join household.devices device on device.token = d.token and device.member_id = a.assignee
  left join lateral (
    select delivery.attempted_at
    from household.deliveries delivery
    where delivery.assignment_id = a.id and delivery.token = d.token and delivery.slot < d.slot
    order by delivery.slot desc
    limit 1
  ) previous on true
  where d.id = p_delivery_id and d.outcome = 'sending'
    and a.completed_at is null and a.superseded_at is null
    and d.attempted_at > now() - interval '5 minutes'
    and d.attempted_at >= coalesce(
      date_trunc('minute', previous.attempted_at) + make_interval(mins => c.reminder_interval_minutes),
      a.first_reminder_at
    );
$$;
