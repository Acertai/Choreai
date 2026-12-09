# ChoreAI

A private, installable app for one household. Admins create chores and set their instructions, completion rules, timing, and rotation in the app. Chores can follow the shared household order or use a custom lineup. Each roommate sets their own reminder preferences for each chore.

- Kitchen is a daily rotation. Upload a photo and get two approvals from the other roommates to complete the turn.
- Trash hands off when the assignee marks it done or uploads a photo. The new assignee's first reminder is three household calendar days after that completion.
- Photos expire seven days after upload. Completion and review history remain available.

[Custom chores design](docs/superpowers/specs/2026-12-08-choreai-custom-chores-design.md) · [Kitchen and Trash rules](docs/superpowers/specs/2026-12-07-choreai-rotation-design.md) · [Project decision log](DECISIONS.md)

## Set up a local prototype

1. Start Docker and run `npx supabase start` from this project. Use a separate local project ID if an earlier ChoreAI stack already exists. The migration chain supports a new database and an upgrade from the Kitchen and Trash schema on the review branch. Review any older hosted project's data and migration history before choosing a rollout.
2. In local Supabase Studio, create four confirmed test accounts using the addresses in [members.sql](supabase/setup/members.sql), or replace the four example addresses with your own test accounts. Run the file in the local SQL editor. It sets the shared order to Dhaivat → Drashya → Shubh → Manav and grants Shubh and Dhaivat admin access.
3. Start the local photo function with `npx supabase functions serve submit-photo`. Copy [.env.example](.env.example) to `.env` and set the local API URL and publishable key reported by `npx supabase status`. Use an address reachable from the development phone or emulator.
4. Sign in as a test admin. Under **Settings**, choose the first roommate for Kitchen and Trash or select **New chore**. Review the setup before saving. Sign in as each roommate to choose their reminder preferences and exercise their turns.

