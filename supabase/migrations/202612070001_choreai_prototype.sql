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
  registration_id uuid not null default gen_random_uuid()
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
  settings household.settings := household.lock_settings();
begin
  if not exists (select from household.chores where kind = p_kind) then
    raise exception 'Choose Kitchen or Trash.' using errcode = '22023';
  end if;

  insert into household.preferences (member_id, kind, preferred_time, repeat_minutes, muted)
  values (member.user_id, p_kind, p_preferred_time, p_repeat_minutes, p_muted)
  on conflict (member_id, kind) do update
    set preferred_time = excluded.preferred_time, repeat_minutes = excluded.repeat_minutes, muted = excluded.muted
  returning * into saved;

  update household.assignments turn
  set first_reminder_at = household.first_reminder(
    turn.kind, turn.day, greatest(turn.assigned_at, turn.opens_at), saved.preferred_time, settings.time_zone
  )
  where turn.assignee = member.user_id and turn.kind = p_kind and turn.completed_at is null
    and not exists (select from household.delivery_targets target where target.assignment_id = turn.id
      and target.proof_id is null and target.last_dispatched_at is not null);
  return to_jsonb(saved) - 'member_id';
end;
$$;

create function public.chore_register_device(p_token text)
returns void language plpgsql security definer set search_path = '' as $$
declare member household.members := household.current_member();
begin
  perform household.lock_settings();
  insert into household.devices (token, member_id) values (p_token, member.user_id)
  on conflict (token) do update set member_id = excluded.member_id, registration_id = excluded.registration_id;
end;
$$;

create function public.chore_unregister_device(p_token text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform household.current_member();
  perform household.lock_settings();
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

create table household.proofs (
  id uuid primary key,
  assignment_id uuid not null references household.assignments,
  attempt integer not null check (attempt > 0),
  state text not null check (state in ('pending', 'approved', 'rejected', 'expired')),
  uploaded_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > uploaded_at),
  jpeg bytea check (octet_length(jpeg) between 4 and 614400),
  unique (assignment_id, attempt)
);
create index proofs_expiring_with_bytes on household.proofs (expires_at) where jpeg is not null;

create table household.proof_votes (
  proof_id uuid not null references household.proofs,
  member_id uuid not null references household.members,
  decision text not null check (decision in ('approve', 'reject')),
  voted_at timestamptz not null,
  primary key (proof_id, member_id)
);

create table household.review_requests (
  proof_id uuid not null references household.proofs,
  recipient_id uuid not null references household.members,
  due_at timestamptz not null,
  primary key (proof_id, recipient_id)
);

create function household.current_proof(p_assignment_id uuid)
returns household.proofs language sql stable set search_path = '' as $$
  select proof.* from household.proofs proof
  where proof.assignment_id = p_assignment_id
  order by proof.attempt desc limit 1;
$$;

create function household.assignment_json(
  p_assignment household.assignments, p_viewer_id uuid, p_at timestamptz
)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  proof household.proofs := household.current_proof(p_assignment.id);
  proof_state text := proof.state;
  photo_available boolean := proof.jpeg is not null and proof.expires_at > p_at;
  approvals integer;
  rejections integer;
  viewer_vote text;
  status text;
  can_act boolean;
