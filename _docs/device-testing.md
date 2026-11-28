# Device testing: barcode scanner and photo capture

A step-by-step test for the barcode scanner (#25) and the live purchase photo camera (#26) on a real Android phone. Until now they were tested only with mocked camera modules. Written for a shop owner or tester: no coding, only the commands shown. This is issue #80; the issue stays open until the results table at the end is filled in.

This document is the protocol only. Nothing in it has been run on a phone yet: every result column starts as "Not tried".

## What is being tested

- The scanner is `BarcodeScanner` (`apps/mobile/src/components/BarcodeScanner`). It uses the `expo-camera` package, not `react-native-vision-camera` as the #25 task text said. The vision-camera compatibility check is replaced by check S6.
- The photo camera is `LiveCamera` (`apps/mobile/src/components/LiveCamera`). It uses `expo-camera`, `expo-location`, `expo-image-manipulator` and `expo-file-system`.
- These checks test the components. The screens around them are tested in #139 (Melchior), #141 (Makola photo flow and upload queue), #148 (POS scan to add) and #171 (Admin item scan). You do not need to repeat those here: a result recorded here may be cited there, and the other way round.

## Before you start

### Do these first

- The development build is installed on the phone: build it locally with the steps in the README section [Android dev build](../README.md#android-dev-build-85) (owner-verified in #85), or install a `preview` build (#188, steps in [`mobile-builds.md`](mobile-builds.md)). Part of this test cannot start before both are done.
- Use the `development` build ("FIFO Stock & POS (Dev)", package `com.fifostockpos.mobile.dev`). In the commands below this package name is used. If you test a `preview` build instead, use `com.fifostockpos.mobile.preview` and the app name "FIFO Stock & POS (Preview)".

### Which backend

- Local stack (the default for this test): the laptop runs `supabase start` and the app, on the same network as the phone. `10.0.2.2` works for emulators only, so a real phone needs the laptop's network address in the development build's settings. How to set the addresses before the build is in the README section [Android dev build](../README.md#android-dev-build-85).
- Or a preview build against a real backend, after #186.
- The scanner checks work with no backend at all; the checks that open a screen need to sign in, so they need one.

### Which account, per check

| Checks                      | Sign in as                                           | Screen to use                                                                        |
| --------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| S1 to S7                    | Admin (`admin@fifostockpos.test` on the local stack) | Items: add or edit an item, then the "Scan barcode" button next to the Barcode field |
| P1 to P8 (photo)            | Buyer (`buyer@fifostockpos.test` on the local stack) | Intake, then Makola: the camera opens as soon as the screen opens                    |
| S4 and S5 as an alternative | Buyer, Melchior screen                               | The "Scan barcode" button                                                            |

- On the local stack the seed passwords are in `supabase/seed.sql`. On production use a real staff account. Never write a password in the results.
- The Admin item screen puts the scanned number into the Barcode field, which is how you read what the scanner returned. The Makola screen shows the photo for review, then a form; you never need to submit the form for these checks (leaving the form without saving deletes the photo).

### What to bring

- Real shop products or labels with: an EAN-13 barcode, an EAN-8, a UPC-A (12 digits, common on imported goods), a UPC-E (short, 8 digits, small packs), and a Code 128 label (often on shelf or parcel labels).
- A QR code (on screen or paper) for the "ignored" check in S1.
- One creased label and one small label (S7).
- A handful of items with writing on the labels, for the photo (P1).
- A laptop with `adb` for P2 and P5 (Android platform tools, USB debugging on for the test only; switch it off again after, see the hardening list in [`mobile-builds.md`](mobile-builds.md)). Without `adb`, mark those parts "Not tried".
- Ideally two phones: one with a torch (S3) and one low-end phone (P8). The owner chooses the phones.

### Write this down first

| Item                       | Value |
| -------------------------- | ----- |
| Phone model                |       |
| Android version            |       |
| Phone RAM (needed for P8)  |       |
| Build (profile and date)   |       |
| Backend (local or preview) |       |
| Date                       |       |
| Tester                     |       |

## Rules for the session

- Do the checks in order. Make a note after each one, straight away, in the Result and Notes columns.
- Result is one of: Pass, Fail, or Not tried (and why).
- A defect is not fixed in the test session. Do not change code or settings of the app to make a check pass. Write down what you did and what you saw (a photo of the screen helps); the PM files a new issue for it after the run, as was done for #139 and #141. Link that issue in the Notes column when it exists.
- If something differs from what #25 and #26 assumed (for example a different barcode type), write that down too, as a comment on #80, so the docs can be corrected.
- No tokens, passwords or backend keys in the results. Only phone model, Android version, build, date and results.

## One session per phone

Do #139, #141, #148 and #171 in the same sitting so the phone is set up once:

| This protocol       | Can share a session with                                                              |
| ------------------- | ------------------------------------------------------------------------------------- |
| S1 to S4, S7        | #171 (Admin item scan), #148 (POS scan to add, cashier account), #139 (Melchior scan) |
| S5, P8 (permission) | #139 and #141 (they also start with the camera permission prompt)                     |
| P1 to P7            | #141 (Makola photo flow and upload queue)                                             |
| P3, P4              | #141 (the location prompt is part of the photo flow); do both together                |

The other "Verify ... on an Android device" issues are not camera related and are not part of this protocol.

## Special setups (Android Settings)

Menu names differ a little between phone makers. The steps use the usual wording; if you cannot find a menu, search for its name in Settings. Replace "the app" with "FIFO Stock & POS (Dev)".

### Camera permission denied

1. Open Settings, then Apps (on some phones "Apps and notifications", then "See all apps").
2. Tap the app, then Permissions, then Camera.
3. Choose "Don't allow" (on some phones "Deny").
4. Open the app again. For the checks, the camera screen shows the message about turning camera access on and an "Open settings" button.
5. To grant it again: tap "Open settings" in the app (it opens the app's settings page), tap Permissions, then Camera, then "Allow only while using the app". Switch back to the app with the Recents button or the back gesture.

First request, the dialog before any answer was given: Android shows it only when the permission has never been answered. To see it again, uninstall the app (long-press the icon, then Uninstall) and install the build again. Reinstalling removes the data on the phone: do it only on a test phone with nothing waiting to upload.

### Location permission and location services

Location permission (asked when the photo camera opens, the first time only):

1. Settings, Apps, the app, Permissions, Location.
2. Choose "Don't allow" to test denied, or "Allow only while using the app" to test granted. The first-open dialog choices are "While using the app", "Only this time" and "Don't allow"; to see the dialog again uninstall and reinstall, as above.

Location services off (the whole phone's location switched off, not just the app's permission):

1. Swipe down twice from the top of the screen to open Quick Settings and tap "Location" so it is off. Or: Settings, Location, switch "Use location" off.
2. Switch it back on after the check.

### Airplane mode

1. Swipe down twice from the top of the screen and tap "Airplane mode" so it is on. Or: Settings, Network and internet (or "Connections"), Airplane mode.
2. Check that the Wi-Fi and mobile data icons are gone. Some phones keep Wi-Fi on after airplane mode is switched on; turn it off by hand.
3. Switch airplane mode off after the check.

### Force-stop

1. Settings, Apps (or "See all apps"), the app.
2. Tap "Force stop", then OK.
3. Open the app again from its icon. Swiping the app away in Recents is not the same as a force-stop; use the steps above.

## The checks

Each table row is a check. Do the steps in "Do", compare with "You should see", and if it fails write down what is under "Write down if it fails".

### Scanner (S1 to S7)

#### S1. Five barcode formats scan; a QR code does not

|                        |                                                                                                                                                                                                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | Sign in as Admin. Open Items, add an item, tap "Scan barcode". Point the camera at an EAN-13 product. Repeat for EAN-8, UPC-A, UPC-E and Code 128 (tap "Scan barcode" again each time, and clear the field). Then point it at a QR code for a few seconds. |
| You should see         | Each of the five fills the Barcode field with the number printed on the label and the camera closes. The QR code does nothing: the camera stays open and the field stays empty.                                                                            |
| Write down if it fails | Which format, what the label is (product name), what the field showed (or that nothing happened), distance and lighting.                                                                                                                                   |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                    |

#### S2. A UPC-A label gives a 12-digit value

|                        |                                                                                                                                                                                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | Scan a UPC-A label (S1 setup). Count the digits in the Barcode field and compare them with the number printed under the barcode.                                                                                                                                            |
| You should see         | Exactly 12 digits, the same as the printed number, with no extra leading 0. The app asks the camera for `upc-a` and also `ean-13`, because some cameras report a UPC-A as an EAN-13 with a leading 0; the app removes that 0 again.                                         |
| Write down if it fails | The printed number and what the field showed. Also write down, if you can find out, whether the camera reported `upc-a` or `ean-13` with a leading 0. The screen does not show the camera's own type, so leave it blank if you cannot see it; the digit count is the check. |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                                     |

#### S3. Torch button

|                        |                                                                                                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | Open the scanner. Look for the "Torch off" button at the bottom right. Tap it, then tap it again.                                                                      |
| You should see         | The button reads "Torch on" and the phone's torch lights; tapping again reads "Torch off" and the torch goes out. A phone with no torch is optional: write "no torch". |
| Write down if it fails | Phone model, whether the button was missing, whether the label changed but the light did not.                                                                          |
| Result                 | Pass / Fail / Not tried                                                                                                                                                |

#### S4. Background and foreground

|                        |                                                                                                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | Open the scanner (Admin Items, "Scan barcode"). Press the Home button so the app goes to the background and wait 10 seconds. Look at the phone's camera indicator (a green dot on newer Android). Open the app again. Then point the camera at a barcode once. |
| You should see         | In the background the camera indicator is off. In the foreground the preview comes back by itself and the torch is off again. Pointing at a code gives one result, filling the field once, with no second scan of the same code.                               |
| Write down if it fails | Did the indicator stay on in the background, did the preview stay black or frozen, was the field filled twice.                                                                                                                                                 |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                        |

#### S5. Camera permission for the scanner

|                        |                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | On a fresh install (see "Camera permission denied", first request) open the scanner. Tap "Don't allow". Look at the screen. Tap "Open settings", grant Camera (steps above), and return to the app.                                                                                                                                                                   |
| You should see         | First, the Android permission dialog opens by itself, and the app shows "Waiting for camera access" behind it. After "Don't allow": "Camera access is turned off. Allow camera access in Settings to scan barcodes." with an "Open settings" button and a "Close" button. After granting and returning: the preview shows by itself, with no need to restart the app. |
| Write down if it fails | Which step: no dialog, no message, "Open settings" opens the wrong page or does nothing, the preview stays black after returning.                                                                                                                                                                                                                                     |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                                                                                                                               |

#### S6. The real scanner runs on the development build

|                        |                                                                                                                                                                                                    |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | On the installed development build, open the scanner and scan one product (any format from S1).                                                                                                    |
| You should see         | A live camera picture, and a scan result. The `expo-camera` scanner works on the development build with no crash and no red error screen. This replaces the old vision-camera compatibility check. |
| Write down if it fails | The exact message on a red or crash screen (photo of the screen), Android version, what you did just before.                                                                                       |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                            |

#### S7. Speed and reliability in shop lighting

|                        |                                                                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | In the shop, in normal lighting, scan five different products, then the creased label and the small label. For each, count the seconds from the camera opening to the field being filled (a watch is enough).                |
| You should see         | The normal labels scan in about 2 seconds or less when held steady; the creased and small labels scan, perhaps slower. Nothing wrong is accepted: a wrongly read number never appears, because a bad check digit is ignored. |
| Write down if it fails | For each code: the product or label, seconds, and the ones that failed or took more than 5 seconds. Say what you tried (closer, torch, better angle).                                                                        |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                      |

### Photo capture (P1 to P9)

Use the Buyer account and Intake, then Makola. The camera opens at once; the buttons are "Take photo" and "Cancel". After a photo is taken the review screen shows "Retake", "Use photo" and "Cancel".

#### P1. Photo size, readability and rotation

|                        |                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | Take a photo of a few items with labels in shop lighting. Tap "Use photo". Copy the file to a computer (see P2 for the `adb` commands) and look at its size in bytes and pixels (right-click, Properties, Details on Windows, or `exiftool photo.jpg`). Do it once holding the phone upright (portrait) and once sideways. |
| You should see         | The longest side is at most 1600 pixels and the file is at most 524288 bytes (512 KB). Labels in the picture are still readable. The portrait photo is upright, not turned sideways or upside down, and the sideways photo is right too.                                                                                   |
| Write down if it fails | Pixel size, file size in bytes, which labels were unreadable, which way the photo was turned.                                                                                                                                                                                                                              |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                                                                                    |

#### P2. No GPS in the saved file

|                        |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Do                     | Location permission granted. Take a photo, tap "Use photo", stay on the form. On the laptop run (Git Bash or Command Prompt; PowerShell can damage the file): `adb shell run-as com.fifostockpos.mobile.dev ls -l files/purchase-photos` to see the file name, then `adb exec-out run-as com.fifostockpos.mobile.dev cat files/purchase-photos/<name>.jpg > photo.jpg`. Open `photo.jpg` with `exiftool photo.jpg`, or Windows Properties, Details, and look for GPS. If `run-as` is refused, write "Not tried: adb cannot read the app folder". |
| You should see         | No GPS latitude, longitude or altitude fields in the file. (The location only travels in the result the app keeps with the photo, not in the picture.)                                                                                                                                                                                                                                                                                                                                                                                           |
| Write down if it fails | The GPS fields the viewer shows (you may write the tool's field names; do not paste real coordinates of the shop if you would rather not).                                                                                                                                                                                                                                                                                                                                                                                                       |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

#### P3. Location

|                        |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | Do each part and write the result of each in Notes. (a) Fresh install: open Makola; the location permission dialog shows when the camera opens. Choose "While using the app", take a photo. (b) Reinstall, choose "Don't allow", take a photo. (c) Reinstall, choose "Only this time", take a photo; close and reopen the app, open Makola: it asks again. (d) With permission granted and indoors, tap "Take photo" and time how long until the review screen shows. (e) Switch airplane mode on (see steps above), take a photo. (f) Take a photo outdoors with location on, then within 10 minutes go indoors, switch airplane mode on, and take another. (g) Switch Location services off (see steps above) and take a photo. |
| You should see         | (a) The review screen says "Location saved". (b) It says "Location not available. You can still use this photo." and the photo works. (c) Prompts again on the next open. (d) A fix, or the "Location not available" message, within about 5 seconds of tapping. (e) Still works: either "Location saved" or the "not available" message, and no crash. (f) The last known place is used if it is recent (within 10 minutes) and accurate (within 200 metres): "Location saved". (g) "Location not available", the photo still works, nothing crashes.                                                                                                                                                                            |
| Write down if it fails | The part letter, what the screen said, seconds taken, and whether the app crashed or hung.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

#### P4. The camera survives the location dialog

|                        |                                                                                                                                                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | On a fresh install, with Camera already allowed, open Makola. The location dialog appears over the camera. Answer it either way. Look at the camera.                                                                   |
| You should see         | The camera preview is live (it moves when you move the phone) and "Take photo" becomes usable. On some Android versions the dialog sends the app to the background for a moment; the preview must come back by itself. |
| Write down if it fails | Whether the preview was black or frozen, whether "Take photo" stayed greyed out, and what brought it back (nothing, leaving and re-entering the screen, restarting).                                                   |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                |

#### P5. The photo is kept in the right place

|                        |                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | Take a photo, tap "Use photo", stay on the form. Run `adb shell run-as com.fifostockpos.mobile.dev ls -l files/purchase-photos` (the file is there). Run `adb shell run-as com.fifostockpos.mobile.dev find cache -name "*.jpg"` (no file from this photo). Force-stop the app (see steps above), run the first command again, then open the app. Open the phone's Gallery or Google Photos and look for the photo. |
| You should see         | The photo file is in `purchase-photos/` under the app's files folder, before and after the force-stop, with a name ending `.jpg`. It is not in the cache folder. It is not in the Gallery or Photos app. What the app shows when you reopen it is also worth writing down (leftover photos are cleaned up later by #136).                                                                                           |
| Write down if it fails | Which place the file was in (or missing), and whether it showed in the Gallery.                                                                                                                                                                                                                                                                                                                                     |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                                                                                                                                                                             |

#### P6. No gallery, nothing shared in

|                        |                                                                                                                                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | Look at every button on the camera screen and the review screen. Then open the Gallery, pick a picture, tap Share and look for FIFO Stock & POS in the share list. Press and hold on the app screen to look for a paste or "pick image" option. |
| You should see         | Only "Take photo" and "Cancel" on the camera, and "Retake", "Use photo" and "Cancel" on the review. No gallery or "choose from photos" button anywhere. The app is not in the Share list for pictures.                                          |
| Write down if it fails | The button or the share entry you found, with a photo of the screen.                                                                                                                                                                            |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                         |

#### P7. Retake, cancel, ready and double tap

|                        |                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | (a) Open Makola and watch "Take photo" the moment the camera opens. (b) Tap "Take photo" twice very fast, then check `ls` of `purchase-photos` with `adb` (as in P5) to count files. (c) On the review screen tap "Retake" and check the folder again. (d) Take another photo and tap "Cancel" on the review screen; check the folder. (e) On the camera, tap "Cancel". |
| You should see         | (a) "Take photo" is greyed out until the camera picture shows, then usable. (b) One photo and one new file, not two. (c) The old file is gone after "Retake". (d) The file is gone after "Cancel". (e) The screen closes and no file remains.                                                                                                                           |
| Write down if it fails | The part letter, and the file count before and after.                                                                                                                                                                                                                                                                                                                   |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                                                                                                                                 |

#### P8. Camera permission for the photo camera, and low memory

|                        |                                                                                                                                                                                                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | (a) Fresh install, open Makola, answer the camera dialog "Don't allow". (b) Tap "Open settings", grant Camera, return. (c) On the low-end phone, take five photos in a row (Take photo, Retake, and so on). Write down the phone's RAM (Settings, About phone).                                       |
| You should see         | (a) "Camera access is turned off. Allow camera access in Settings to take purchase photos.", with "Open settings" and "Cancel". (b) The preview shows by itself when you come back. (c) All five photos save with no crash, no "The photo could not be saved. Try again.", and no restart of the app. |
| Write down if it fails | The step, the message, the RAM, and whether the app closed on its own.                                                                                                                                                                                                                                |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                                                               |

#### P9. Expo Go (information only)

|                        |                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do                     | Optional. The app itself needs the development build, so this is only to correct the docs. On the laptop run `pnpm --filter mobile start`, then open the project in the Expo Go app from the Play Store on the phone. Write down whether the app starts at all, and whether the camera, location, image and file functions work. |
| You should see         | The docs say `expo-camera`, `expo-location`, `expo-image-manipulator` and `expo-file-system` run in Expo Go. If the whole app does not start in Expo Go (it uses other native modules), write "app does not start in Expo Go" and what the screen said; that is not a defect, it is a docs correction.                           |
| Write down if it fails | What the screen said, and which of the four modules did not work.                                                                                                                                                                                                                                                                |
| Result                 | Pass / Fail / Not tried                                                                                                                                                                                                                                                                                                          |

## Results table

Copy this table, add one row per check per phone, and fill it in. Then also paste the filled table as a comment on issue #80. Result is Pass, Fail or Not tried (with the reason in Notes). For a Fail, put the new issue number in Notes once the PM has filed it.

| Check | Phone | Android version | Tester | Date | Result | Notes |
| ----- | ----- | --------------- | ------ | ---- | ------ | ----- |
| S1    |       |                 |        |      |        |       |
| S2    |       |                 |        |      |        |       |
| S3    |       |                 |        |      |        |       |
| S4    |       |                 |        |      |        |       |
| S5    |       |                 |        |      |        |       |
| S6    |       |                 |        |      |        |       |
| S7    |       |                 |        |      |        |       |
| P1    |       |                 |        |      |        |       |
| P2    |       |                 |        |      |        |       |
| P3    |       |                 |        |      |        |       |
| P4    |       |                 |        |      |        |       |
| P5    |       |                 |        |      |        |       |
| P6    |       |                 |        |      |        |       |
| P7    |       |                 |        |      |        |       |
| P8    |       |                 |        |      |        |       |
| P9    |       |                 |        |      |        |       |

When every check has a result, comment on #80 with anything that differed from the #25 and #26 assumptions, so the docs can be corrected.
