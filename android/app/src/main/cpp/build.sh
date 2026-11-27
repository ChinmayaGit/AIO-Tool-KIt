#!/bin/sh
# Rebuilds the tiny wdexec launcher for each ABI (needs the Android NDK).
set -e
cd "$(dirname "$0")"
NDK="${ANDROID_NDK_HOME:-$(ls -d "${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"/ndk/* | sort -V | tail -1)}"
BIN="$(ls -d "$NDK"/toolchains/llvm/prebuilt/*/bin | head -1)"
OUT=../jniLibs
for pair in arm64-v8a:aarch64-linux-android24 armeabi-v7a:armv7a-linux-androideabi24 x86_64:x86_64-linux-android24; do
  abi=${pair%%:*}; target=${pair#*:}
  mkdir -p "$OUT/$abi"
  "$BIN/$target-clang" -Os -fPIE -pie -Wall -Werror -o "$OUT/$abi/libwdexec.so" wdexec.c
  "$BIN/llvm-strip" "$OUT/$abi/libwdexec.so"
done
ls -la "$OUT"/*/libwdexec.so
