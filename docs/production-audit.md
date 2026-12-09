# ChoreAI production audit

Reviewed December 9, 2026. The deployed app responded over HTTPS, and the [GitHub Actions run for main](https://github.com/Acertai/Choreai/actions/runs/48210453423) passed. Commit.Show gave the public deployment **58/100**. That score covers the website scan. The service could not fetch the GitHub repository, so the repository and release findings below come from direct checks. [Commit.Show website scan](https://commit.show/projects/895f79f6-48d2-4afb-bade-6224f1e44b8f)

## Priority 1 · Fix Save lineup in live Supabase

An admin who reorders the household lineup and selects **Save lineup** can get `UPDATE requires a WHERE clause`. The settings screen calls `public.chore_save_lineup(uuid[], integer)`. That function updates the lineup revision without a row condition, so Supabase's `safeupdate` safeguard rejects the save. We reproduced the exact error with the safeguard enabled in a disposable PostgreSQL database.

### Apply and verify

1. Sign in to the Supabase project used by [the deployed ChoreAI app](https://choreai.vercel.app/).
2. In the project's **SQL Editor**, run the contents of [the lineup migration](../supabase/migrations/202612090002_lineup_save.sql). This replaces only the lineup function. The update targets the singleton settings row and keeps the admin and revision checks.
3. In ChoreAI, sign in as a household admin, open **Settings → Household lineup**, and save the household's intended order. Refresh and confirm the saved order persists. The fix was verified locally with `safeupdate` enabled, including rejection of a stale revision.

The lineup fix can be applied on its own before the frontend release. If you run the file directly in the SQL Editor, keep the migration in the repo so the regular migration workflow can run and record it later. The function replacement is safe to run again.

## Priority 2 · Coordinate the reminder rollout

The updated UI defaults the first reminder to **7:00 AM**, preserves personal reminder times, and supports repeats from **1 to 12 hours**. Before releasing it, apply the [hourly repeat migration](../supabase/migrations/202612090001_reminder_controls.sql) and [7:00 AM default migration](../supabase/migrations/202612090003_default_first_reminder.sql) as part of the pending migration chain. Check push delivery on a household phone after rollout. The local preview verified the settings UI, and the live push delivery path requires a phone check.

## Priority 3 · Catch database regressions in CI

The [GitHub Actions workflow](../.github/workflows/mobile-checks.yml) runs TypeScript and app tests. The [Supabase SQL suites](../supabase/tests) run separately. Add migration and SQL checks against a disposable database and include a lineup save with `safeupdate` enabled.

## Public web headers

The live page and install manifest returned `Access-Control-Allow-Origin: *` and HSTS. The site scan also flagged missing Content Security Policy, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, and Permissions-Policy headers. The wildcard was verified on those two public resources. Assess the header policy on Vercel and test sign-in, photo upload, and the installed app when changing it.
