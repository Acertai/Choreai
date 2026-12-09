-- Stable chore identities and per-turn rules. Keep legacy keys on their original rows.
alter table household.members drop constraint members_position_check,
  add check (position >= 0);

alter table household.chores
  add column id uuid default gen_random_uuid(),
  add column revision integer not null default 0 check (revision >= 0),
  add column instructions text not null default '',
  add column checklist text[] not null default '{}',
  add column completion_mode text,
  add column approvals_required integer,
  add column timing_anchor text,
  add column delay_days integer,
  add column opening_mode text,
  add column default_reminder_time time not null default '09:00' check (default_reminder_time < time '24:00');
update household.chores set
  id = '00000000-0000-4000-8000-000000000101', instructions = 'Complete the cleanup checklist and submit a photo for review.',
  checklist = array['Dishes are put away or loaded into the dishwasher','The sink is clear','The counters are wiped'],
  completion_mode = 'photo_with_approval', approvals_required = 2, timing_anchor = 'scheduled_date',
  delay_days = 1, opening_mode = 'on_reminder_day' where kind = 'kitchen';
update household.chores set
  id = '00000000-0000-4000-8000-000000000102', instructions = 'Take the bag out and put a fresh liner in the bin.',
  completion_mode = 'done_or_photo', timing_anchor = 'completion_date', delay_days = 3,
  opening_mode = 'at_handoff' where kind = 'trash';

alter table household.preferences drop constraint preferences_kind_fkey, drop constraint preferences_pkey;
alter table household.assignments drop constraint assignments_kind_fkey;
alter table household.chores drop constraint chores_pkey, alter kind drop not null,
  add unique (kind), add primary key (id),
  alter completion_mode set not null, alter timing_anchor set not null,
  alter delay_days set not null, alter opening_mode set not null,
  add check (title ~ '[^[:space:]]'),
  add check (completion_mode in ('done','photo','done_or_photo','photo_with_approval')),
  add check ((completion_mode = 'photo_with_approval') = (approvals_required is not null) and approvals_required > 0),
  add check (timing_anchor in ('scheduled_date','completion_date')),
  add check (delay_days between 0 and 36500),
  add check (opening_mode in ('at_handoff','on_reminder_day','at_reminder_time'));

alter table household.preferences add column chore_id uuid references household.chores(id),
  alter kind drop not null, alter preferred_time drop not null, alter preferred_time drop default;
update household.preferences p set chore_id = c.id from household.chores c where p.kind = c.kind;
alter table household.preferences add primary key (member_id, chore_id);

create table household.chore_rotation_members (
  chore_id uuid not null references household.chores(id),
  member_id uuid not null references household.members(user_id),
  position integer not null check (position >= 0),
  primary key (chore_id, member_id),
  unique (chore_id, position)
);
revoke all on household.chore_rotation_members from public, anon, authenticated, service_role;

alter table household.assignments add column chore_id uuid references household.chores(id),
  alter kind drop not null, add column title text, add column instructions text,
  add column checklist text[], add column completion_mode text, add column approvals_required integer,
  add column timing_anchor text, add column delay_days integer, add column opening_mode text,
  add column default_reminder_time time, add column earliest_reminder_day date;
update household.assignments t set
  chore_id = c.id, title = c.title, instructions = c.instructions, checklist = c.checklist,
  completion_mode = c.completion_mode, approvals_required = c.approvals_required, timing_anchor = c.timing_anchor,
  delay_days = c.delay_days, opening_mode = c.opening_mode, default_reminder_time = c.default_reminder_time,
  earliest_reminder_day = case when c.timing_anchor = 'completion_date' then t.day+c.delay_days else t.day end
from household.chores c where t.kind = c.kind;
alter table household.assignments alter chore_id set not null, alter title set not null,
  alter instructions set not null, alter checklist set not null, alter completion_mode set not null,
  alter timing_anchor set not null, alter delay_days set not null, alter opening_mode set not null,
  alter default_reminder_time set not null, alter earliest_reminder_day set not null;
drop index household.assignments_active_kind;
-- Zero-delay turns may share a scheduled date, including after a Kitchen rule edit.
drop index household.assignments_kitchen_day;
create index assignments_chore_assigned on household.assignments(chore_id, assigned_at, id);
create unique index assignments_active_chore on household.assignments(chore_id) where completed_at is null;

drop function public.chore_set_first_assignee(text, uuid), public.chore_finish_trash(uuid),
  public.chore_save_preferences(text, time, integer, boolean);