begin
  if proof_state = 'pending' and proof.expires_at <= p_at then
    proof_state := 'expired';
  end if;
  status := case
    when p_assignment.completed_at is not null then 'complete'
    when greatest(p_assignment.assigned_at, p_assignment.opens_at) > p_at then 'scheduled'
    when proof_state = 'pending' then 'awaiting_approval'
    when proof_state in ('rejected', 'expired') then 'needs_photo'
    else 'open'
  end;
  can_act := p_assignment.assignee = p_viewer_id and status in ('open', 'needs_photo');

  if proof.id is not null then
    select count(*) filter (where decision = 'approve'), count(*) filter (where decision = 'reject'),
      max(decision) filter (where member_id = p_viewer_id)
    into approvals, rejections, viewer_vote
    from household.proof_votes where proof_id = proof.id;
  end if;

  return jsonb_build_object(
    'id', p_assignment.id,
    'kind', p_assignment.kind,
    'day', p_assignment.day,
    'title', (select title from household.chores where kind = p_assignment.kind),
    'assignee_id', p_assignment.assignee,
    'assignee_name', (select name from household.members where user_id = p_assignment.assignee),
    'status', status,
    'first_reminder_at', p_assignment.first_reminder_at,
    'completed_at', p_assignment.completed_at,
    'had_photo', proof.id is not null,
    'photo_available', photo_available,
    'photo_expires_at', proof.expires_at,
    'photo_remaining_ms', case when photo_available
      then floor(extract(epoch from proof.expires_at - p_at) * 1000)::bigint else 0 end,
    'proof', case when proof.id is not null then jsonb_build_object(
      'id', proof.id,
      'state', proof_state,
      'uploaded_at', proof.uploaded_at,
      'expires_at', proof.expires_at,
      'approvals', approvals,
      'rejections', rejections,
      'viewer_vote', viewer_vote
    ) end,
    'actions', jsonb_build_object(
      'can_submit_photo', can_act,
      'can_vote', status = 'awaiting_approval' and p_assignment.assignee <> p_viewer_id and viewer_vote is null,
      'can_finish_trash', can_act and p_assignment.kind = 'trash'
    )
  );
end;
$$;

