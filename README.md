# ChoreAI

A private Android and iOS app for Manav, Shubh, Drashya, and Dhaivat. Create a daily chore in Settings and choose its first assignee, reminder time, and reminder frequency. The current assignee keeps the chore and its reminders until they save a photo. That unlocks the next person's turn. Each chore can start once per household day, so a same-day completion makes the next turn available the following day. If a turn was already overdue, the next person can take over that day. Photos are cleared every Monday at midnight in the household time zone. Completion history remains available.

[Project decision log](DECISIONS.md)

## Set up the household backend

1. Create a Supabase Free project. Use the project ref from your dashboard address, `https://supabase.com/dashboard/project/YOUR_PROJECT_REF`. The `sb_publishable_` key belongs in the app's `.env` in step 5. If you see `command not found: npx` in VS Code, install Node.js LTS with the macOS installer, reopen VS Code, and check `npx --version` in a new terminal. [Node.js downloads](https://nodejs.org/en/download) · [Supabase CLI setup](https://supabase.com/docs/guides/local-development/cli/getting-started)

   Run these commands from the project folder, one at a time. Confirm the target project when applying the migration.

   ```bash
   npx --yes supabase@latest login
   npx --yes supabase@latest link --project-ref YOUR_PROJECT_REF
   npx --yes supabase@latest db push --remote
   ```
