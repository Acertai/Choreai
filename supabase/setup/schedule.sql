-- Before running this file, create two secrets in the Supabase Vault:
-- chore_project_url = https://<project-ref>.supabase.co
-- chore_cron_secret = the same random value set in the function's CHORE_CRON_SECRET
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('chore-send-reminders', '*/5 * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'chore_project_url') || '/functions/v1/send-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-chore-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'chore_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
$job$);

-- Keep cleanup independent of the notification service. Expiration is set to local Monday midnight.
select cron.schedule('chore-purge-expired-photos', '*/5 * * * *', $job$
  select public.chore_purge();
$job$);
