# AIO Tool Kit release builds

> **Works offline · Nothing goes to a server · Everything happens locally and stays locally on your device.**

Built with `./scripts/build_releases.sh`. The builds are not stored in git (see `.gitignore`);
publish them as GitHub Release assets.

| File | Platform | How to install |
| :--- | :--- | :--- |
| `AIOToolkit-android-<version>.apk` | Android 7+ | Open the file on the phone and allow "Install unknown apps" for the browser or Files app when asked. |
| `AIOToolkit-android-<version>.aab` | Android | Google Play Console upload. |
| `AIOToolkit-macos-<version>.dmg` | macOS (Apple Silicon) | Open the DMG and drag **AIO Tool Kit** to **Applications**. See "macOS first launch" below. |
| `AIOToolkit-ios-<version>-unsigned.zip` | iOS | Needs signing with an Apple ID before it can be installed; see "iOS" below. |
| `AIOToolkit-windows-<version>.zip` | Windows 10/11 x64 | Built on a Windows PC: unzip anywhere and run `toolkit.exe`. |

## Android

The APK is signed with the project's release key, so later versions install as updates.
A copy that was installed from an older build (signed with the debug key) has to be
uninstalled once before this one installs.

The release key lives outside the repo in `~/.aiotoolkit-signing/` (`aiotoolkit-release.jks`
and `key.properties` with its passwords); `android/key.properties` points at it.
**Back that folder up somewhere safe**: without it, no future version can be installed as an
update over this one, and Google Play will not accept updates.

Permissions are asked only when a feature needs them: storage on Android 10 and older when
saving the first file, notifications on Android 13+ when a background task starts, photos,
videos and music when an app reads a folder you picked, camera, microphone and location when
an app uses them. Saved files go to `Download/Toolkit/<App name>`.

## macOS first launch

Without an Apple Developer ID the app is signed locally (ad-hoc), so the first time macOS says
it "cannot verify the developer": **right-click the app → Open → Open** (or System Settings →
Privacy & Security → **Open Anyway**). After that it opens normally.

To ship a build that opens without that prompt, sign and notarize it with a Developer ID
(Apple Developer Program):

```bash
xcrun notarytool store-credentials aiotoolkit --apple-id <you@example.com> --team-id <TEAMID>
MACOS_SIGN_IDENTITY="Developer ID Application: <Name> (<TEAMID>)" \
MACOS_NOTARY_PROFILE=aiotoolkit ./scripts/build_releases.sh
```

## iOS

iOS only installs apps signed for your Apple account. In Xcode, open `ios/Runner.xcworkspace`,
choose your team under Runner → Signing & Capabilities (a free Apple ID works for your own
devices, for 7 days at a time), then either press Run with the iPhone connected, or build an
installable `.ipa`:

```bash
IOS_TEAM_ID=<TEAMID> IOS_EXPORT_METHOD=development ./scripts/build_releases.sh
```

Saved files appear in the Files app under **On My iPhone › AIO Tool Kit › <App name>**.
