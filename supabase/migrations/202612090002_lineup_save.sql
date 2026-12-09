create or replace function public.chore_save_lineup(p_member_ids uuid[], p_expected_revision int)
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

  update household.settings
  set lineup_revision = lineup_revision + 1
  where singleton
  returning lineup_revision into revised;
  return jsonb_build_object('members', household.roster_json(), 'lineup_revision', revised);
end;
$$;
