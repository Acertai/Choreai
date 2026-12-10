alter table household.chores add column archived_at timestamptz;

create function public.chore_archive(p_chore_id uuid, p_expected_revision integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform household.require_admin();
  perform household.lock_settings();
  update household.chores set archived_at = clock_timestamp(), revision = revision + 1
  where id = p_chore_id and archived_at is null and revision = p_expected_revision;
  if not found and not exists (
    select from household.chores where id = p_chore_id and archived_at is not null
  ) then
    raise exception 'The chore changed. Refresh it before deleting.' using errcode = 'PT409';
  end if;
end;
$$;
revoke all on function public.chore_archive(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.chore_archive(uuid, integer) to authenticated;

-- Guard requests from screens that were open when the admin deleted the chore.
create function household.require_live_chore_for_turn_write()
returns trigger language plpgsql set search_path = '' as $$
declare
  chore_id uuid;
begin
  if tg_table_name = 'assignments' then
    chore_id := new.chore_id;
  elsif tg_table_name = 'proofs' then
    select turn.chore_id into chore_id from household.assignments turn where turn.id = new.assignment_id;
  else
    select turn.chore_id into chore_id
    from household.proofs proof join household.assignments turn on turn.id = proof.assignment_id
    where proof.id = new.proof_id;
  end if;
  if exists (select from household.chores chore where chore.id = chore_id and chore.archived_at is not null) then
    raise exception 'This chore was deleted.' using errcode = 'PT404';
  end if;
  return new;
end;
$$;
revoke all on function household.require_live_chore_for_turn_write() from public, anon, authenticated, service_role;
create trigger require_live_chore_for_assignment before insert or update of completed_at on household.assignments
  for each row execute function household.require_live_chore_for_turn_write();
create trigger require_live_chore_for_proof before insert on household.proofs
  for each row execute function household.require_live_chore_for_turn_write();
create trigger require_live_chore_for_vote before insert on household.proof_votes
  for each row execute function household.require_live_chore_for_turn_write();

create or replace function public.chore_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  viewer household.members := household.current_member();
  p_at constant timestamptz := statement_timestamp();
begin
  return (
    select jsonb_build_object(
      'today', calendar.today,
      'time_zone', settings.time_zone,
      'member', jsonb_build_object('id',viewer.user_id,'name',viewer.name,'position',viewer.position,'is_admin',viewer.is_admin),
      'members', household.roster_json(),
      'lineup_revision', settings.lineup_revision,
      'chores', (select coalesce(jsonb_agg(household.chore_json(chore) order by chore.title,chore.id), '[]'::jsonb) from household.chores chore where chore.archived_at is null),
      'assignments', (select coalesce(jsonb_agg(household.assignment_json(turn,viewer.user_id,p_at)
        order by turn.title,turn.id), '[]'::jsonb)
        from household.assignments turn join household.chores active_chore on active_chore.id = turn.chore_id
        where turn.completed_at is null and active_chore.archived_at is null),
      'today_completions', completions.items,
      'today_completed_count', completions.total,
      'preferences', (select coalesce(jsonb_agg(household.preference_json(chore,pref) order by chore.title,chore.id), '[]'::jsonb)
        from household.chores chore
        left join household.preferences pref on pref.chore_id=chore.id and pref.member_id=viewer.user_id
        where chore.archived_at is null)
    )
    from household.settings settings
    cross join lateral (
      select (p_at at time zone settings.time_zone)::date as today
    ) calendar
    cross join lateral (
      select count(*) as total, coalesce(jsonb_agg(household.assignment_json(turn, viewer.user_id, p_at)
        order by turn.completed_at desc, turn.id), '[]'::jsonb) as items
      from household.assignments turn
      where turn.completed_at >= (calendar.today::timestamp at time zone settings.time_zone)
        and turn.completed_at < ((calendar.today+1)::timestamp at time zone settings.time_zone)
    ) completions
  );
end;
$$;

create or replace function public.chore_assignment(p_assignment_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  viewer household.members := household.current_member();
  turn household.assignments;
begin
  select * into turn from household.assignments where id = p_assignment_id;
  if not found then
    raise exception 'Chore turn not found.' using errcode = 'PT404';
  end if;
  if turn.completed_at is null and exists (
    select from household.chores where id = turn.chore_id and archived_at is not null
  ) then
    raise exception 'This chore was deleted.' using errcode = 'PT404';
  end if;
  return household.assignment_json(turn, viewer.user_id, statement_timestamp());
end;
$$;

create or replace function household.due_delivery_targets(p_at timestamptz)
returns table (
  target_id uuid, assignment_id uuid, proof_id uuid, recipient_id uuid, token text,
  registration_id uuid, kind text, due_at timestamptz, approval_voter_id uuid
)
language sql stable set search_path = '' as $$
  with active as (
    select turn.*, proof.id as pending_proof
    from household.assignments turn
    join household.chores chore on chore.id = turn.chore_id and chore.archived_at is null
    left join lateral household.current_proof(turn.id) proof
      on proof.state = 'pending' and proof.expires_at > p_at
    where turn.completed_at is null and greatest(turn.assigned_at, turn.opens_at) <= p_at
  ), intents as (
    select turn.id as assignment_id, null::uuid as proof_id, turn.assignee as recipient_id,
      device.token, device.registration_id, 'reminder'::text as kind,
      case when target.last_dispatched_at is null then household.reminder_at(
        turn.earliest_reminder_day, coalesce(pref.preferred_time, turn.default_reminder_time),
        greatest(turn.assigned_at, turn.opens_at), settings.time_zone)
        when pref.repeat_minutes is not null then target.last_dispatched_at + make_interval(mins => pref.repeat_minutes)
      end as due_at, target.id as target_id, null::uuid as approval_voter_id
    from active turn
    cross join household.settings settings
    join household.devices device on device.member_id = turn.assignee
    left join household.preferences pref on pref.member_id = turn.assignee and pref.chore_id = turn.chore_id
    left join household.delivery_targets target on target.assignment_id = turn.id and target.proof_id is null
      and target.recipient_id = turn.assignee and target.token = device.token
    where turn.pending_proof is null and not coalesce(pref.muted, false)
    union all
    select turn.id, request.proof_id, request.recipient_id, device.token, device.registration_id,
      'review', request.due_at, target.id, null::uuid
    from active turn
    join household.review_requests request on request.proof_id = turn.pending_proof and request.recipient_id <> turn.assignee
    join household.devices device on device.member_id = request.recipient_id
    left join household.delivery_targets target on target.assignment_id = turn.id and target.proof_id = request.proof_id and target.approval_voter_id is null
      and target.recipient_id = request.recipient_id and target.token = device.token
    where target.last_dispatched_at is null
      and not exists (select from household.proof_votes vote where vote.proof_id = request.proof_id and vote.member_id = request.recipient_id)
    union all
    select turn.id, proof.id, turn.assignee, device.token, device.registration_id,
      'approval', vote.voted_at, target.id, vote.member_id
    from household.proof_votes vote
    join household.proofs proof on proof.id = vote.proof_id
    join household.assignments turn on turn.id = proof.assignment_id
    join household.devices device on device.member_id = turn.assignee
    left join household.delivery_targets target on target.assignment_id = turn.id and target.proof_id = proof.id
      and target.approval_voter_id = vote.member_id and target.recipient_id = turn.assignee and target.token = device.token
    where not exists (select from household.chores chore where chore.id = turn.chore_id and chore.archived_at is not null)
      and vote.decision = 'approve' and target.last_dispatched_at is null
      and vote.voted_at >= (select enabled_at from household.approval_push_configuration)
      and vote.voted_at > p_at - interval '1 day'
  )
  select intent.target_id, intent.assignment_id, intent.proof_id, intent.recipient_id, intent.token,
    intent.registration_id, intent.kind, intent.due_at, intent.approval_voter_id
  from intents intent where intent.due_at <= p_at;
$$;

create or replace function public.chore_save_lineup(p_member_ids uuid[], p_expected_revision int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  settings household.settings;
  roster_size integer;
  revised integer;
  saved_at timestamptz;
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

  saved_at := clock_timestamp();
  with upcoming as (
    select turn.id, successor.user_id, turn.opening_mode,
      household.reminder_at(turn.earliest_reminder_day,
        coalesce(pref.preferred_time, turn.default_reminder_time),
        greatest(turn.assigned_at, saved_at, case when turn.opening_mode <> 'at_reminder_time' then turn.opens_at end),
        settings.time_zone) as first_reminder
    from household.assignments turn
    join lateral (
      select previous.assignee from household.assignments previous
      where previous.chore_id = turn.chore_id and previous.completed_at is not null
      order by previous.completed_at desc, previous.id limit 1
    ) previous on true
    join household.members predecessor on predecessor.user_id = previous.assignee
    cross join lateral (
      select candidate.user_id from household.members candidate
      order by candidate.position <= predecessor.position, candidate.position limit 1
    ) successor
    left join household.preferences pref on pref.member_id = successor.user_id and pref.chore_id = turn.chore_id
    join household.chores chore on chore.id = turn.chore_id and chore.archived_at is null
    where turn.completed_at is null and turn.opens_at > saved_at
      and successor.user_id <> turn.assignee
      and not exists (select from household.chore_rotation_members custom where custom.chore_id = turn.chore_id)
  )
  update household.assignments turn
  set assignee = upcoming.user_id, first_reminder_at = upcoming.first_reminder,
    opens_at = case when upcoming.opening_mode = 'at_reminder_time' then upcoming.first_reminder else turn.opens_at end
  from upcoming where upcoming.id = turn.id;

  update household.settings
  set lineup_revision = lineup_revision + 1
  where singleton
  returning lineup_revision into revised;
  return jsonb_build_object('members', household.roster_json(), 'lineup_revision', revised);
end;
$$;
