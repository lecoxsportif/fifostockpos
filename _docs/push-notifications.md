# Low-stock push notifications

An Admin whose phone has the app installed gets a push notification when an active item falls below its reorder threshold, without opening the app. Tapping it opens the low-stock list (`/admin/stock/alerts`, #42). The push is a nudge; the list is the answer. Issue #61. Android only (iOS needs a paid Apple developer account and is not built).

The code is finished and tested against fakes. **Nothing is delivered until the owner completes the setup below**, because it needs your Firebase, Expo and Supabase accounts. Until then the app works as before, no Admin is asked for the notification permission, and the database only records the messages it would have sent.

## What happens

1. After sign-in, an active Admin's phone asks for the notification permission once. If allowed, the phone's Expo push token is stored on the server (`device_tokens`, one row per token). A Cashier or Buyer never registers a token and cannot store one (they may be asked for the permission for the stale-upload notification below, which is separate). If the Admin says no, nothing is stored and no error is shown.
2. When a stock decrease (sale, adjustment, merge) takes an active item from at-or-above its reorder threshold to strictly below it, the database writes one message (`push_outbox`) when that transaction commits. Stock 5 with threshold 5 sends nothing; stock 4 sends one. It uses the same rule as `admin_low_stock`.
3. The database queues one HTTP call (`pg_net`) to the Edge Function `low-stock-push`. The function sends the message through the Expo Push Service to every device of every active Admin, deletes tokens that Expo reports as invalid, and records the result in `push_outbox.result`.
4. While the item stays below its threshold nothing more is sent. When stock returns to at-or-above (for example a new approved batch) the item is re-armed, and a later fall sends again. Several items crossing in one transaction give one message ("3 items are low on stock").
5. Text: `Low stock` and `<name>: <n> <unit> left (reorder at <m>)`, or `<name>: out of stock`. It never shows cost, price, margin or a GHS amount.
6. On sign-out of an Admin the phone asks the server to delete its token row.

A failing push (service down, key missing, Expo error) never affects the sale or stock change: the database catches every error in its triggers and the HTTP call is queued and sent after commit by `pg_net`.

## Stale-upload notification (Cashier and Buyer, #163)

A Cashier or Buyer whose phone holds something that has waited in the upload queue longer than the stale limit (`SYNC_STALE_AFTER_HOURS`, the rule of the in-app warning, #35) gets a notification, even with the app closed. It opens the sync details (`/sync-status`). This notification is local: the phone schedules it itself (one, id `sync-stale`, Android channel `Upload reminders`), so it needs none of the owner setup below (no Firebase, EAS credentials, push token or Supabase secrets) and no server. The permission is asked once, the first time something is queued for a Cashier or Buyer, never at sign-in and never for an Admin; if it is refused nothing is scheduled and the in-app warning still works. Sign-out cancels it. It is not shown while the app is open. The code is tested against a fake notifier; real delivery (app closed, restart, Doze, battery saver) is checked on a phone in #248. Repeat reminders and telling the owner are #249.

## Owner setup

Do these in order. Nothing here goes into the repository; every key stays in the service that needs it.

### 1. Firebase project and FCM V1 key

1. Create a Firebase project (console.firebase.google.com). Google Analytics is not needed.
2. Add an Android app for each build you use, with exactly these package names: `com.fifostockpos.mobile` (production), `com.fifostockpos.mobile.preview`, `com.fifostockpos.mobile.dev`. Download the `google-services.json` of each (or one file that holds all three apps).
3. Project settings, Service accounts, "Generate new private key". This is the FCM V1 service account key (a JSON file). Keep it private; do not commit it.

### 2. EAS credentials

All commands from `apps/mobile`, as in [`mobile-builds.md`](mobile-builds.md). This needs #188 (Expo account, `eas init`) done first.

1. `npx eas-cli init` gives the real EAS project id. Put it into `UPDATES_URL` in `apps/mobile/app.config.ts` (the part after `https://u.expo.dev/`). The same id is what push tokens are issued for (`extra.eas.projectId`); while it is still the all-zero placeholder the app does not ask for the notification permission at all.
2. Upload the FCM V1 key: `npx eas-cli credentials`, choose Android, the build profile, "Google Service Account", "Manage your Google Service Account Key for Push Notifications (FCM V1)", and upload the JSON from step 1.3.
3. Give each build its `google-services.json` as an EAS file environment variable (it is not in git; `.gitignore` lists it):
   `npx eas-cli env:create --name GOOGLE_SERVICES_JSON --type file --value ./google-services.json --visibility secret --environment development --environment preview --environment production`
   `app.config.ts` reads `GOOGLE_SERVICES_JSON` and passes it to the Android build. Without it the build still works, just without push.
4. Optional, for extra Expo push security: create an Expo access token (expo.dev, Account settings, Access tokens) and keep it for step 4.4.

### 3. New native build

`expo-notifications` is a native module, so the change cannot reach phones through an EAS Update. Make a new build of each profile you want (`npx eas-cli build --profile preview --platform android`, see [`mobile-builds.md`](mobile-builds.md)) and reinstall it. Raise `version` in `app.config.ts` for this build: the update runtime policy is `appVersion`, so older installs keep receiving only updates made for them. An old build without the module keeps working; it just never registers.

### 4. Supabase

1. Apply the migration `20261125000000_low_stock_push.sql` through the normal deploy ([`deploy.md`](deploy.md)). It creates the `device_tokens`, `low_stock_state` and `push_outbox` tables, the triggers, and enables the `pg_net` extension (Database, Extensions in the dashboard shows it; enable it there if the migration could not).
2. Database Webhooks are not used: the call is made by `pg_net` from a trigger. `pg_net` must be enabled and its background worker running (it is on hosted Supabase when the extension is enabled).
3. Store the two Vault secrets in the SQL editor, with your project reference and a long random value (for example 40 random characters; keep the same value for step 4.4):

   ```sql
   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/low-stock-push', 'low_stock_push_url');
   select vault.create_secret('<the shared secret>', 'low_stock_push_secret');
   ```

   Until both exist the database records messages in `push_outbox` and sends nothing.

4. Set the function secrets and deploy it. The function is called with the shared secret, not a user token, so it is deployed without JWT verification (`supabase/config.toml` already says so):

   ```
   supabase secrets set LOW_STOCK_PUSH_SECRET=<the shared secret>
   supabase secrets set EXPO_ACCESS_TOKEN=<optional Expo access token>
   supabase functions deploy low-stock-push --no-verify-jwt
   ```

   The production deploy workflow deploys only `admin-users`; this function is deployed by hand (or add it to the workflow when you want it automatic). `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by the platform.

### 5. Check it on a real phone

Record the outcome in a comment on #61 (the issue asks for it because Jest cannot prove delivery):

1. Install the new Preview or Dev build on an Android phone, sign in as an Admin, allow notifications.
2. In the SQL editor, `select count(*) from device_tokens;` shows one row for that Admin.
3. Take an item that has a threshold above 0 and stock just above it (for example stock 6, threshold 5) and sell 2 on a Cashier phone, or adjust its stock as an Admin. The Admin phone shows "Low stock" with the text above, with the app closed, in the background and open.
4. Tap it: the app opens the low-stock list. Repeat signed out: sign-in appears first and then the list.
5. Sell one more of the same item: no second push. Add stock above the threshold (approve a batch), then sell down again: a new push.
6. Sign out on the Admin phone: the `device_tokens` row is gone.

If nothing arrives, look at `select id, title, body, dispatch_request_id, sent_at, result from push_outbox order by id desc limit 5;` (no `dispatch_request_id` means the Vault secrets or the `pg_net` extension are missing), `select * from net._http_response order by id desc limit 5;` (the answer of the function) and the function logs in the dashboard.

## Not covered, and limits

- Expo push receipts are not polled: a token is deleted when Expo's immediate answer says `DeviceNotRegistered`; a failure reported only later in a receipt is not seen. A stale token costs nothing but one failed send.
- A phone that signs out while offline keeps its token row until it registers or signs out again; a different Admin signing in on that phone takes the token over. A Cashier signing in on the phone does not remove it. Remove old rows by hand if a phone is lost (`delete from device_tokens where token = ...`).
- If the push service is down the message stays in `push_outbox` with no `sent_at`; it is not retried automatically.
- The Admin dashboard (web) does not notify (#211); mute and daily digest are #212.

## What is stored and where the secrets are

- Stored: one Expo push token per Admin phone (`device_tokens`: user, token, platform, times), readable only by that Admin. A token is a pseudonymous address of a phone, not a personal detail.
- The Expo push token and the message text pass through Expo's service. The message has the item name and quantities, no money.
- Secrets: the FCM key lives in EAS credentials, `google-services.json` in an EAS file variable, the shared secret in Supabase Vault and in the function secrets, the optional Expo access token in the function secrets. None is in the repository or in the app bundle (tests check this).
