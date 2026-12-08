begin;
set local plpgsql.check_asserts = on;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'dhaivat@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'drashya@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'shubh@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'manav@example.invalid');
\ir ../setup/members.sql

do $$
declare
  dhaivat constant uuid := '00000000-0000-4000-8000-000000000001';
  drashya constant uuid := '00000000-0000-4000-8000-000000000002';
  shubh constant uuid := '00000000-0000-4000-8000-000000000003';
  endpoint constant text := 'https://web.push.apple.com/test-subscription';
  expired_endpoint constant text := 'https://fcm.googleapis.com/fcm/send/expired-subscription';
  p256dh constant text := repeat('A', 87);
  auth_secret constant text := repeat('B', 22);
  token text;
  expired_token text;
  kitchen_id uuid;
  claimed record;
  target record;
  deliveries integer := 0;
begin
  assert has_function_privilege('authenticated', 'public.chore_register_web_device(uuid,text,text,text)', 'execute');
  assert not has_function_privilege('anon', 'public.chore_register_web_device(uuid,text,text,text)', 'execute');
  assert not has_function_privilege('authenticated', 'public.chore_prepare_delivery(uuid,uuid)', 'execute');

  perform set_config('request.jwt.claim.sub', dhaivat::text, true);
  begin
    perform public.chore_register_web_device(drashya, endpoint, p256dh, auth_secret);
    assert false, 'a signed-in member cannot register a browser on behalf of a roommate';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.chore_register_web_device(dhaivat, 'https://example.invalid/push', p256dh, auth_secret);
    assert false, 'only supported push services can be registered';
  exception when invalid_parameter_value then null;
  end;
  token := public.chore_register_web_device(dhaivat, endpoint, p256dh, auth_secret);
  assert token = public.chore_register_web_device(dhaivat, endpoint, p256dh, auth_secret);

  perform set_config('request.jwt.claim.sub', drashya::text, true);
  expired_token := public.chore_register_web_device(drashya, expired_endpoint, p256dh, auth_secret);
  perform public.chore_register_device('ExpoPushToken[Drashya]');

  perform set_config('request.jwt.claim.sub', shubh::text, true);
  kitchen_id := (household.start('00000000-0000-4000-8000-000000000101', shubh, now() - interval '1 day') ->> 'id')::uuid;
  perform household.submit_photo(kitchen_id, shubh, gen_random_uuid(), '/9j/2Q==', now() - interval '1 second');
  for claimed in select * from public.chore_claim_deliveries() loop
    select * into strict target from public.chore_prepare_delivery(claimed.id, claimed.claim_token);
    deliveries := deliveries + 1;
    assert target.kind = 'review' and target.assignment_id = kitchen_id and target.chore_title = 'Kitchen cleanup';
    if target.token = token then
      assert target.web_push ->> 'endpoint' = endpoint and target.web_push #>> '{keys,auth}' = auth_secret;
      assert not public.chore_record_delivery(claimed.id, gen_random_uuid(), 'delivered', null, null);
      assert public.chore_record_delivery(claimed.id, claimed.claim_token, 'delivered', null, null);
    elsif target.token = expired_token then
      assert target.web_push ->> 'endpoint' = expired_endpoint;
      assert public.chore_record_delivery(claimed.id, claimed.claim_token, 'failed', null, 'DeviceNotRegistered');
    else
      assert target.token = 'ExpoPushToken[Drashya]' and target.web_push is null;
      assert not public.chore_record_delivery(claimed.id, claimed.claim_token, 'delivered', null, null);
      assert public.chore_record_delivery(claimed.id, claimed.claim_token, 'accepted', 'expo-ticket', null);
    end if;
  end loop;
  assert deliveries = 3;
  assert not exists (select from household.devices d where d.token = expired_token);
  assert (select count(*) from household.due_receipts(now() + interval '16 minutes')) = 1,
    'only the Expo notification creates a receipt to poll';
end;
$$;

rollback;
