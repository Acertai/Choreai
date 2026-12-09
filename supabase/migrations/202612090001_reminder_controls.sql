-- Bring legacy minute-based repeats into the supported hourly range.
alter table household.preferences drop constraint preferences_repeat_minutes_check;
update household.preferences set repeat_minutes = 60 where repeat_minutes < 60;
alter table household.preferences
  add constraint preferences_repeat_minutes_check check (
    repeat_minutes between 60 and 720 and repeat_minutes % 60 = 0
  );

alter table household.chores alter column default_reminder_time set default '07:00';

-- Change untouched built-in defaults while preserving explicit member preferences and edited chores.
with changed_defaults as (
  update household.chores
  set default_reminder_time = '07:00', revision = revision + 1
  where kind in ('kitchen', 'trash') and revision = 0 and default_reminder_time = time '09:00'
  returning id
)
update household.assignments turn
set default_reminder_time = time '07:00',
  first_reminder_at = household.reminder_at(turn.earliest_reminder_day, coalesce(
    (select pref.preferred_time from household.preferences pref
      where pref.chore_id = turn.chore_id and pref.member_id = turn.assignee), time '07:00'),
    greatest(turn.assigned_at, turn.opens_at), settings.time_zone)
from changed_defaults chore cross join household.settings settings
where turn.chore_id = chore.id
  and turn.default_reminder_time = time '09:00' and turn.completed_at is null
  and turn.opening_mode <> 'at_reminder_time'
  and not exists (select from household.delivery_targets target
    where target.assignment_id = turn.id and target.proof_id is null and target.last_dispatched_at is not null);

create or replace function household.due_delivery_targets(p_at timestamptz)
returns table (
  target_id uuid, assignment_id uuid, proof_id uuid, recipient_id uuid, token text,
  registration_id uuid, kind text, due_at timestamptz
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
        when pref.repeat_minutes is not null then
          date_bin(make_interval(mins => pref.repeat_minutes),
            greatest(turn.first_reminder_at, target.last_dispatched_at), turn.first_reminder_at)
          + make_interval(mins => pref.repeat_minutes)
      end as due_at, target.id as target_id
    from active turn
    cross join household.settings settings
    join household.devices device on device.member_id = turn.assignee
    left join household.preferences pref on pref.member_id = turn.assignee and pref.chore_id = turn.chore_id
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
