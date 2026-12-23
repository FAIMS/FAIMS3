# FAIMS3 Mobile App

This project contains the code for the FAIMS3 mobile app.

Contact [info@faims.edu.au](mailto:info@faims.edu.au) to enrol to try out the software.

## Capacitor configuration

Capacitor config is generated at prebuild from `capacitor.config.dist.json` into
gitignored `capacitor.config.json` (via `bin/generateCapacitorConfig.sh` /
`pnpm run generate-capacitor-config`, also invoked by `runconfig`). App name and
id come from `VITE_NATIVE_CAPACITOR_NAME` / `VITE_APP_ID`; the phone launcher uses
`VITE_NATIVE_SELECTOR_TITLE`. WebView inspection
(`android.webContentsDebuggingEnabled` and `ios.webContentsDebuggingEnabled`)
comes from `VITE_WEB_CONTENTS_DEBUGGING_ENABLED` (`app.security.webContentsDebuggingEnabled`
in the build config). Local development sets that true; production must leave it
false, because an attached inspector can read tokens and records.
The generator also writes the Android `screen_capture_blocked` boolean resource
from `VITE_SCREEN_CAPTURE_BLOCKED` (`app.security.screenCaptureBlocked`). It defaults to false, so screenshots stay
allowed until a deployment sets it true. Android then blocks screenshots,
recording, and the recents thumbnail. The setting has no effect on iOS.
ADB live-reload uses `CAP_ANDROID_ADB_FORWARD` /
`CAP_SERVER_URL` (see `adb-guide.md`).

The config is JSON because Capacitor v7 could not load a `capacitor.config.ts`
under TypeScript 7. Capacitor v8 can, so a `capacitor.config.ts` that reads env
directly could replace this generate-from-dist step.

## Native build requirements

Capacitor v8 needs at least:

| Tool           | Minimum                             |
| -------------- | ----------------------------------- |
| Xcode          | 26.0 (iOS deployment target 15.0)   |
| Android Studio | 2025.2.1 (minSdk 24, compileSdk 36) |
| JDK            | 21                                  |

Capacitor packages must share a major version. After changing one, run
`npx cap sync` in `app/` and commit the regenerated `Podfile`, `Podfile.lock` and
`capacitor.settings.gradle`: they contain versioned `node_modules` paths. On
macOS, `cap sync` also runs `pod install`, which updates `Podfile.lock`.

Do not run `npx cap migrate`. It does not support monorepos, and it would replace
the custom iOS view controller that registers our local plugins.
