# Native secure storage: research only

No plugin is installed, no lockfile change, and no native project change
belongs with this note. The browser work (HttpOnly refresh cookie, memory-only
access token) does not depend on it. Android and iOS keep today's refresh
token in IndexedDB until a later, separate change.

FAIMS app Capacitor is `@capacitor/core` `^7.2.0`. Android `minSdkVersion` is
24 (`app/android/variables.gradle`). Sources below were read from the plugin
repositories or the published npm tarball, not from READMEs alone. Checked
November 2026.

## Recommendation

Evaluate `@aparajita/capacitor-secure-storage` **7.1.6** (MIT) in a follow-up
that is allowed to touch native code. Do not install it in the cookie-auth
change.

It is the only candidate that both publishes a Capacitor 7 line and, in the
code that ships in that line, encrypts with AES-GCM under an Android Keystore
key and does not fall back to plaintext. iOS uses KeychainSwift. iCloud
Keychain sync is a separate call (`setSynchronizeKeychain`) and must stay off.

7.1.6 depends directly on `@capacitor/core`, `@capacitor/android`,
`@capacitor/ios`, and `@capacitor/app` at `^7.4.4` (not as a peer). The field
app is on `^7.2.0` (`^7.0.1` for `@capacitor/app`), so adopting it is a
Capacitor minor bump, not a drop-in.
The 8.0.x line is Capacitor 8 and is out of range until the app moves.

## What to store, later

On **native only**, the refresh token (and nothing else that CouchDB sync
needs in JavaScript). The access token stays readable to the JS context
because PouchDB still sends it as a bearer credential. That split is the same
judgement as the browser design.

The browser build must not call the plugin. `IS_WEB_PLATFORM` already selects
the cookie path.

## Evidence

| Candidate                                                                             | Capacitor                                   | Where the secret sits                                                                                                                                                                                                                                                                                                                                                                                           | Verdict                                                                                                               |
| ------------------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `@aparajita/capacitor-secure-storage` 7.1.6                                           | Direct dep `@capacitor/*` `^7.4.4`          | Android: AES/GCM/NoPadding, key from `AndroidKeyStore`, ciphertext in `SharedPreferences` `WSSecureStorageSharedPreferences` (`SecureStorage.java` in the 7.1.6 tarball). iOS: KeychainSwift. `access` is optional; omitted calls pass `nil` through. Sync is explicit.                                                                                                                                         | **Evaluate.** No plaintext fallback in the Java that was read. No `setUserAuthenticationRequired`.                    |
| `capacitor-secure-storage-plugin` 0.12.0 (Capacitor `>=7`) / 0.13.0 (Capacitor `>=8`) | 0.12.0 matches today's major                | Android `PasswordStorageHelper.java` (master, 0.13.0): RSA/ECB/PKCS1Padding, ciphertext in `SharedPreferences` `cap_sec`. If Keystore init fails, it **replaces** the implementation with base64 in the same prefs file. iOS `SecureStoragePlugin.swift`: SwiftKeychainWrapper service `cap_sec`, accessibility `afterFirstUnlock`. Items are not removed on uninstall; the README tells the app to clear them. | **Reject for refresh tokens.** The silent base64 fallback stores the token in plaintext whenever Keystore init fails. |
| Capawesome Secure Preferences                                                         | Docs: plugin 0.4.x requires Capacitor `>=8` | Docs: AES-256-GCM, Keystore key, ciphertext in `CAPAWESOME_SECURE_PREFERENCES.xml`; iOS Keychain `kSecAttrAccessibleWhenUnlocked`; no iCloud sync. Package was not on the public npm registry under `@capawesome/capacitor-secure-preferences` or `@capawesome-team/capacitor-secure-preferences`.                                                                                                              | **Not for Capacitor 7.** Re-read the published source if FAIMS moves to Capacitor 8.                                  |
| Ionic Secure Storage / Identity Vault                                                 | Private registry                            | Not readable from here. Ionic's commercial plugins sunset 31 December 2027.                                                                                                                                                                                                                                                                                                                                     | **Reject.** Unavailable on the public registry and on a published end date.                                           |
| `@capacitor/preferences` and any UserDefaults / SharedPreferences wrapper             | Current                                     | Plain preferences.                                                                                                                                                                                                                                                                                                                                                                                              | **Reject.** Not a secret store.                                                                                       |
| Hand-rolled Keystore + Keychain                                                       | n/a                                         | Would be AES-GCM and Keychain with an explicit accessibility and no fallback. `EncryptedSharedPreferences` is deprecated upstream.                                                                                                                                                                                                                                                                              | **Defer.** More code to own than 7.1.6, for the same shape of store.                                                  |

`@capacitor-community` has no `secure-storage` package on npm.

## Effort if the follow-up is approved

1. Bump the app's Capacitor 7 packages to at least 7.4.4 and install
   `@aparajita/capacitor-secure-storage@7.1.6`. Confirm a single copy of
   `@capacitor/core` is hoisted.
2. Native persist only: write the refresh token through the plugin; keep the
   access token in memory; leave project data in IndexedDB.
3. On logout and on disable, `remove` the key. Decide whether iOS should also
   clear on first launch after reinstall (Keychain entries survive uninstall).
4. Pass an explicit Keychain access value (`accessibleWhenUnlockedThisDeviceOnly`
   unless background sync must read the token while the device is locked).
   Do not call `setSynchronizeKeychain`.
5. Migrate any refresh token already in `faims-auth-db`, then delete it from
   IndexedDB. Do not migrate on the web build.
6. Device tests: Android Keystore present, iOS Keychain read after relaunch,
   token absent from IndexedDB and from Android backup of the prefs file.

## Open questions

- Should a refresh token survive reinstall? iOS Keychain will unless the app
  clears it; Android Keystore keys generally do not.
- Does offline sync run while the device is locked? That chooses Keychain
  accessibility. `afterFirstUnlock` (`capacitor-secure-storage-plugin`'s
  hard-coded value) is weaker than `whenUnlocked`.
- Android Auto Backup may include the ciphertext prefs file. The Keystore key
  does not leave the device, so another device cannot decrypt it. Confirm the
  backup rules anyway.
- A rooted device or a compromised WebView can still ask the plugin for the
  value while the app is unlocked. This raises the bar above IndexedDB; it
  does not make the refresh token unreadable to the app itself.