Before a household rollout, use a fresh backend with the same schema. Deploy `submit-photo` and `send-reminders`. Keep the admin key and `CHORE_CRON_SECRET` on the backend. Set matching `chore_cron_secret` and the backend URL `chore_project_url` in Supabase Vault, then install [schedule.sql](supabase/setup/schedule.sql). It checks for due pushes and expired photos every five minutes. [Supabase CLI and local development](https://supabase.com/docs/guides/local-development/cli/getting-started) · [Edge Function quickstart](https://supabase.com/docs/guides/functions/quickstart)

## Test from VS Code

Open this project folder in VS Code and select **Terminal → New Terminal**. With Node 26 and pnpm installed, run `pnpm install --frozen-lockfile`, `pnpm typecheck`, and `pnpm test`. The mobile checks workflow runs the same checks in GitHub Actions.

- **Android** — Install Android Studio and the Android SDK. Create and start a virtual device in Device Manager, then run `pnpm android` in the VS Code terminal. [Android emulator setup](https://docs.expo.dev/workflow/android-studio-emulator/)
- **iOS on a Mac** — Install Xcode and an iOS Simulator runtime, then run `pnpm ios` in the VS Code terminal. Expo builds for a simulator by default when one is available. [iOS Simulator setup](https://docs.expo.dev/workflow/ios-simulator/) · [Expo local builds](https://docs.expo.dev/guides/local-app-development/)

If the first iOS build reports that Expo could not install CocoaPods, install it with Homebrew using `brew install cocoapods`. Open a terminal that can find `pod`, run `pod --version` to verify it, then run `pod install` from the generated `ios` folder. Return to the project folder and rerun the iOS build. This also addresses the Pods manifest error that follows a failed CocoaPods install. [Homebrew installation](https://docs.brew.sh/Installation) · [CocoaPods formula](https://formulae.brew.sh/formula/cocoapods)

These commands install a development build and start Metro. After the first build, run `pnpm start` to reopen Metro. Import a sample image into the simulator or emulator to test the photo library.

Rebuild the native app after upgrading to encrypted session storage. Existing users sign in again once.

In **Settings**, each chore has its own reminder controls. Use the household default or choose your own time. You can set a repeat interval or mute reminders independently for each chore. Times use `America/Phoenix`. Approval alerts are separate from reminders about your turn. Pending reviews also appear on Today. **History** loads completed turns one page at a time.

Follow the push setup below to verify background notifications. Android emulators need Google Play services for this test. For a final check, test camera capture and push delivery on the household’s actual phones. [Expo push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/)

## Install the web app

Use `pnpm web` to preview locally. To share it with the household:

1. Set up the Supabase backend above with the full migration chain. Generate one Web Push key pair with `npx web-push generate-vapid-keys --json`. Set `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY`, and `WEB_PUSH_SUBJECT` (a real contact such as `mailto:your-address@example.com`) in the Edge Function secrets. Keep the key pair stable for existing installs.
2. Set `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `EXPO_PUBLIC_WEB_PUSH_KEY` (the matching public VAPID key only) for the web build. Run `pnpm build:web` and publish `dist/` at the root of an HTTPS site, such as a Vercel project. [Expo web publishing](https://docs.expo.dev/guides/publishing-websites/#vercel)
3. On iPhone (iOS 16.4 or later), open the link in Safari and select **Share → Add to Home Screen**. On Pixel, open the same link in Chrome and select **Install app** or **Add to Home screen** from the browser menu. Open ChoreAI from its icon, sign in, and select **Enable reminders** in **Settings**. [Apple Web Push requirements](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)

## Build and test on phones

1. Install Node and pnpm, then run `pnpm install --frozen-lockfile` and `pnpm typecheck`.
2. Create or link an Expo EAS project with `eas project:init`. Set its ID as `EXPO_PUBLIC_EAS_PROJECT_ID` in the local build environment. If EAS cannot write to the TypeScript app config, copy the project ID from the dashboard into that environment variable. Set the `EXPO_PUBLIC_*` values in the corresponding EAS project environments for cloud builds. [Expo build setup](https://docs.expo.dev/build/setup/)
3. For Android, register the package ID in Firebase, provide the downloaded Android configuration through `GOOGLE_SERVICES_JSON`, and add the FCM v1 credentials in Expo. For iOS, configure the App ID, signing, and APNs credentials in your Apple Developer account and Expo. If you turn on Expo's enhanced push security, set `EXPO_ACCESS_TOKEN` as a **Supabase Edge Function secret**. [Expo push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/) · [Expo push security](https://docs.expo.dev/push-notifications/sending-notifications/#additional-security)
4. Create development builds with `eas build --profile development --platform all`, or run `pnpm android` with an Android SDK and `pnpm ios` with Xcode and iOS signing. For development clients running against Metro, start it with `pnpm start`. Expo Go is unsuitable for verifying this app's remote notifications. [Expo push FAQ](https://docs.expo.dev/push-notifications/faq/)
5. Test with the household’s four accounts. Upload Kitchen proof and check that the other three accounts get an approval alert, tapping it opens the review, and two different approvals advance the turn once. Check Today with phone notifications disabled. Try camera and library uploads, both Trash completion actions, and background reminders on the intended phones.

## Prepare the store release

- Use eligible developer accounts to sign and upload. The normal US fees are **$99 per year for Apple** and **$25 once for Google Play**. New personal Google Play accounts generally need a closed test with at least 12 testers opted in continuously for 14 days before applying for production access. The four household accounts alone fall short of that threshold. [Apple Developer Program](https://developer.apple.com/programs/) · [Play Console enrollment](https://support.google.com/googleplay/android-developer/answer/6112435) · [Google Play closed testing](https://support.google.com/googleplay/android-developer/answer/14151465)
- Deploy a second Supabase project with the same schema and functions for review. Seed fictional accounts and sample chores, using fictional display names in the roster script. Set `EXPO_PUBLIC_REVIEW_SUPABASE_URL` and `EXPO_PUBLIC_REVIEW_SUPABASE_PUBLISHABLE_KEY` in the production build environment. The sign-in screen then offers **Use review account**. Provide reviewer credentials for the admin and an assignee through the store portals. [Apple review information](https://developer.apple.com/help/app-review/before-submitting-for-review/complete-review/) · [Google Play sign-in details](https://support.google.com/googleplay/android-developer/answer/15748846)
- Publish an accurate privacy policy with the owner's support contact and set `EXPO_PUBLIC_PRIVACY_URL`. Describe the account information, registered push tokens, chore history, household-only proof viewing, and photo removal seven days after upload. Prepare screenshots, store privacy disclosures, and the listing details before signing the production build. [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) · [Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469)
- Build the signed releases with `eas build --profile production --platform all`. Use the Play Console and App Store Connect to upload and submit for their respective reviews. App Store publication requires a signed production build and store approval. [Google Play submission](https://docs.expo.dev/submit/android/) · [Apple App Store submission](https://docs.expo.dev/submit/ios/)

## Verification

Use `pnpm test` and `pnpm typecheck` for the app. Type-check both Edge Function entry points with Deno, and run the notification tests with simulated push providers.

```bash
deno check --no-lock --node-modules-dir=none supabase/functions/submit-photo/index.ts supabase/functions/send-reminders/index.ts
deno test --no-lock --node-modules-dir=none --allow-env supabase/functions/send-reminders/index.test.ts
```

Run the `*.test.sql` assertions in [supabase/tests](supabase/tests) against a fresh, disposable local database after applying the full migration chain. Run `configurable_chores_upgrade.sql` separately on an empty disposable Supabase database with its Auth schema and roles already present. It applies the review branch migrations, seeds a populated household, and then applies and verifies the configurable-chores migration. Use `psql -X -v ON_ERROR_STOP=1` for both. The concurrency fixtures need a PostgreSQL owner who can install `dblink` and connect through the server's local Unix socket.

The prototype was verified with four local Supabase Auth accounts, a JPEG upload through the photo function, and a fake Expo provider. Physical-device notifications, native camera access, and store submission remain separate checks.
