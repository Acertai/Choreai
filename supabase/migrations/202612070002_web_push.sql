alter table household.devices add column web_push jsonb;

alter table household.devices drop constraint devices_token_check;
alter table household.devices add constraint devices_token_check check (
  (web_push is null and token ~ '^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]{1,128}\]$')
  or (web_push is not null and token ~ '^web:[0-9a-f]{64}$')
);

create function public.chore_register_web_device(
  p_member_id uuid,
  p_endpoint text,
  p_p256dh text,
  p_auth text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  member household.members := household.current_member();
  device_token text;
begin
  if p_member_id is distinct from member.user_id then
    raise exception 'Sign in before enabling web reminders.' using errcode = '42501';
  end if;
  if p_endpoint is null or length(p_endpoint) > 2048
    or p_endpoint !~ '^https://(fcm[.]googleapis[.]com|[a-z0-9-]+[.]push[.]apple[.]com|updates[.]push[.]services[.]mozilla[.]com)/[^[:space:]#]+$'
    or p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{87}=?$'
    or p_auth is null or p_auth !~ '^[A-Za-z0-9_-]{22}(==)?$'
  then
    raise exception 'Invalid web push subscription.' using errcode = '22023';
  end if;

  perform household.lock_settings();
  device_token := 'web:' || encode(sha256(convert_to(p_endpoint, 'UTF8')), 'hex');
  insert into household.devices as device (token, member_id, web_push)
  values (device_token, member.user_id, jsonb_build_object(
    'endpoint', p_endpoint, 'keys', jsonb_build_object('p256dh', p_p256dh, 'auth', p_auth)
  ))
  on conflict (token) do update set
    member_id = excluded.member_id,
    registration_id = excluded.registration_id,
    web_push = excluded.web_push
  where (device.member_id, device.web_push) is distinct from (excluded.member_id, excluded.web_push);
  return device_token;
end;
$$;

drop function public.chore_prepare_delivery(uuid, uuid);
create function public.chore_prepare_delivery(p_delivery_id uuid, p_claim_token uuid)
returns table (token text, kind text, assignment_id uuid, web_push jsonb)
language plpgsql security definer set search_path = '' as $$
declare target record;
begin
  select * into target from household.prepare_delivery(p_delivery_id, p_claim_token);
  if not found then return; end if;
  return query
    select target.token, target.kind, target.assignment_id, device.web_push
    from household.devices device
    join household.deliveries delivery on delivery.registration_id = device.registration_id
    where device.token = target.token and delivery.id = p_delivery_id;
end;
$$;

-- Browser push services acknowledge the request without issuing an Expo receipt.
create or replace function public.chore_record_delivery(
  p_delivery_id uuid, p_claim_token uuid, p_outcome text, p_ticket_id text, p_error_code text
)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_outcome = 'delivered' and p_ticket_id is null then
    update household.deliveries delivery set outcome = 'delivered'
    from household.delivery_targets target
    where delivery.id = p_delivery_id and delivery.claim_token = p_claim_token
      and delivery.target_id = target.id and target.token like 'web:%'
      and delivery.outcome = 'dispatching';
    return found;
  end if;
  return household.record_delivery(p_delivery_id, p_claim_token, p_outcome, p_ticket_id, p_error_code);
end;
$$;

revoke execute on function public.chore_register_web_device(uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.chore_register_web_device(uuid, text, text, text) to authenticated;

revoke execute on function public.chore_prepare_delivery(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.chore_prepare_delivery(uuid, uuid) to service_role;