create function public.chore_assignment(p_assignment_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  viewer household.members := household.current_member();
  turn household.assignments;
begin
  select * into turn from household.assignments where id = p_assignment_id;
  if not found then
    raise exception 'Chore turn not found.' using errcode = 'PT404';
  end if;
  return household.assignment_json(turn, viewer.user_id, statement_timestamp());
end;
$$;

create function public.chore_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  viewer household.members := household.current_member();
  p_at constant timestamptz := statement_timestamp();
begin
  return (
    select jsonb_build_object(
      'today', (p_at at time zone settings.time_zone)::date,
      'time_zone', settings.time_zone,
      'member', jsonb_build_object('id', viewer.user_id, 'name', viewer.name, 'position', viewer.position, 'is_admin', viewer.is_admin),
      'members', household.roster_json(),
      'lineup_revision', settings.lineup_revision,
      'chores', (
        select jsonb_agg(jsonb_build_object('kind', kind, 'title', title, 'initialized',
          exists (select from household.assignments where assignments.kind = chores.kind)) order by kind)
        from household.chores
      ),
      'assignments', (
        select coalesce(jsonb_agg(household.assignment_json(turn, viewer.user_id, p_at) order by kind), '[]'::jsonb)
        from household.assignments turn where completed_at is null
      ),
      'history', (
        select coalesce(jsonb_agg(household.assignment_json(turn, viewer.user_id, p_at) order by completed_at desc, id), '[]'::jsonb)
        from household.assignments turn where completed_at is not null
      ),
      'preferences', (
        select jsonb_agg(jsonb_build_object(
          'kind', chore.kind,
          'preferred_time', coalesce(pref.preferred_time, time '09:00'),
          'repeat_minutes', pref.repeat_minutes,
          'muted', coalesce(pref.muted, false)
        ) order by chore.kind)
        from household.chores chore
        left join household.preferences pref on pref.kind = chore.kind and pref.member_id = viewer.user_id
      )
    )
    from household.settings settings
  );
end;
$$;

create function household.first_reminder(
  p_kind text, p_day date, p_earliest timestamptz, p_preferred_time time, p_time_zone text
)
returns timestamptz language sql stable set search_path = '' as $$
  select ((
    case when p_kind = 'trash' then p_day + 3
      when (p_day + p_preferred_time) at time zone p_time_zone < p_earliest then p_day + 1
      else p_day
    end
  ) + p_preferred_time) at time zone p_time_zone;
$$;

create function household.start_assignment(
  p_kind text, p_member_id uuid, p_day date, p_at timestamptz, p_time_zone text
)
returns household.assignments language plpgsql volatile set search_path = '' as $$
declare
  turn household.assignments;
  opens_at timestamptz := case when p_kind = 'kitchen' then p_day::timestamp at time zone p_time_zone else p_at end;
  preferred_time time;
begin
  select pref.preferred_time into preferred_time from household.preferences pref
  where pref.member_id = p_member_id and pref.kind = p_kind;

  insert into household.assignments (kind, day, assignee, assigned_at, opens_at, first_reminder_at)
  values (p_kind, p_day, p_member_id, p_at, opens_at,
    household.first_reminder(p_kind, p_day, greatest(p_at, opens_at), coalesce(preferred_time, time '09:00'), p_time_zone))
  returning * into turn;
  return turn;
end;
$$;

-- Caller holds the settings lock. The existing assignment and the successor
-- become visible together with the proof or Trash completion that caused them.
create function household.complete_assignment(
  p_assignment household.assignments, p_at timestamptz, p_time_zone text
)
returns household.assignments language plpgsql volatile set search_path = '' as $$
declare
  turn household.assignments;
  successor uuid;
  successor_day date := (p_at at time zone p_time_zone)::date;
begin
  select candidate.user_id into strict successor
  from household.members candidate
  cross join household.members prior
  where prior.user_id = p_assignment.assignee
  order by (candidate.position <= prior.position), candidate.position limit 1;

  if p_assignment.kind = 'kitchen' then
    successor_day := greatest(successor_day, p_assignment.day + 1);
  end if;

  update household.assignments set completed_at = p_at where id = p_assignment.id returning * into turn;
  perform household.start_assignment(turn.kind, successor, successor_day, p_at, p_time_zone);
  return turn;
end;
$$;

-- Only private transactions accept an explicit time, for fixed-time tests.
-- Public RPCs take the server clock after acquiring the workflow lock.
create function household.set_first_assignee(p_kind text, p_member_id uuid, p_at timestamptz default null)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  settings household.settings;
  turn household.assignments;
begin
  perform household.require_admin();
  settings := household.lock_settings();
  p_at := coalesce(p_at, clock_timestamp());

  if not exists (select from household.chores where kind = p_kind)
     or not exists (select from household.members where user_id = p_member_id) then
    raise exception 'Choose a chore and a household member.' using errcode = '22023';
  end if;

  select * into turn from household.assignments
  where kind = p_kind order by day, assigned_at limit 1;
  if found then
    if turn.assignee <> p_member_id then
      raise exception 'This chore already has a first assignee.' using errcode = 'PT409';
    end if;
  else
    turn := household.start_assignment(p_kind, p_member_id, (p_at at time zone settings.time_zone)::date, p_at, settings.time_zone);
  end if;
  return household.assignment_json(turn, auth.uid(), p_at);
end;
$$;

create function public.chore_set_first_assignee(p_kind text, p_member_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select household.set_first_assignee(p_kind, p_member_id);
$$;

create function household.finish_trash(p_assignment_id uuid, p_member_id uuid, p_at timestamptz default null)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  settings household.settings := household.lock_settings();
  turn household.assignments;
begin
  p_at := coalesce(p_at, clock_timestamp());
  select * into turn from household.assignments where id = p_assignment_id and assignee = p_member_id and kind = 'trash';
  if not found then
    raise exception 'Only the Trash assignee can finish this turn.' using errcode = '42501';
  end if;

  if turn.completed_at is null then
    if greatest(turn.assigned_at, turn.opens_at) > p_at then
      raise exception 'This turn has not opened yet.' using errcode = 'PT409';
    end if;
    turn := household.complete_assignment(turn, p_at, settings.time_zone);
  end if;
  return household.assignment_json(turn, p_member_id, p_at);
end;
$$;

create function public.chore_finish_trash(p_assignment_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select household.finish_trash(p_assignment_id, (household.current_member()).user_id);
$$;

create function household.submit_photo(
  p_assignment_id uuid, p_member_id uuid, p_upload_id uuid, p_jpeg_base64 text, p_at timestamptz default null
)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  settings household.settings := household.lock_settings();
  turn household.assignments;
  proof household.proofs;
  upload_assignment_id uuid;
  photo bytea;
begin
  p_at := coalesce(p_at, clock_timestamp());
  select * into turn from household.assignments where id = p_assignment_id and assignee = p_member_id;
  if not found then
    raise exception 'Only the assigned household member can submit proof.' using errcode = '42501';
  end if;
  if p_upload_id is null then
    raise exception 'Provide an upload ID.' using errcode = '22023';
  end if;

  select assignment_id into upload_assignment_id from household.proofs where id = p_upload_id;
  if found then
    if upload_assignment_id <> turn.id then
      raise exception 'That upload ID is already used.' using errcode = 'PT409';
    end if;
    return household.assignment_json(turn, p_member_id, p_at);
  end if;

  if turn.completed_at is not null or greatest(turn.assigned_at, turn.opens_at) > p_at then
    raise exception 'This turn cannot accept a photo right now.' using errcode = 'PT409';
  end if;
  proof := household.current_proof(turn.id);
  if proof.state = 'pending' then
    if proof.expires_at > p_at then
      raise exception 'This photo is still awaiting approval.' using errcode = 'PT409';
    end if;
    update household.proofs set state = 'expired' where id = proof.id;
  end if;

  if p_jpeg_base64 is null or length(p_jpeg_base64) > 819200 then
    raise exception 'Provide a valid JPEG photo under 600 KB.' using errcode = '22023';
  end if;
  photo := decode(p_jpeg_base64, 'base64');
  if octet_length(photo) not between 4 and 614400 or substring(photo for 2) <> decode('ffd8', 'hex') then
    raise exception 'Provide a valid JPEG photo under 600 KB.' using errcode = '22023';
  end if;

  insert into household.proofs (id, assignment_id, attempt, state, uploaded_at, expires_at, jpeg)
  values (p_upload_id, turn.id, coalesce(proof.attempt, 0) + 1,
    case when turn.kind = 'kitchen' then 'pending' else 'approved' end,
    p_at, p_at + interval '168 hours', photo);

  if turn.kind = 'kitchen' then
    insert into household.review_requests (proof_id, recipient_id, due_at)
    select p_upload_id, user_id, p_at from household.members where user_id <> turn.assignee;
  else
    turn := household.complete_assignment(turn, p_at, settings.time_zone);
  end if;
  return household.assignment_json(turn, p_member_id, p_at);
end;
$$;

create function public.chore_submit_photo(
  p_assignment_id uuid, p_member_id uuid, p_upload_id uuid, p_jpeg_base64 text
)
returns jsonb language sql security definer set search_path = '' as $$
  select household.submit_photo(p_assignment_id, p_member_id, p_upload_id, p_jpeg_base64);
$$;

create function household.vote(p_proof_id uuid, p_member_id uuid, p_decision text, p_at timestamptz default null)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  settings household.settings := household.lock_settings();
  turn household.assignments;
  proof household.proofs;
  prior_decision text;
  votes_for_decision integer;
begin
  p_at := coalesce(p_at, clock_timestamp());
  if p_decision is null or p_decision not in ('approve', 'reject') then
    raise exception 'Choose approve or reject.' using errcode = '22023';
  end if;
  select * into proof from household.proofs where id = p_proof_id;
  if not found then
    raise exception 'This photo is no longer awaiting review.' using errcode = 'PT409';
  end if;
  select * into turn from household.assignments where id = proof.assignment_id;
  if turn.kind <> 'kitchen' or turn.assignee = p_member_id
     or not exists (select from household.members where user_id = p_member_id) then
    raise exception 'Only Kitchen peers can vote on this photo.' using errcode = '42501';
  end if;
  if (household.current_proof(turn.id)).id <> proof.id
     or proof.state = 'expired' or (proof.state = 'pending' and proof.expires_at <= p_at) then
    raise exception 'This photo is no longer awaiting review.' using errcode = 'PT409';
  end if;

  select decision into prior_decision from household.proof_votes where proof_id = proof.id and member_id = p_member_id;
  if found then
    if prior_decision <> p_decision then
      raise exception 'You already voted on this photo.' using errcode = 'PT409';
    end if;
    return household.assignment_json(turn, p_member_id, p_at);
  end if;
  if proof.state <> 'pending' or turn.completed_at is not null or p_at < proof.uploaded_at then
    raise exception 'This photo is no longer awaiting review.' using errcode = 'PT409';
  end if;

  insert into household.proof_votes (proof_id, member_id, decision, voted_at)
  values (proof.id, p_member_id, p_decision, p_at);
  select count(*) into votes_for_decision from household.proof_votes where proof_id = proof.id and decision = p_decision;
  if votes_for_decision = 2 then
    if p_decision = 'approve' then
      update household.proofs set state = 'approved' where id = proof.id;
      turn := household.complete_assignment(turn, p_at, settings.time_zone);
    else
      update household.proofs set state = 'rejected' where id = proof.id;
    end if;
  end if;
  return household.assignment_json(turn, p_member_id, p_at);
end;
$$;

create function public.chore_vote(p_proof_id uuid, p_decision text)
returns jsonb language sql security definer set search_path = '' as $$
  select household.vote(p_proof_id, (household.current_member()).user_id, p_decision);
$$;

create function household.photo(p_proof_id uuid, p_at timestamptz)
returns text language sql stable set search_path = '' as $$
  select replace(encode(jpeg, 'base64'), chr(10), '') from household.proofs where id = p_proof_id and expires_at > p_at;
$$;

create function public.chore_photo(p_proof_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
begin
  perform household.current_member();
  return household.photo(p_proof_id, clock_timestamp());
end;
$$;

-- Keep the per-device dispatch clock after pruning the attempt and receipt history.
create table household.delivery_targets (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references household.assignments,
  proof_id uuid,
  recipient_id uuid not null references household.members,
  token text not null,
  last_dispatched_at timestamptz,
  foreign key (proof_id, recipient_id) references household.review_requests,
  unique nulls not distinct (assignment_id, proof_id, recipient_id, token)
);

create table household.deliveries (
  id uuid primary key default gen_random_uuid(),
  target_id uuid not null references household.delivery_targets,
  claim_token uuid not null default gen_random_uuid(),
  claimed_at timestamptz not null,
  dispatched_at timestamptz,
  registration_id uuid,
  outcome text not null default 'claimed'
    check (outcome in ('claimed', 'skipped', 'dispatching', 'ambiguous', 'accepted', 'failed', 'delivered')),
  ticket_id text,
  error_code text
);
create unique index deliveries_in_flight on household.deliveries (target_id)
  where outcome in ('claimed', 'dispatching');
create index deliveries_pending_receipts on household.deliveries (dispatched_at) where outcome = 'accepted';
create index deliveries_retention on household.deliveries (claimed_at);

-- Claim and prepare use the same live intent. Review alerts have no chore preference filter.
create function household.due_delivery_targets(p_at timestamptz)
returns table (
  target_id uuid, assignment_id uuid, proof_id uuid, recipient_id uuid, token text,
  registration_id uuid, kind text, due_at timestamptz
)
language sql stable set search_path = '' as $$
  with active as (
    select turn.*, proof.id as pending_proof
    from household.assignments turn
    left join lateral household.current_proof(turn.id) proof
      on turn.kind = 'kitchen' and proof.state = 'pending' and proof.expires_at > p_at
    where turn.completed_at is null and greatest(turn.assigned_at, turn.opens_at) <= p_at
  ), intents as (
    select turn.id as assignment_id, null::uuid as proof_id, turn.assignee as recipient_id,
      device.token, device.registration_id, 'reminder'::text as kind,
      case when target.last_dispatched_at is null then household.first_reminder(
        turn.kind, turn.day, greatest(turn.assigned_at, turn.opens_at), coalesce(pref.preferred_time, time '09:00'), settings.time_zone
      )
        when pref.repeat_minutes is not null then target.last_dispatched_at + make_interval(mins => pref.repeat_minutes)
      end as due_at, target.id as target_id
    from active turn
    cross join household.settings settings
    join household.devices device on device.member_id = turn.assignee
    left join household.preferences pref on pref.member_id = turn.assignee and pref.kind = turn.kind
    left join household.delivery_targets target on target.assignment_id = turn.id and target.proof_id is null
      and target.recipient_id = turn.assignee and target.token = device.token
    where turn.pending_proof is null and not coalesce(pref.muted, false)
    union all
    select turn.id, request.proof_id, request.recipient_id, device.token, device.registration_id,
      'review', request.due_at, target.id
    from active turn
    join household.review_requests request on request.proof_id = turn.pending_proof and request.recipient_id <> turn.assignee
    join household.devices device on device.member_id = request.recipient_id
    left join household.delivery_targets target on target.assignment_id = turn.id and target.proof_id = request.proof_id
      and target.recipient_id = request.recipient_id and target.token = device.token
    where target.last_dispatched_at is null
      and not exists (select from household.proof_votes vote where vote.proof_id = request.proof_id and vote.member_id = request.recipient_id)
  )
  select intent.target_id, intent.assignment_id, intent.proof_id, intent.recipient_id, intent.token,
    intent.registration_id, intent.kind, intent.due_at
  from intents intent where intent.due_at <= p_at;
$$;

create function household.claim_deliveries(p_at timestamptz default null)
returns table (id uuid, claim_token uuid)
language plpgsql volatile set search_path = '' as $$
declare
  candidate record;
  intent_id uuid;
begin
  perform household.lock_settings();
  p_at := coalesce(p_at, clock_timestamp());

  -- An abandoned dispatch might have reached Expo. Consume it without replay.
  update household.deliveries
  set outcome = 'ambiguous', error_code = 'DispatchAbandoned'
  where outcome = 'dispatching' and dispatched_at <= p_at - interval '5 minutes';

  for candidate in
    select intent.*, prior.id as delivery_id
    from household.due_delivery_targets(p_at) intent
    left join household.deliveries prior on prior.target_id = intent.target_id
      and prior.outcome in ('claimed', 'dispatching')
    where prior.id is null or (prior.outcome = 'claimed' and prior.claimed_at <= p_at - interval '5 minutes')
    order by intent.due_at, intent.assignment_id, intent.recipient_id, intent.token
    limit 50
  loop
    if candidate.delivery_id is not null then
      update household.deliveries delivery set claim_token = gen_random_uuid(), claimed_at = p_at
      where delivery.id = candidate.delivery_id returning delivery.id, delivery.claim_token into id, claim_token;
    else
      intent_id := candidate.target_id;
      if intent_id is null then
        insert into household.delivery_targets (assignment_id, proof_id, recipient_id, token)
        values (candidate.assignment_id, candidate.proof_id, candidate.recipient_id, candidate.token)
        returning delivery_targets.id into intent_id;
      end if;
      insert into household.deliveries (target_id, claimed_at) values (intent_id, p_at)
      returning deliveries.id, deliveries.claim_token into id, claim_token;
    end if;
    return next;
  end loop;
end;
$$;

create function household.prepare_delivery(p_delivery_id uuid, p_claim_token uuid, p_at timestamptz default null)
returns table (token text, kind text, assignment_id uuid)
language plpgsql volatile set search_path = '' as $$
declare
  intent_id uuid;
  ready record;
begin
  perform household.lock_settings();
  p_at := coalesce(p_at, clock_timestamp());
  select delivery.target_id into intent_id from household.deliveries delivery
  where delivery.id = p_delivery_id and delivery.claim_token = p_claim_token
    and delivery.outcome = 'claimed' and delivery.claimed_at + interval '5 minutes' > p_at;
  if not found then
    return;
  end if;

  select * into ready from household.due_delivery_targets(p_at) target where target.target_id = intent_id;
  if not found then
    update household.deliveries set outcome = 'skipped' where id = p_delivery_id;
    return;
  end if;

  update household.deliveries
  set outcome = 'dispatching', dispatched_at = p_at, registration_id = ready.registration_id
  where id = p_delivery_id;
  update household.delivery_targets set last_dispatched_at = p_at where id = intent_id;
  return query select ready.token, ready.kind, ready.assignment_id;
end;
$$;

create function household.record_delivery(
  p_delivery_id uuid, p_claim_token uuid, p_outcome text, p_ticket_id text, p_error_code text
)
returns boolean language plpgsql volatile set search_path = '' as $$
declare
  recorded household.deliveries;
begin
  perform household.lock_settings();
  update household.deliveries delivery
  set outcome = p_outcome, ticket_id = p_ticket_id, error_code = p_error_code
  where delivery.id = p_delivery_id and delivery.claim_token = p_claim_token
    and (
      (delivery.outcome = 'dispatching' and (
        (p_outcome = 'accepted' and nullif(p_ticket_id, '') is not null)
        or (p_outcome in ('failed', 'ambiguous') and p_ticket_id is null)
      ))
      or (delivery.outcome = 'accepted' and p_outcome in ('failed', 'delivered') and p_ticket_id = delivery.ticket_id)
    )
  returning * into recorded;
  if not found then
    return false;
  end if;
  if p_outcome = 'failed' and p_error_code = 'DeviceNotRegistered' then
    delete from household.devices device using household.delivery_targets intent
    where intent.id = recorded.target_id and device.token = intent.token
      and device.member_id = intent.recipient_id and device.registration_id = recorded.registration_id;
  end if;
  return true;
end;
$$;

create function household.due_receipts(p_at timestamptz)
returns table (id uuid, claim_token uuid, ticket_id text, stale boolean)
language sql stable set search_path = '' as $$
  select delivery.id, delivery.claim_token, delivery.ticket_id, delivery.dispatched_at <= p_at - interval '23 hours'
  from household.deliveries delivery where delivery.outcome = 'accepted'
    and delivery.dispatched_at <= p_at - interval '15 minutes'
  order by delivery.dispatched_at, delivery.id limit 300;
$$;

create function public.chore_claim_deliveries()
returns table (id uuid, claim_token uuid) language sql security definer set search_path = '' as $$
  select * from household.claim_deliveries();
$$;

create function public.chore_prepare_delivery(p_delivery_id uuid, p_claim_token uuid)
returns table (token text, kind text, assignment_id uuid) language sql security definer set search_path = '' as $$
  select * from household.prepare_delivery(p_delivery_id, p_claim_token);
$$;

create function public.chore_record_delivery(
  p_delivery_id uuid, p_claim_token uuid, p_outcome text, p_ticket_id text, p_error_code text
)
returns boolean language sql security definer set search_path = '' as $$
  select household.record_delivery(p_delivery_id, p_claim_token, p_outcome, p_ticket_id, p_error_code);
$$;

create function public.chore_due_receipts()
returns table (id uuid, claim_token uuid, ticket_id text, stale boolean)
language sql stable security definer set search_path = '' as $$
  select * from household.due_receipts(statement_timestamp());
$$;

create function household.prune_deliveries(p_at timestamptz)
returns void language sql volatile set search_path = '' as $$
  delete from household.deliveries where claimed_at < p_at - interval '30 days';
$$;

create function household.purge_photos(p_at timestamptz)
returns void language sql volatile set search_path = '' as $$
  update household.proofs set jpeg = null where expires_at <= p_at and jpeg is not null;
$$;

create function public.chore_purge()
returns void language plpgsql security definer set search_path = '' as $$
declare
  p_at timestamptz;
begin
  perform household.lock_settings();
  p_at := clock_timestamp();
  perform household.purge_photos(p_at);
  perform household.prune_deliveries(p_at);
end;
$$;

revoke execute on all functions in schema household from public, anon, authenticated, service_role;
revoke execute on function
  public.chore_assignment(uuid), public.chore_overview(), public.chore_set_first_assignee(text, uuid),
  public.chore_finish_trash(uuid), public.chore_vote(uuid, text), public.chore_photo(uuid),
  public.chore_submit_photo(uuid, uuid, uuid, text), public.chore_purge(), public.chore_claim_deliveries(),
  public.chore_prepare_delivery(uuid, uuid), public.chore_record_delivery(uuid, uuid, text, text, text), public.chore_due_receipts()
  from public, anon, authenticated, service_role;
grant execute on function
  public.chore_assignment(uuid), public.chore_overview(), public.chore_set_first_assignee(text, uuid),
  public.chore_finish_trash(uuid), public.chore_vote(uuid, text), public.chore_photo(uuid)
  to authenticated;
grant execute on function
  public.chore_submit_photo(uuid, uuid, uuid, text), public.chore_purge(), public.chore_claim_deliveries(),
  public.chore_prepare_delivery(uuid, uuid), public.chore_record_delivery(uuid, uuid, text, text, text), public.chore_due_receipts()
  to service_role;
