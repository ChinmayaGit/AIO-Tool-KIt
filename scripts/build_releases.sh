#!/usr/bin/env bash
# Build AIO Tool Kit release files into ./releases
#
# Optional signing (each step falls back to an unsigned / self-signed build without it):
#   Android  android/key.properties → release keystore (see releases/README.md)
#   macOS    MACOS_SIGN_IDENTITY="Developer ID Application: Name (TEAMID)"
#            MACOS_NOTARY_PROFILE=<profile saved with `xcrun notarytool store-credentials`>
#   iOS      IOS_TEAM_ID=<Apple team ID>   IOS_EXPORT_METHOD=development|ad-hoc|app-store (default development)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/releases"
mkdir -p "$OUT"
cd "$ROOT"
VERSION="$(grep '^version:' pubspec.yaml | sed 's/version: *//; s/+.*//')"
flutter pub get

if [[ "$(uname -s)" == "Darwin" ]]; then
  echo "==> macOS $VERSION"
  flutter build macos --release
  MAC_APP="$ROOT/build/macos/Build/Products/Release/AIO Tool Kit.app"
  if [[ -n "${MACOS_SIGN_IDENTITY:-}" ]]; then
    codesign --force --deep --options runtime --timestamp \
      --entitlements "$ROOT/macos/Runner/Release.entitlements" -s "$MACOS_SIGN_IDENTITY" "$MAC_APP"
  else
    # Self-signed (ad-hoc): runs here; other Macs ask once (right-click → Open).
    codesign --force --deep -s - "$MAC_APP"
  fi
  codesign --verify --deep --strict "$MAC_APP"
  DMG="$OUT/AIOToolkit-macos-$VERSION.dmg"
  STAGE="$(mktemp -d)"
  ditto "$MAC_APP" "$STAGE/AIO Tool Kit.app"
  ln -s /Applications "$STAGE/Applications"
  rm -f "$DMG"
  hdiutil create -quiet -volname "AIO Tool Kit $VERSION" -srcfolder "$STAGE" -ov -format UDZO "$DMG"
  rm -rf "$STAGE"
  if [[ -n "${MACOS_SIGN_IDENTITY:-}" ]]; then
    codesign --force --timestamp -s "$MACOS_SIGN_IDENTITY" "$DMG"
    if [[ -n "${MACOS_NOTARY_PROFILE:-}" ]]; then
      xcrun notarytool submit "$DMG" --keychain-profile "$MACOS_NOTARY_PROFILE" --wait
      xcrun stapler staple "$DMG"
    fi
  fi
  echo "Wrote $DMG"
fi

echo "==> Android $VERSION"
if [[ ! -f "$ROOT/android/key.properties" ]]; then
  echo "    (no android/key.properties: signing with the debug key)"
fi
flutter build apk --release
flutter build appbundle --release
cp -f "$ROOT/build/app/outputs/flutter-apk/app-release.apk" "$OUT/AIOToolkit-android-$VERSION.apk"
cp -f "$ROOT/build/app/outputs/bundle/release/app-release.aab" "$OUT/AIOToolkit-android-$VERSION.aab"
echo "Wrote Android APK/AAB"

if [[ "$(uname -s)" == "Darwin" ]]; then
  echo "==> iOS $VERSION"
  if [[ -n "${IOS_TEAM_ID:-}" ]]; then
    PLIST="$(mktemp -d)/ExportOptions.plist"
    cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>${IOS_EXPORT_METHOD:-development}</string>
  <key>teamID</key><string>$IOS_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
</dict></plist>
EOF
    # The team must also be chosen once in Xcode: Runner → Signing & Capabilities.
    flutter build ipa --release --export-options-plist="$PLIST"
    cp -f "$ROOT"/build/ios/ipa/*.ipa "$OUT/AIOToolkit-ios-$VERSION.ipa"
    echo "Wrote $OUT/AIOToolkit-ios-$VERSION.ipa"
  else
    flutter build ios --release --no-codesign
    IOS_APP="$ROOT/build/ios/iphoneos/Runner.app"
    ditto -c -k --sequesterRsrc --keepParent "$IOS_APP" "$OUT/AIOToolkit-ios-$VERSION-unsigned.zip"
    echo "Wrote $OUT/AIOToolkit-ios-$VERSION-unsigned.zip (set IOS_TEAM_ID for an installable .ipa)"
  fi
fi

if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* || "$(uname -s)" == CYGWIN* || "${OS:-}" == "Windows_NT" ]]; then
  echo "==> Windows $VERSION"
  flutter build windows --release
  WIN_DIR="$ROOT/build/windows/x64/runner/Release"
  (cd "$WIN_DIR" && powershell -NoProfile -Command "Compress-Archive -Force -Path * -DestinationPath '$OUT/AIOToolkit-windows-$VERSION.zip'")
  echo "Wrote $OUT/AIOToolkit-windows-$VERSION.zip"
else
  echo "==> Windows: build on a Windows PC (see releases/README.md)"
fi

echo ""
echo "Done. Files in: $OUT"
ls -lh "$OUT"