2. In Authentication, turn off **Allow new users to sign up**. Add four confirmed email-and-password users. Copy [members.sql](supabase/setup/members.sql) to the SQL editor, replace the four example emails, and run it. It grants admin access to Dhaivat and Shubh. For a project provisioned with the earlier roster, rerun the updated script using the same four emails to apply the new roles. Confirm the `America/Phoenix` default or set the household’s IANA time zone before adding chores.
3. Deploy the two functions with `supabase functions deploy submit-photo --use-api` and `supabase functions deploy send-reminders --use-api`. The flag bundles the functions on Supabase so you can do this without Docker. The project configuration lets the functions handle authentication themselves. The photo function checks the signed-in user's session with Supabase Auth. The reminder function checks a private cron secret. [Deploy Edge Functions](https://supabase.com/docs/guides/functions/quickstart)
4. Generate a random value for `CHORE_CRON_SECRET` and save it in the Edge Function secrets. In Supabase Vault, save the same value as `chore_cron_secret` and your HTTPS project URL as `chore_project_url`. Run [schedule.sql](supabase/setup/schedule.sql) in the SQL editor. It creates separate five-minute jobs for reminder dispatch and photo cleanup. Keep administrative and cron keys on the backend.
5. For the native app, copy [.env.example](.env.example) to `.env`. Supply the Supabase URL and **publishable** key. The app reads the values through Expo when it builds. Keep the project free unless you have authorization for a paid service. Low activity can pause a free Supabase project and its scheduled jobs. [Supabase pricing](https://supabase.com/pricing) · [Project pausing](https://supabase.com/docs/guides/platform/free-project-pausing)

## Test from VS Code

Open this project folder in VS Code and select **Terminal → New Terminal**. With Node 26 and pnpm installed, run `pnpm install --frozen-lockfile`, `pnpm typecheck`, and `pnpm test`. The mobile checks workflow runs the same checks in GitHub Actions.

- **Android** — Install Android Studio and the Android SDK. Create and start a virtual device in Device Manager, then run `pnpm android` in the VS Code terminal. [Android emulator setup](https://docs.expo.dev/workflow/android-studio-emulator/)
- **iOS on a Mac** — Install Xcode and an iOS Simulator runtime, then run `pnpm ios` in the VS Code terminal. Expo builds for a simulator by default when one is available. [iOS Simulator setup](https://docs.expo.dev/workflow/ios-simulator/) · [Expo local builds](https://docs.expo.dev/guides/local-app-development/)

If the first iOS build reports that Expo could not install CocoaPods, install it with Homebrew using `brew install cocoapods`. Open a terminal that can find `pod`, run `pod --version` to verify it, then run `pod install` from the generated `ios` folder. Return to the project folder and rerun the iOS build. This also addresses the Pods manifest error that follows a failed CocoaPods install. [Homebrew installation](https://docs.brew.sh/Installation) · [CocoaPods formula](https://formulae.brew.sh/formula/cocoapods)

These commands install a development build and start Metro. After the first build, run `pnpm start` to reopen Metro when working on JavaScript or TypeScript. Local simulator and emulator testing does not require store enrollment. Configure the Supabase project and `.env` above before testing sign-in, chore schedules, and photo uploads. Sign in as Dhaivat or Shubh, add a chore under **Settings**, and choose yourself as the first assignee to test the full upload flow. Import a sample image into the simulator or emulator to test the photo library.

Rebuild the native app after upgrading to the encrypted session storage. Existing users sign in again once to start a session in the new storage.

Admins set **Reminder frequency** under **Settings → Chore schedules** when adding or editing a chore. Choose 5, 15, or 30 minutes, or 1, 2, or 4 hours. Existing and new chores default to one hour. A change also applies to the current open turn. The first reminder is due at the time shown on the assignment, and each repeat is due after the selected interval from the last reminder attempt on that phone. The scheduler checks every five minutes.

Follow the push setup below to verify background notifications. Android emulators need Google Play services for this test. For a final check, test camera capture and push delivery on the household’s actual phones. [Expo push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/)

## Build and test on phones

1. Install Node and pnpm, then run `pnpm install --frozen-lockfile` and `pnpm typecheck`.
2. Create or link an Expo EAS project with `eas project:init`. Set its ID as `EXPO_PUBLIC_EAS_PROJECT_ID` in the local build environment. If EAS cannot write to the TypeScript app config, copy the project ID from the dashboard into that environment variable. Set the `EXPO_PUBLIC_*` values in the corresponding EAS project environments for cloud builds. [Expo build setup](https://docs.expo.dev/build/setup/)
3. For Android, register the package ID in Firebase, provide the downloaded Android configuration through `GOOGLE_SERVICES_JSON`, and add the FCM v1 credentials in Expo. For iOS, configure the App ID, signing, and APNs credentials in your Apple Developer account and Expo. If you turn on Expo's enhanced push security, set `EXPO_ACCESS_TOKEN` as a **Supabase Edge Function secret**. [Expo push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/) · [Expo push security](https://docs.expo.dev/push-notifications/sending-notifications/#additional-security)
4. Create development builds with `eas build --profile development --platform all`, or run `pnpm android` with an Android SDK and `pnpm ios` with Xcode and iOS signing. For development clients running against Metro, start it with `pnpm start`. Expo Go is unsuitable for verifying this app's remote notifications. [Expo push FAQ](https://docs.expo.dev/push-notifications/faq/)
5. Sign in as the admin, add a test chore with a first reminder time a few minutes away and a five-minute repeat, and enable reminders on phones for two different signed-in members. Close the apps. Verify that only the assignee is notified, tapping the alert opens that chore, and a successful photo upload stops the next reminder. Test camera and library uploads on both platforms. Test the weekly cleanup with test photos in a separate backend and confirm that the completion still appears in History.

## Prepare the store release

- Use eligible developer accounts to sign and upload. The normal US fees are **$99 per year for Apple** and **$25 once for Google Play**. New personal Google Play accounts generally need a closed test with at least 12 testers opted in continuously for 14 days before applying for production access. The four household accounts alone fall short of that threshold. [Apple Developer Program](https://developer.apple.com/programs/) · [Play Console enrollment](https://support.google.com/googleplay/android-developer/answer/6112435) · [Google Play closed testing](https://support.google.com/googleplay/android-developer/answer/14151465)
- Deploy a second Supabase project with the same schema and functions for review. Seed fictional accounts and sample chores, using fictional display names in the roster script. Set `EXPO_PUBLIC_REVIEW_SUPABASE_URL` and `EXPO_PUBLIC_REVIEW_SUPABASE_PUBLISHABLE_KEY` in the production build environment. The sign-in screen then offers **Use review account**. Provide reviewer credentials for the admin and an assignee through the store portals. [Apple review information](https://developer.apple.com/help/app-review/before-submitting-for-review/complete-review/) · [Google Play sign-in details](https://support.google.com/googleplay/android-developer/answer/15748846)
- Publish an accurate privacy policy with the owner's support contact and set `EXPO_PUBLIC_PRIVACY_URL`. Describe the account information, registered push tokens, chore history, household-only proof viewing, and weekly photo removal. Prepare screenshots, store privacy disclosures, and the listing details before signing the production build. [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) · [Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469)
- Build the signed releases with `eas build --profile production --platform all`. Use the Play Console and App Store Connect to upload and submit for their respective reviews. App Store publication requires a signed production build and store approval. [Google Play submission](https://docs.expo.dev/submit/android/) · [Apple App Store submission](https://docs.expo.dev/submit/ios/)

## Verification in this workspace

The mobile TypeScript check, Expo native configuration check, and Android and iOS Metro bundle exports ran locally. Both Edge Functions passed Deno type checking and tests with simulated external services. A local Postgres-compatible test exercised member access, rotation, hourly targeting, duplicate suppression, photo completion, and proof deletion while preserving history.

Live Supabase deployment and signed device builds need your service accounts and credentials. Store submissions and physical-device push and camera tests remain pending.
