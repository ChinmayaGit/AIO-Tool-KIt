# AIO Tool Kit release builds

Built with Flutter on macOS. Regenerate with:

```bash
./scripts/build_releases.sh
```

The builds are not stored in git (see `.gitignore`); publish them as GitHub Release assets.

| File | Platform | Notes |
| :--- | :--- | :--- |
| `AIOToolkit-macos-arm64.zip` | macOS (Apple Silicon) | Unzip → `AIO Tool Kit.app` |
| `AIOToolkit-android.apk` | Android | Install directly (sideload) |
| `AIOToolkit-android.aab` | Android | Google Play upload (needs a release signing key) |
| `AIOToolkit-ios-unsigned.zip` | iOS | Unsigned app; sign it in Xcode before installing on a device or uploading |
| `AIOToolkit-windows-x64.zip` | Windows | Built on a Windows PC; see `Windows-build-instructions.txt` |