drop function household.set_first_assignee(text, uuid, timestamptz), household.finish_trash(uuid, uuid, timestamptz),
  household.start_assignment(text, uuid, date, timestamptz, text),
  household.first_reminder(text, date, timestamptz, time, text);

create function household.chore_json(p_chore household.chores)
returns jsonb language sql stable set search_path = '' as $$
  select (to_jsonb(p_chore) - 'kind') || jsonb_build_object(
    'rotation_member_ids', (select jsonb_agg(r.member_id order by r.position)
      from household.chore_rotation_members r where r.chore_id = p_chore.id),
    'initialized', exists (select from household.assignments where chore_id = p_chore.id));
$$;

create function household.rotation(p_chore_id uuid)
returns table(member_id uuid, rotation_position integer) language sql stable set search_path = '' as $$
  select r.member_id, r.position from household.chore_rotation_members r where r.chore_id = p_chore_id
  union all
  select m.user_id, m.position::integer from household.members m
  where not exists (select from household.chore_rotation_members r where r.chore_id = p_chore_id);
$$;

-- Both the base calendar date and the handoff floor matter when a clock has passed.
create function household.reminder_at(p_day date, p_time time, p_floor timestamptz, p_zone text)
returns timestamptz language sql stable set search_path = '' as $$
  with candidate as (select greatest(p_day, (p_floor at time zone p_zone)::date) as day)
  select ((day + case when ((day+p_time) at time zone p_zone) < p_floor then 1 else 0 end)
    + p_time) at time zone p_zone from candidate;
$$;

-- Caller holds the workflow lock. Copy settings and compute all dates once at handoff.
create function household.new_turn(p_chore household.chores, p_member uuid, p_previous_day date,
  p_at timestamptz, p_zone text)
returns household.assignments language plpgsql set search_path = '' as $$
declare
  turn household.assignments;
  handoff_day date := (p_at at time zone p_zone)::date;
  reminder_day date;
  scheduled_day date;
  preferred time;
  reminder timestamptz;
  opening timestamptz;
begin
  reminder_day := case when p_chore.timing_anchor = 'completion_date' then handoff_day+p_chore.delay_days
    else greatest(handoff_day, p_previous_day+p_chore.delay_days) end;
  scheduled_day := case when p_previous_day is null then handoff_day else reminder_day end;
  select p.preferred_time into preferred from household.preferences p where p.chore_id = p_chore.id and p.member_id = p_member;
  reminder := household.reminder_at(reminder_day, coalesce(preferred, p_chore.default_reminder_time), p_at, p_zone);
  opening := case p_chore.opening_mode
    when 'at_handoff' then p_at
    when 'on_reminder_day' then greatest(p_at, reminder_day::timestamp at time zone p_zone)
    when 'at_reminder_time' then reminder end;
  insert into household.assignments (chore_id, kind, assignee, day, assigned_at, opens_at, first_reminder_at, earliest_reminder_day,
    title, instructions, checklist, completion_mode, approvals_required, timing_anchor, delay_days, opening_mode, default_reminder_time)
  values (p_chore.id, p_chore.kind, p_member, scheduled_day, p_at, opening, reminder, reminder_day,
    p_chore.title, p_chore.instructions, p_chore.checklist, p_chore.completion_mode, p_chore.approvals_required,
    p_chore.timing_anchor, p_chore.delay_days, p_chore.opening_mode, p_chore.default_reminder_time)
  returning * into turn;
  return turn;
end $$;

create or replace function household.complete_assignment(
  p_assignment household.assignments, p_at timestamptz, p_time_zone text
)
returns household.assignments language plpgsql volatile set search_path = '' as $$
declare
  chore household.chores;
  turn household.assignments;
  successor uuid;
begin
  select * into strict chore from household.chores where id = p_assignment.chore_id;
  with roster as (select * from household.rotation(chore.id))
  select member_id into strict successor from roster
  order by (rotation_position <= (select rotation_position from roster where member_id = p_assignment.assignee)), rotation_position limit 1;
  update household.assignments set completed_at = p_at where id = p_assignment.id returning * into turn;
  perform household.new_turn(chore, successor, turn.day, p_at, p_time_zone);
  return turn;
end $$;

create function household.start(p_chore_id uuid, p_first_member_id uuid, p_at timestamptz default null)
returns jsonb language plpgsql set search_path = '' as $$
declare
  settings household.settings;
  chore household.chores;
  turn household.assignments;
