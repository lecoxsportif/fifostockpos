# Mobile builds and distribution

How the staff-phone app (Android) is built, installed, updated and rolled back, and what to do when a phone is lost. Written for a shop owner: no coding is needed except typing the commands shown. The steps that need your Expo account are collected in issue #188.

## The three profiles

The same code is built in three flavours. They have different package names, so all three can be installed side by side on one phone.

| Profile       | App name                   | Package name                      | EAS environment | Update channel |
| ------------- | -------------------------- | --------------------------------- | --------------- | -------------- |
| `development` | FIFO Stock & POS (Dev)     | `com.fifostockpos.mobile.dev`     | `development`   | none           |
| `preview`     | FIFO Stock & POS (Preview) | `com.fifostockpos.mobile.preview` | `preview`       | `preview`      |
| `production`  | FIFO Stock & POS           | `com.fifostockpos.mobile`         | `production`    | `production`   |

- `production` is what the shop uses. `preview` is for trying a build before it goes to the shop. `development` is for developers. The supported way to make it is the local `npx expo run:android`, see "Android dev build" in the [README](../README.md#android-dev-build-85). Building it on EAS also needs `expo-dev-client`, which is not added, so that route is not usable yet.
- All three are Android APK files for internal distribution (distribution stays internal; decision recorded in #64). The settings live in `apps/mobile/eas.json` and `apps/mobile/app.config.ts`.
- If the build variant is missing or unknown, the app is built as `development`, never as `production`.
- The backend addresses are not in the repository. Each EAS environment holds `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` and `EXPO_PUBLIC_POWERSYNC_URL` (see [`deploy.md`](deploy.md), "App configuration"; placeholders are in `apps/mobile/.env.production.example`). `preview` and `production` builds refuse to start if the Supabase or PowerSync address is not `https://`.
- A development build prints one line at start, for example `[backend] variant=development supabase=10.0.2.2:54321 powersync=10.0.2.2:8080`. It shows hosts only, never a key, and nothing is printed in preview or production.

All commands are run from the `apps/mobile` folder with `npx eas-cli ...` (EAS CLI is not installed in the repository).

## Where the owner steps begin (#188)

Creating the Expo account and project, `npx eas-cli login`, `npx eas-cli init`, entering the EAS environment variables, the first real build and the first test on a phone are done by the owner and tracked in #188. Everything below assumes that is done.

After the first install, the camera and scanner are checked on a real phone with [`device-testing.md`](device-testing.md) (#80).

## Install on a shop phone

1. Open the build link (or scan its QR code) on the phone. EAS shows it after a build and on the build page.
2. Download the file. Android asks to allow installs from this source (the browser or the app you opened the link in). Allow it for this one install only.
3. Install, then open the app and sign in.
4. Switch "install unknown apps" off again for that source (see hardening below).

A newer build installs over the old one the same way; the data on the phone is kept.

## Push an update (EAS Update)

An update changes the app without a new install. The app uses the `expo-updates` package. The commands below take effect only on phones with a build made after the owner's `eas init` (#188) put the real project id into `app.config.ts` (`UPDATES_URL`, a placeholder until then).

```
npx eas-cli update --channel preview --message "what changed"
npx eas-cli update --channel production --message "what changed"
```

- Try it on `preview` first, then publish the same change to `production`.
- A phone downloads the update in the background and applies it the next time the app is started (close it fully and open it again).
- A phone only receives updates for its own channel and its own app version, so a preview build never gets a production update and the reverse.
- To see which update a phone runs: the EAS build page for the build, and `npx eas-cli update:list --branch production`. (There is no screen in the app for it.)

What an update may contain: JavaScript and images only. Anything that needs new native code, a new permission or a new package needs a new build.

Backend first: if an update expects a newer database schema or sync configuration than production has, that is a mistake. Deploy the backend first (#47, [`deploy.md`](deploy.md)).

Offline phones: a phone with no connection keeps running its old version until it is online and the app is restarted.

## Roll back

- Bad update: republish the previous update, or go back to the version built into the app:

  ```
  npx eas-cli update:republish --channel production --destination-channel production
  npx eas-cli update:rollback
  ```

  `update:republish` asks which earlier update to publish again; `update:rollback` asks to return to the embedded version. Both ask questions on screen.

- Bad build (not update): install the previous build from its link, the same way as a normal install. A build never goes back by itself.

## Lost or stolen phone

1. Deactivate the user in the Admin screen (#44). This stops sync and sign-in for that person.
2. What this does not cover: records that were not yet uploaded stay on the phone until it connects or the app signs out. There is no remote wipe; it was decided not to build one (#77), so rely on deactivating the user and the hardening checklist below. Recovering a phone that holds another user's unsent records is #133.

## Hardening a till phone

- [ ] Screen lock on, with a short auto-lock time
- [ ] Date, time and time zone set to automatic (offline sale times use the phone clock)
- [ ] "Install unknown apps" switched off again after the install; Google Play Protect on
- [ ] USB debugging off
- [ ] No gallery or file-manager shortcut on the home screen
- [ ] Storage encryption on (the default on current Android)
- [ ] System updates kept up to date
- [ ] No other apps installed

Blocking other app installs by policy would need a managed device; it was decided not to build device management (#77). Do the checklist by hand on each phone and review it now and then.

## iOS

Android only, decided in #79. iOS is not built and not tested here; staff use Android phones, and the shop issues one to anyone without one. The decision and when to revisit it are in [`tasks.md`](tasks.md). If it is revisited, it would need a paid Apple developer account and each iPhone registered for internal builds; the app identifiers are already set for it.
