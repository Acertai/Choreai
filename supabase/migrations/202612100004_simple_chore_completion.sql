-- Every new photo completion requires peer approval. Keep completed turns as recorded.
select household.lock_settings();

alter table household.chores drop constraint chores_check;

update household.chores
set completion_mode = case when completion_mode = 'photo' then 'photo_with_approval' else 'done_or_photo' end,
    approvals_required = coalesce(approvals_required, 1),
    revision = revision + 1
where completion_mode in ('done', 'photo') or approvals_required is null;

alter table household.chores add constraint chores_photo_approvals_check check (
  completion_mode in ('done_or_photo', 'photo_with_approval')
  and approvals_required is not null and approvals_required > 0
);

update household.assignments turn
set completion_mode = case when turn.completion_mode = 'photo' then 'photo_with_approval' else 'done_or_photo' end,
    approvals_required = coalesce(turn.approvals_required, 1)
from household.chores chore
where turn.chore_id = chore.id and chore.archived_at is null
  and turn.completed_at is null
  and (turn.completion_mode in ('done', 'photo') or turn.approvals_required is null);

create or replace function household.write_chore(p_chore_id uuid, p_settings jsonb, p_expected_revision integer)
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
    or (cfg.completion_mode = 'done' and cfg.approvals_required is not null)
    or (cfg.approvals_required is not null and cfg.approvals_required < 1)
    or roster_count < 2
    or cfg.approvals_required > roster_count-1 then
    raise exception 'Choose valid timing and completion rules for this household.' using errcode = '22023';
  end if;
  if cfg.rotation_member_ids is not null and (cardinality(cfg.rotation_member_ids) = 0
    or array_ndims(cfg.rotation_member_ids) <> 1
    or cardinality(cfg.rotation_member_ids) <> (select count(*) from household.members where user_id = any (cfg.rotation_member_ids))) then
    raise exception 'Include distinct household members in the rotation.' using errcode = '22023';
  end if;
  cfg.completion_mode := case when cfg.completion_mode in ('photo', 'photo_with_approval')
    then 'photo_with_approval' else 'done_or_photo' end;
  cfg.approvals_required := coalesce(cfg.approvals_required, 1);
  if p_chore_id is null then
    insert into household.chores(title, instructions, checklist, completion_mode, approvals_required, timing_anchor, delay_days, opening_mode, default_reminder_time)
    values (btrim(cfg.title), cfg.instructions, cfg.checklist, cfg.completion_mode, cfg.approvals_required, cfg.timing_anchor, cfg.delay_days,
      cfg.opening_mode, cfg.default_reminder_time) returning * into chore;
  else
    update household.chores set title = btrim(cfg.title), instructions = cfg.instructions, checklist = cfg.checklist,
      completion_mode = cfg.completion_mode, approvals_required = cfg.approvals_required, timing_anchor = cfg.timing_anchor,
      delay_days = cfg.delay_days, opening_mode = cfg.opening_mode, default_reminder_time = cfg.default_reminder_time, revision = revision+1
    where id = p_chore_id and revision = p_expected_revision and archived_at is null returning * into chore;
    if not found then raise exception 'The chore changed. Refresh before saving.' using errcode = 'PT409'; end if;
    delete from household.chore_rotation_members where chore_id = chore.id;
  end if;
  insert into household.chore_rotation_members(chore_id, member_id, position)
  select chore.id, member_id, ordinal-1 from unnest(cfg.rotation_member_ids) with ordinality as r(member_id, ordinal);
  if p_chore_id is not null then
    update household.assignments turn
    set completion_mode = chore.completion_mode, approvals_required = chore.approvals_required
    where turn.chore_id = chore.id and turn.completed_at is null
      and not exists (select from household.current_proof(turn.id) proof
        where proof.state = 'pending' and proof.expires_at > clock_timestamp());
  end if;
  return chore;
end $$;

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
    case when turn.approvals_required is not null then 'pending' else 'approved' end,
    p_at, p_at + interval '168 hours', photo);

  if turn.approvals_required is not null then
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
  if turn.approvals_required is null or turn.assignee = p_member_id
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
        and (p_assignment.approvals_required is null or proof.id is null)
    )
  );
end;
$$;

create or replace function household.finish(p_assignment_id uuid, p_member_id uuid, p_at timestamptz default null)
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
    if turn.approvals_required is not null and exists (
      select from household.proofs proof where proof.assignment_id = turn.id
    ) then
      raise exception 'This photo needs approval before the chore can be completed.' using errcode = 'PT409';
    end if;
    turn := household.complete_assignment(turn, p_at, settings.time_zone);
  end if;
  return household.assignment_json(turn, p_member_id, p_at);
end;
$$;
