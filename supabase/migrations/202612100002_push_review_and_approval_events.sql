create table household.approval_push_configuration (
  singleton boolean primary key default true check (singleton),
  enabled_at timestamptz not null default statement_timestamp()
);
insert into household.approval_push_configuration default values;
create index proof_votes_approval_dispatch on household.proof_votes (voted_at)
  where decision = 'approve';

alter table household.delivery_targets
  drop constraint delivery_targets_proof_id_recipient_id_fkey,
  drop constraint delivery_targets_assignment_id_proof_id_recipient_id_token_key,
  add column approval_voter_id uuid,
  add column review_recipient_id uuid generated always as (
    case when approval_voter_id is null then recipient_id end
  ) stored,
  add check (approval_voter_id is null or proof_id is not null),
  add foreign key (proof_id, review_recipient_id) references household.review_requests,
  add foreign key (proof_id, approval_voter_id) references household.proof_votes,
  add unique nulls not distinct (assignment_id, proof_id, recipient_id, token, approval_voter_id);

drop function household.due_delivery_targets(timestamptz);
create or replace function household.due_delivery_targets(p_at timestamptz)
returns table (
  target_id uuid, assignment_id uuid, proof_id uuid, recipient_id uuid, token text,
  registration_id uuid, kind text, due_at timestamptz, approval_voter_id uuid
)
language sql stable set search_path = '' as $$
  with active as (
    select turn.*, proof.id as pending_proof
    from household.assignments turn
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
    where vote.decision = 'approve' and target.last_dispatched_at is null
      and vote.voted_at >= (select enabled_at from household.approval_push_configuration)
      and vote.voted_at > p_at - interval '1 day'
  )
  select intent.target_id, intent.assignment_id, intent.proof_id, intent.recipient_id, intent.token,
    intent.registration_id, intent.kind, intent.due_at, intent.approval_voter_id
  from intents intent where intent.due_at <= p_at;
$$;

revoke all on function household.due_delivery_targets(timestamptz) from public, anon, authenticated, service_role;

create or replace function household.claim_deliveries(p_at timestamptz default null)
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
        insert into household.delivery_targets (assignment_id, proof_id, recipient_id, token, approval_voter_id)
        values (candidate.assignment_id, candidate.proof_id, candidate.recipient_id, candidate.token, candidate.approval_voter_id)
        returning delivery_targets.id into intent_id;
      end if;
      insert into household.deliveries (target_id, claimed_at) values (intent_id, p_at)
      returning deliveries.id, deliveries.claim_token into id, claim_token;
    end if;
    return next;
  end loop;
end;
$$;

create function household.wake_notification_worker()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  project_url text;
  cron_secret text;
begin
  if tg_table_name = 'proof_votes' then
    if not exists (select from new_events where decision = 'approve') then return null; end if;
  elsif not exists (select from new_events) then
    return null;
  end if;
  if to_regclass('vault.decrypted_secrets') is null or to_regnamespace('net') is null then
    return null;
  end if;
  select decrypted_secret into project_url from vault.decrypted_secrets where name = 'chore_project_url';
  select decrypted_secret into cron_secret from vault.decrypted_secrets where name = 'chore_cron_secret';
  if project_url is not null and cron_secret is not null then
    perform net.http_post(
      url := project_url || '/functions/v1/send-reminders',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-chore-cron-secret', cron_secret),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000
    );
  end if;
  return null;
exception when others then
  -- The five-minute worker can still pick up events if the wake-up fails.
  raise warning 'Could not wake the notification worker (%).', sqlstate;
  return null;
end;
$$;

revoke all on function household.wake_notification_worker() from public, anon, authenticated, service_role;
create trigger wake_on_review_request after insert on household.review_requests
  referencing new table as new_events for each statement execute function household.wake_notification_worker();
create trigger wake_on_approval after insert on household.proof_votes
  referencing new table as new_events for each statement execute function household.wake_notification_worker();