begin
  perform household.require_admin();
  settings := household.lock_settings();
  p_at := coalesce(p_at, clock_timestamp());
  select * into chore from household.chores where id = p_chore_id;
  if not found then raise exception 'Unknown chore.' using errcode = '22023'; end if;
  select * into turn from household.assignments where chore_id = chore.id order by assigned_at, id limit 1;
  if found then
    if turn.assignee is distinct from p_first_member_id then
      raise exception 'This chore already has a first assignee.' using errcode = 'PT409';
    end if;
  else
    if not exists (select from household.rotation(chore.id) where member_id = p_first_member_id) then
      raise exception 'Choose a first assignee in this rotation.' using errcode = '22023';
    end if;
    if chore.approvals_required > (select count(*)-1 from household.members) then
      raise exception 'Reduce required approvals to fit the household.' using errcode = '22023';
    end if;
    turn := household.new_turn(chore, p_first_member_id, null, p_at, settings.time_zone);
  end if;
  return household.assignment_json(turn, auth.uid(), p_at);
end $$;

create function public.chore_start(p_chore_id uuid, p_first_member_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select household.start(p_chore_id, p_first_member_id);
$$;

create function household.write_chore(p_chore_id uuid, p_settings jsonb, p_expected_revision integer)
returns household.chores language plpgsql set search_path = '' as $$
declare
  cfg record;
  chore household.chores;
  roster_count integer;
begin
  perform household.require_admin();
  perform household.lock_settings();
  if jsonb_typeof(p_settings) is distinct from 'object'
    or not (p_settings ?& array['title','instructions','checklist','completion_mode','approvals_required','timing_anchor',
      'delay_days','opening_mode','default_reminder_time','rotation_member_ids'])
    or jsonb_typeof(p_settings->'title') <> 'string' or (p_settings->>'title') !~ '[^[:space:]]'
    or jsonb_typeof(p_settings->'instructions') <> 'string'
    or jsonb_typeof(p_settings->'checklist') <> 'array'
    or jsonb_typeof(p_settings->'rotation_member_ids') not in ('array','null')
    or jsonb_typeof(p_settings->'delay_days') <> 'number' or (p_settings->>'delay_days') !~ '^[0-9]+$'
    or jsonb_typeof(p_settings->'approvals_required') not in ('number','null')
    or (jsonb_typeof(p_settings->'approvals_required') = 'number' and (p_settings->>'approvals_required') !~ '^[1-9][0-9]*$')
    or jsonb_typeof(p_settings->'default_reminder_time') <> 'string'
    or (p_settings->>'default_reminder_time') !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]{1,6})?)?$'
  then raise exception 'Invalid chore settings.' using errcode = '22023'; end if;
  if exists (select from jsonb_array_elements(p_settings->'checklist') item
    where jsonb_typeof(item) <> 'string' or (item #>> '{}') !~ '[^[:space:]]') then
    raise exception 'Use a nonempty line of text for each checklist item.' using errcode = '22023';
  end if;
  begin
    select * into cfg from jsonb_to_record(p_settings) as data(title text, instructions text, checklist text[],
      completion_mode text, approvals_required integer, timing_anchor text, delay_days integer, opening_mode text,
      default_reminder_time time, rotation_member_ids uuid[]);
  exception when data_exception then
    raise exception 'Invalid chore settings.' using errcode = '22023';
  end;
  if cfg.delay_days not between 0 and 36500 then
    raise exception 'Choose a delay between 0 and 36500 calendar days.' using errcode = '22023';
  end if;
  select count(*) into roster_count from household.members;
  if cfg.completion_mode is null or cfg.completion_mode not in ('done','photo','done_or_photo','photo_with_approval')
    or cfg.timing_anchor is null or cfg.timing_anchor not in ('scheduled_date','completion_date')
    or cfg.opening_mode is null or cfg.opening_mode not in ('at_handoff','on_reminder_day','at_reminder_time')
    or (cfg.completion_mode = 'photo_with_approval') <> (cfg.approvals_required is not null)
    or cfg.approvals_required > roster_count-1 then
    raise exception 'Choose valid timing and completion rules for this household.' using errcode = '22023';
  end if;
  if cfg.rotation_member_ids is not null and (cardinality(cfg.rotation_member_ids) = 0
    or array_ndims(cfg.rotation_member_ids) <> 1
    or cardinality(cfg.rotation_member_ids) <> (select count(*) from household.members where user_id = any (cfg.rotation_member_ids))) then
    raise exception 'Include distinct household members in the rotation.' using errcode = '22023';
  end if;
  if p_chore_id is null then
    insert into household.chores(title, instructions, checklist, completion_mode, approvals_required, timing_anchor, delay_days, opening_mode, default_reminder_time)
    values (btrim(cfg.title), cfg.instructions, cfg.checklist, cfg.completion_mode, cfg.approvals_required, cfg.timing_anchor, cfg.delay_days,
      cfg.opening_mode, cfg.default_reminder_time) returning * into chore;
  else
    update household.chores set title = btrim(cfg.title), instructions = cfg.instructions, checklist = cfg.checklist,
      completion_mode = cfg.completion_mode, approvals_required = cfg.approvals_required, timing_anchor = cfg.timing_anchor,
      delay_days = cfg.delay_days, opening_mode = cfg.opening_mode, default_reminder_time = cfg.default_reminder_time, revision = revision+1
    where id = p_chore_id and revision = p_expected_revision returning * into chore;
    if not found then raise exception 'The chore changed. Refresh before saving.' using errcode = 'PT409'; end if;
    delete from household.chore_rotation_members where chore_id = chore.id;
  end if;
  insert into household.chore_rotation_members(chore_id, member_id, position)
  select chore.id, member_id, ordinal-1 from unnest(cfg.rotation_member_ids) with ordinality as r(member_id, ordinal);
  return chore;
end $$;

create function public.chore_create(p_settings jsonb, p_first_member_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare chore household.chores := household.write_chore(null, p_settings, null);
begin
  perform household.start(chore.id, p_first_member_id);
  return household.chore_json(chore);
end $$;

create function public.chore_update(p_chore_id uuid, p_settings jsonb, p_expected_revision integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare chore household.chores;
begin
  if p_chore_id is null then raise exception 'Choose a chore.' using errcode = '22023'; end if;
  chore := household.write_chore(p_chore_id, p_settings, p_expected_revision);
  return household.chore_json(chore);
end $$;

create or replace function household.assignment_json(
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
    'chore_id', p_assignment.chore_id,
    'day', p_assignment.day,
    'title', p_assignment.title,
    'instructions', p_assignment.instructions,
    'checklist', p_assignment.checklist,
    'completion_mode', p_assignment.completion_mode,
    'approvals_required', p_assignment.approvals_required,
    'timing_anchor', p_assignment.timing_anchor,
    'delay_days', p_assignment.delay_days,
    'opening_mode', p_assignment.opening_mode,
    'default_reminder_time', p_assignment.default_reminder_time,
    'assigned_at', p_assignment.assigned_at,
    'opens_at', p_assignment.opens_at,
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
      'can_submit_photo', can_act and p_assignment.completion_mode <> 'done',
      'can_vote', status = 'awaiting_approval' and viewer_vote is null and exists (
        select from household.review_requests r where r.proof_id = proof.id and r.recipient_id = p_viewer_id),
      'can_mark_done', can_act and p_assignment.completion_mode in ('done','done_or_photo')
    )
  );
end;
$$;

create function household.finish(p_assignment_id uuid, p_member_id uuid, p_at timestamptz default null)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  settings household.settings := household.lock_settings();
  turn household.assignments;
begin
  p_at := coalesce(p_at, clock_timestamp());
  select * into turn from household.assignments where id = p_assignment_id and assignee = p_member_id and completion_mode in ('done','done_or_photo');
  if not found then
    raise exception 'This assignee cannot mark this turn done.' using errcode = '42501';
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

create function public.chore_finish(p_assignment_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select household.finish(p_assignment_id, (household.current_member()).user_id);
$$;

create or replace function household.submit_photo(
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
  if turn.completion_mode = 'done' then
    raise exception 'This chore uses Mark done.' using errcode = '42501';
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
    case when turn.completion_mode = 'photo_with_approval' then 'pending' else 'approved' end,
    p_at, p_at + interval '168 hours', photo);

  if turn.completion_mode = 'photo_with_approval' then
    insert into household.review_requests (proof_id, recipient_id, due_at)
    select p_upload_id, user_id, p_at from household.members where user_id <> turn.assignee;
  else
    turn := household.complete_assignment(turn, p_at, settings.time_zone);
  end if;
  return household.assignment_json(turn, p_member_id, p_at);
end;
$$;

create or replace function household.vote(p_proof_id uuid, p_member_id uuid, p_decision text, p_at timestamptz default null)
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
  if turn.completion_mode <> 'photo_with_approval' or turn.assignee = p_member_id
     or not exists (select from household.review_requests r where r.proof_id = proof.id and r.recipient_id = p_member_id) then
    raise exception 'Only eligible reviewers can vote on this photo.' using errcode = '42501';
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
  if (p_decision = 'approve' and votes_for_decision >= turn.approvals_required)
     or (p_decision = 'reject' and votes_for_decision >
       (select count(*) from household.review_requests r where r.proof_id = proof.id) - turn.approvals_required) then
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
        when pref.repeat_minutes is not null then target.last_dispatched_at + make_interval(mins => pref.repeat_minutes)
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

create function household.preference_json(p_chore household.chores, p_pref household.preferences)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('chore_id', p_chore.id,'preferred_time', coalesce(p_pref.preferred_time, p_chore.default_reminder_time),
    'uses_default_time', p_pref.preferred_time is null,'repeat_minutes', p_pref.repeat_minutes,'muted', coalesce(p_pref.muted, false));
$$;

create function public.chore_save_preferences(
  p_chore_id uuid, p_preferred_time time, p_repeat_minutes integer, p_muted boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  member household.members := household.current_member();
  settings household.settings := household.lock_settings();
  chore household.chores;
  saved household.preferences;
begin
  select * into chore from household.chores where id = p_chore_id;
  if not found then raise exception 'Choose a chore.' using errcode = '22023'; end if;
  insert into household.preferences(member_id, chore_id, kind, preferred_time, repeat_minutes, muted)
  values(member.user_id, chore.id, chore.kind, p_preferred_time, p_repeat_minutes, p_muted)
  on conflict (member_id, chore_id) do update set preferred_time = excluded.preferred_time,
    repeat_minutes = excluded.repeat_minutes, muted = excluded.muted returning * into saved;
  update household.assignments t set first_reminder_at = household.reminder_at(t.earliest_reminder_day,
    coalesce(saved.preferred_time, t.default_reminder_time), greatest(t.assigned_at, t.opens_at), settings.time_zone)
  where t.chore_id = p_chore_id and t.assignee = member.user_id and t.completed_at is null and not exists (
    select from household.delivery_targets d where d.assignment_id = t.id and d.proof_id is null and d.last_dispatched_at is not null);
  return household.preference_json(chore, saved);
end $$;

create or replace function public.chore_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  viewer household.members := household.current_member();
  p_at constant timestamptz := statement_timestamp();
begin
  return (
    select jsonb_build_object(
      'today', (p_at at time zone settings.time_zone)::date,
      'time_zone', settings.time_zone,
      'member', jsonb_build_object('id', viewer.user_id,'name', viewer.name,'position', viewer.position,'is_admin', viewer.is_admin),
      'members', household.roster_json(),
      'lineup_revision', settings.lineup_revision,
      'chores', (select jsonb_agg(household.chore_json(c) order by c.title, c.id) from household.chores c),
      'assignments', (select coalesce(jsonb_agg(household.assignment_json(t, viewer.user_id, p_at) order by t.title, t.id),'[]'::jsonb)
        from household.assignments t where t.completed_at is null),
      'history', (select coalesce(jsonb_agg(household.assignment_json(t, viewer.user_id, p_at) order by t.completed_at desc, t.id),'[]'::jsonb)
        from household.assignments t where t.completed_at is not null),
      'preferences', (select jsonb_agg(household.preference_json(c, p) order by c.title, c.id) from household.chores c
        left join household.preferences p on p.chore_id = c.id and p.member_id = viewer.user_id)
    ) from household.settings settings
  );
end $$;

drop function public.chore_prepare_delivery(uuid, uuid);
create function public.chore_prepare_delivery(p_delivery_id uuid, p_claim_token uuid)
returns table(token text, kind text, assignment_id uuid, web_push jsonb, chore_title text)
language plpgsql security definer set search_path = '' as $$
declare target record;
begin
  select * into target from household.prepare_delivery(p_delivery_id, p_claim_token);
  if not found then return; end if;
  return query select target.token, target.kind, target.assignment_id, device.web_push, t.title
    from household.devices device
    join household.deliveries delivery on delivery.registration_id = device.registration_id
    join household.assignments t on t.id = target.assignment_id
    where device.token = target.token and delivery.id = p_delivery_id;
end $$;

revoke execute on all functions in schema household from public, anon, authenticated, service_role;
revoke all on function public.chore_create(jsonb, uuid), public.chore_update(uuid, jsonb, integer),
  public.chore_start(uuid, uuid), public.chore_finish(uuid), public.chore_save_preferences(uuid, time, integer, boolean),
  public.chore_prepare_delivery(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.chore_create(jsonb, uuid), public.chore_update(uuid, jsonb, integer),
  public.chore_start(uuid, uuid), public.chore_finish(uuid), public.chore_save_preferences(uuid, time, integer, boolean) to authenticated;
grant execute on function public.chore_prepare_delivery(uuid, uuid) to service_role;
